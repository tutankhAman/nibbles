import { expect, test } from "bun:test";
import { forkBase } from "../../../packages/contracts/src";
import { launchKey } from "../src/launch/model";
import {
  initialDraft,
  presetFor,
  type SetupDraft,
  type CheckId,
} from "../src/setup/model";
import { setupService } from "./setup";

const trial = presetFor(initialDraft);
const other = presetFor({ ...initialDraft, module: "differenceInDays" });
const shift = presetFor({ ...initialDraft, preset: "shift" });
const account = { login: "alice", canList: true };
const required: CheckId[] = ["runner", "omega", "tirion", "baseline"];

function fixture(draft: SetupDraft | null = null) {
  let time = 1_000_000;
  let reads = 0;
  let active = true;
  const calls: CheckId[] = [];
  const controller = new AbortController();
  const probes = {
    checkout: () => true,
    account: async (_signal: AbortSignal) => {
      reads++;
      return account;
    },
    check: async (
      id: CheckId,
      _names: string[],
      _login: string | null,
      _signal: AbortSignal,
    ) => {
      calls.push(id);
      return true;
    },
  };
  const service = setupService({
    probes,
    load: () => draft,
    save: (d) => (draft = d),
    now: () => time,
  });
  const request = (body: unknown) =>
    service.request(body, controller.signal, () => active);
  const preflight = (settings: unknown = trial) =>
    request({ action: "preflight", settings });
  return {
    ...service,
    request,
    preflight,
    probes,
    calls,
    controller,
    reads: () => reads,
    saved: () => draft,
    revoke: () => {
      active = false;
    },
    advance: (ms: number) => {
      time += ms;
    },
  };
}

test("load skips account discovery until a draft exists and supports explicit discovery", async () => {
  const f = fixture();
  expect(await f.request({ action: "load" })).toEqual({
    draft: null,
    checkout: true,
    account: null,
  });
  expect(f.reads()).toBe(0);
  expect(await f.request({ action: "account" })).toEqual({
    account,
    checkout: true,
  });
  expect(f.reads()).toBe(1);
  expect(await f.request({ action: "save", draft: initialDraft })).toEqual({
    draft: initialDraft,
  });
  expect(f.saved()).toEqual(initialDraft);
  expect(await f.request({ action: "load" })).toEqual({
    draft: initialDraft,
    checkout: true,
    account,
  });
  expect(f.reads()).toBe(2);
});

test("a single check returns its result but cannot authorize a plan", async () => {
  const f = fixture();
  expect(
    await f.request({ action: "check", id: "runner", draft: initialDraft }),
  ).toEqual({ passed: true });
  expect(f.calls).toEqual(["runner"]);
  expect(() => f.plan(trial)).toThrow();
});

test("a trial skips the optional permission and SonarQube checks", async () => {
  const f = fixture();
  expect(() => f.plan(trial)).toThrow();
  expect(await f.preflight()).toEqual({
    key: launchKey(trial),
    status: "passed",
  });
  expect(f.calls.slice().sort()).toEqual(required.slice().sort());
  expect(f.reads()).toBe(0);
  expect(f.plan({ ...trial }).target.baseSha).toBe(forkBase);
  expect(() => f.plan(other)).toThrow();
  expect(() => f.plan(shift)).toThrow();
});

test("shift additionally requires sonar", async () => {
  const f = fixture();
  expect(await f.preflight(shift)).toEqual({
    key: launchKey(shift),
    status: "passed",
  });
  expect(f.calls.toSorted()).toEqual(
    [...required, "sonar" as const].toSorted(),
  );
  expect(f.plan(shift)).toBeDefined();
});

for (const reason of [...required, "sonar" as const]) {
  test(`failed ${reason} invalidates an earlier successful preflight`, async () => {
    const f = fixture();
    const settings = reason === "sonar" ? shift : trial;
    await f.preflight(settings);
    f.probes.check = async (id) => id !== reason;
    expect(await f.preflight(settings)).toEqual({
      key: launchKey(settings),
      status: "failed",
      reason,
    });
    expect(() => f.plan(settings)).toThrow();
  });
}

test("authorization expires at exactly two minutes", async () => {
  const f = fixture();
  await f.preflight(other);
  f.advance(119_999);
  expect(f.plan(other)).toBeDefined();
  f.advance(1);
  expect(() => f.plan(other)).toThrow();
});

test("a backwards clock invalidates authorization", async () => {
  const f = fixture();
  await f.preflight();
  f.advance(-1);
  expect(() => f.plan(trial)).toThrow();
  f.advance(10);
  expect(() => f.plan(trial)).toThrow();
});

test("rejects unsupported settings and raw plan fields before probing, even with a valid grant", async () => {
  const f = fixture();
  await f.preflight();
  f.calls.length = 0;
  for (const invalid of [
    { ...trial, modules: ["arbitrary"] },
    { ...trial, output: "draft", prLimit: 1 },
    { ...trial, output: "remote" },
    { ...trial, timezones: ["America/New_York"] },
    { ...trial, regionalModules: [...trial.modules] },
    { ...shift, onUncertainModel: "scan" },
    { ...shift, onForkUnavailable: "scan" },
    { ...trial, version: 999 },
    { ...trial, target: forkBase },
    { ...trial, unexpected: true },
    { version: 1, target: forkBase },
    null,
  ]) {
    expect(() => f.plan(invalid)).toThrow();
    await expect(f.preflight(invalid)).rejects.toThrow();
  }
  expect(f.calls).toEqual([]);
});

