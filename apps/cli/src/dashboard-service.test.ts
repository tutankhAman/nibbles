import { expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RunnerError, serveRunner } from "../../runner/src/rpc";
import { loadDraft } from "../../web/server/draft";
import { initialDraft } from "../../web/src/setup/model";
import { dashboardService } from "./dashboard-service";

function fixture() {
  const path = mkdtempSync(join(realpathSync(tmpdir()), "nibbles-dashboard-"));
  return {
    path,
    dataRoot: join(path, "private"),
    toolchain: join(path, "unused"),
    [Symbol.dispose]() {
      rmSync(path, { recursive: true, force: true });
    },
  };
}

test("an offline dashboard creates only a private home and the requested setup draft", async () => {
  using home = fixture();
  const { dispatch } = dashboardService(home);
  const signal = new AbortController().signal;
  const request = (body: unknown) =>
    dispatch({ op: "setup", body }, signal, () => true);
  expect(await request({ action: "load" })).toEqual({
    onboarding: expect.objectContaining({ profiles: [], step: 1 }),
    draft: null,
    account: null,
    checkout: false,
  });
  expect(statSync(home.dataRoot).mode & 0o777).toBe(0o700);
  expect(readdirSync(home.dataRoot)).toEqual([]);
  expect(await request({ action: "save", draft: initialDraft })).toEqual({
    draft: initialDraft,
  });
  expect(loadDraft(home.dataRoot)).toEqual(initialDraft);
  expect(readdirSync(home.dataRoot)).toEqual(["dashboard-draft.json"]);
});

test("an existing unsafe home stays untouched", () => {
  using home = fixture();
  chmodSync(home.path, 0o755);
  expect(() => dashboardService({ ...home, dataRoot: home.path })).toThrow(
    "Invalid dashboard home",
  );
  expect(readdirSync(home.path)).toEqual([]);
});

test("the dashboard follows private runner discovery through startup and restart", async () => {
  using home = fixture();
  const { dispatch } = dashboardService(home);
  const signal = new AbortController().signal;
  const request = (input: unknown) => dispatch(input, signal, () => true);
  const health = () => request({ op: "health" });
  const check = () =>
    request({
      op: "setup",
      body: { action: "check", id: "runner", draft: initialDraft },
    });
  expect(await check()).toEqual({ passed: false });
  expect(existsSync(join(home.dataRoot, "runner.json"))).toBeFalse();
  for (const pid of [11, 22]) {
    await expect(health()).rejects.toThrow("Runner unavailable");
    const seen: string[] = [];
    const runner = serveRunner(home.dataRoot, (data) => {
      seen.push(data.op);
      return data.op === "health" ? { live: true, ready: true, pid } : null;
    });
    try {
      expect(await health()).toEqual({ live: true, ready: true, pid });
      expect(await check()).toEqual({ passed: true });
      expect(await request({ op: "status" })).toBeNull();
      expect(seen).toEqual(["health", "health", "status"]);
    } finally {
      await runner.close();
    }
  }
  expect(await check()).toEqual({ passed: false });
});

test("paired onboarding delegates only tested provider checks to the live runner", async () => {
  using f = fixture();
  const api = dashboardService(f);
  const controller = new AbortController();
  const call = (body: unknown, active = true) =>
    api.dispatch({ op: "setup", body }, controller.signal, () => active);
  const command = (
    cmd: import("../../../packages/setup/src/types").SetupCommand,
  ) =>
    call({ action: "onboarding", ...cmd }) as Promise<
      import("../../../packages/setup/src/types").SetupInfo
    >;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () =>
      Response.json({
        choices: [
          { message: { content: '{"ok":true}' }, finish_reason: "stop" },
        ],
        usage: { total_tokens: 2 },
      }),
  });
  const revisions: string[] = [];
  let outdated = false;
  const runner = serveRunner(f.dataRoot, (data) => {
    if (data.op === "health" && data.providers) {
      if (outdated) throw new RunnerError("invalid");
      revisions.push(data.providers);
    }
    return { live: true, ready: true, pid: 1 };
  });
  try {
    await expect(
      call({ action: "onboarding", command: "advance", step: 2 }, false),
    ).rejects.toThrow();
    const saved = await command({
      command: "save",
      input: {
        kind: "custom",
        baseUrl: server.url.origin,
        model: "local",
        auth: "none",
      },
    });
    const tested = await command({ command: "test", id: saved.defaultId! });
    expect(tested.profiles[0].tested).toBeTrue();
    const check = (revision: string) =>
      call({
        action: "check",
        id: "tirion",
        draft: {
          ...initialDraft,
          selection: { id: crypto.randomUUID(), file: null, revision },
        },
      });
    expect(await check(saved.revision)).toMatchObject({ passed: false });
    outdated = true;
    expect(await check(tested.revision)).toMatchObject({
      passed: false,
      reason: expect.stringContaining("runner doesn’t support provider checks"),
    });
    outdated = false;
    expect(await check(tested.revision)).toMatchObject({ passed: true });
    expect(revisions).toEqual([tested.revision]);
    const loaded = await call({ action: "load" });
    expect(JSON.stringify(loaded)).not.toContain("credential");
  } finally {
    await api.dispose();
    await runner.close();
    await server.stop(true);
  }
});