for (const mode of ["aborted", "revoked"]) {
  test(`${mode} requests cannot save or authorize a pending preflight`, async () => {
    const f = fixture();
    const gate = Promise.withResolvers<boolean>();
    const started = Promise.withResolvers<void>();
    f.probes.check = async () => {
      started.resolve();
      return gate.promise;
    };
    const pending = f.preflight();
    await started.promise;
    if (mode === "aborted") f.controller.abort();
    else f.revoke();
    gate.resolve(true);
    await expect(pending).rejects.toThrow();
    expect(() => f.plan(trial)).toThrow();
    await expect(
      f.request({ action: "save", draft: initialDraft }),
    ).rejects.toThrow();
    expect(f.saved()).toBeNull();
  });
}

test("an older async preflight cannot overwrite a newer successful grant", async () => {
  const f = fixture();
  const gate = Promise.withResolvers<boolean>();
  const started = Promise.withResolvers<void>();
  let first = true;
  f.probes.check = async () => {
    if (!first) return true;
    first = false;
    started.resolve();
    return gate.promise;
  };
  const stale = f.preflight();
  await started.promise;
  expect(await f.preflight(other)).toEqual({
    key: launchKey(other),
    status: "passed",
  });
  gate.resolve(true);
  await expect(stale).rejects.toThrow();
  expect(() => f.plan(trial)).toThrow();
  expect(f.plan(other)).toBeDefined();
});

test("all six checks follow the selected checkout even without a date-fns cache", async () => {
  const f = fixture();
  const selected = crypto.randomUUID();
  const operations: unknown[] = [];
  const service = setupService({
    probes: { ...f.probes, checkout: () => false },
    load: () => null,
    save: (d) => d,
    project: async (request) => {
      operations.push(request);
      if (request.action === "baseline")
        return {
          result: {
            file: null,
            clean: true,
            elapsed: 123,
            passed: 5,
            failed: 0,
            skipped: 0,
            suites: 2,
          },
        };
      return { passed: true };
    },
  });
  const draft = {
    ...initialDraft,
    login: "alice",
    step: "checks",
    repository: "alice/demo",
    selection: { id: selected, file: null },
  };
  for (const id of [...required, "github", "sonar"]) {
    const reply = await service.request(
      { action: "check", id, draft },
      f.controller.signal,
      () => true,
    );
    expect(reply).toMatchObject({ passed: true });
  }
  expect(f.calls).toEqual(["runner", "omega", "tirion"]);
  expect(operations).toEqual([
    { action: "baseline", id: selected, file: null },
    { action: "permission", id: selected, login: "alice" },
    { action: "analysis", id: selected },
  ]);
});

test("a project launch requires current checks for the exact preset, snapshot and test selection", async () => {
  const f = fixture();
  const id = crypto.randomUUID();
  let clock = 1000,
    starts = 0;
  const service = setupService({
    probes: f.probes,
    now: () => clock,
    load: () => null,
    save: (d) => d,
    project: async (input) => {
      if (input.action === "baseline")
        return {
          result: {
            file: input.file,
            clean: true,
            elapsed: 100,
            passed: 3,
            failed: 0,
            skipped: 0,
            suites: 1,
          },
        };
      if (input.action === "launch") {
        starts++;
        return { started: input.id };
      }
      return { passed: true };
    },
  });
  const request = (body: unknown) =>
    service.request(body, f.controller.signal, () => true);
  const launch = { action: "launch", id, preset: "trial", file: null };
  expect(await request(launch)).toHaveProperty("error");
  const draft = {
    ...initialDraft,
    login: "alice",
    step: "checks",
    selection: { id, file: null },
  };
  for (const id of required) await request({ action: "check", id, draft });
  for (const change of [
    { file: "a.test.ts" },
    { id: crypto.randomUUID() },
    { preset: "shift" },
  ]) {
    expect(await request({ ...launch, ...change })).toHaveProperty("error");
  }
  expect(starts).toBe(0);
  expect(await request(launch)).toEqual({ started: id });
  clock += 900001;
  expect(await request(launch)).toHaveProperty("error");
  expect(starts).toBe(1);
  const check = (id: CheckId) => request({ action: "check", id, draft });
  await check("runner");
  expect(await request(launch)).toHaveProperty("error");
  for (const id of required) await check(id);
  expect(await request(launch)).toEqual({ started: id });
  const stale = Promise.withResolvers<boolean>();
  let first = true;
  f.probes.check = async () => {
    if (first) {
      first = false;
      return stale.promise;
    }
    return false;
  };
  const earlier = check("omega");
  expect(await check("omega")).toEqual({ passed: false });
  stale.resolve(true);
  expect(await earlier).toEqual({ passed: false });
  expect(await request(launch)).toHaveProperty("error");
  expect(starts).toBe(2);
});
