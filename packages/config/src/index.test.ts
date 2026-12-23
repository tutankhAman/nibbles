import { test, expect } from "bun:test";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  symlinkSync,
  realpathSync,
  rmSync,
  readFileSync,
  readdirSync,
  chmodSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bindings, configuration, info, withLaunchBindings } from "./index";
import type { SetupCommand, ProviderInput } from "../../setup/src/types";

const signal = new AbortController().signal;
const req = { system: "system", prompt: "test", maxOutputTokens: 32, signal };
const key = "test-credential-123456";
const local: ProviderInput = { kind: "ollama", model: "local-model" };
const remote: ProviderInput = {
  kind: "custom",
  baseUrl: "https://demo.example/v1/",
  model: "vendor/model",
  key,
};

function sandbox(keys = new Map<string, string>()) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "profiles-")));
  const stored = join(home, "setup", "providers.json");
  const calls: { url: string; auth: string | null }[] = [];
  const options = { locked: false, missing: false, content: '{"ok":true}' };
  const { configure, complete } = configuration(
    {
      async get({ name }) {
        return keys.get(name) ?? null;
      },
      async set({ name, value }) {
        if (options.locked) throw Error(value);
        keys.set(name, value);
      },
      async delete({ name }) {
        return keys.delete(name);
      },
    },
    async (url, init) => {
      calls.push({ url, auth: new Headers(init.headers).get("authorization") });
      return Response.json({
        choices: [
          { message: { content: options.content }, finish_reason: "stop" },
        ],
        usage: options.missing
          ? undefined
          : { prompt_tokens: 2, completion_tokens: 3 },
      });
    },
  );
  const send = (cmd: SetupCommand, active = () => true) =>
    configure(home, cmd, signal, active);
  return {
    home,
    keys,
    stored,
    calls,
    options,
    send,
    complete,
    [Symbol.dispose]() {
      rmSync(home, { recursive: true, force: true });
    },
  };
}

test("reading or exploring a legacy dashboard creates nothing", () => {
  using f = sandbox();
  const home = join(f.home, "missing");
  expect(info(home)).toMatchObject({ step: 1, profiles: [] });
  expect(bindings(home)).toBeUndefined();
  expect(readdirSync(f.home)).toEqual([]);
});

test("a fresh runner reuses a completed setup with only the persisted profile and keychain", async () => {
  using dashboard = sandbox();
  const { home, send } = dashboard;
  const { defaultId } = await send({ command: "save", input: remote });
  await send({ command: "test", id: defaultId! });
  await send({ command: "advance", step: 4, repository: "demo/tools" });
  await send({ command: "advance", step: 6 });

  using runner = sandbox(new Map(dashboard.keys));
  const state = info(home);
  expect(state.step).toBe(6);
  expect(state.defaultId).toBe(defaultId);
  expect(JSON.stringify(state)).not.toContain(key);
  const roles = bindings(home, state.revision)!;
  await runner.complete(roles.engineer, req);
  expect(runner.calls).toHaveLength(1);
  expect(runner.calls[0].auth).toBe("Bearer " + key);
  expect(runner.keys).toEqual(dashboard.keys);
});

test("shared onboarding guards provider selection, persists steps separately and pins roles", async () => {
  using f = sandbox();
  const { home, send } = f;
  const start = await send({ command: "advance", step: 2 });
  expect(start.step).toBe(2);
  const state = await send({ command: "save", input: remote });
  expect(state.error).toBeUndefined();
  const id = state.defaultId!;
  expect(() => bindings(home)).toThrow("Test the provider");
  expect((await send({ command: "use", id })).error).toBeDefined();
  expect(
    (await send({ command: "assign", overrides: { repair: id } })).error,
  ).toBeDefined();
  expect(f.calls).toEqual([]);
  const tested = await send({ command: "test", id });
  expect(tested.profiles[0].tested).toBe(true);
  expect(f.calls).toEqual([
    { url: "https://demo.example/v1/chat/completions", auth: "Bearer " + key },
  ]);
  const initial = bindings(home, tested.revision)!;
  for (const value of Object.values(initial)) expect(value.id).toBe(id);
  expect(
    JSON.stringify([initial, tested, readFileSync(f.stored, "utf8")]),
  ).not.toContain(key);
  expect(JSON.stringify(tested)).not.toContain("credential");
  expect(statSync(f.stored).mode & 0o777).toBe(0o600);
  await send({ command: "advance", step: 4, repository: "demo/tools" });
  await send({ command: "advance", step: 6 });
  expect(info(home)).toMatchObject({
    step: 6,
    repository: "demo/tools",
    revision: tested.revision,
  });
  const second = await send({ command: "save", input: local });
  expect(second.defaultId).toBe(id);
  const other = second.profiles[1].id;
  expect(() => bindings(home, tested.revision)).toThrow("changed");
  await send({ command: "test", id: other });
  await send({ command: "use", id: other });
  await send({ command: "assign", overrides: { engineer: id, repair: id } });
  expect(bindings(home)).toMatchObject({
    planner: { id: other },
    investigator: { id: other },
    engineer: { id },
    repair: { id },
  });
  await f.complete(initial.planner, req);
  expect(f.calls.at(-1)?.auth).toBe("Bearer " + key);
  const removed = await send({ command: "remove", id });
  expect(removed.overrides).toEqual({});
  expect(bindings(home)?.engineer.id).toBe(other);
  expect(f.keys.size).toBe(0);
  expect(await send({ command: "remove", id: other })).toMatchObject({
    profiles: [],
    step: 2,
  });
  expect(bindings(home)).toBeUndefined();
});

test("editing reuses a key only for the same endpoint, and replacing it revokes the old reference", async () => {
  using f = sandbox();
  const { send, home } = f;
  const id = (await send({ command: "save", input: remote })).defaultId!;
  await send({ command: "test", id });
  const before = bindings(home)!.planner;
  const input = { ...remote, id, key: undefined };
  expect(
    (await send({ command: "save", input: { ...input, model: "new" } }))
      .profiles[0].tested,
  ).toBe(false);
  await send({ command: "test", id });
  expect(bindings(home)?.investigator.model).toBe("new");
  const baseUrl = "https://other.example/v1";
  expect(
    (await send({ command: "save", input: { ...input, baseUrl } })).error,
  ).toContain("new API key");
  await expect(f.complete({ ...before, baseUrl }, req)).rejects.toThrow(
    "unavailable",
  );
  expect(f.calls).toHaveLength(2);
  const replaced = await send({
    command: "save",
    input: { ...input, baseUrl, key: "replacement-key" },
  });
  expect(replaced.error).toBeUndefined();
  await expect(f.complete(before, req)).rejects.toThrow("unavailable");
  await send({ command: "test", id });
  expect(f.calls.at(-1)).toEqual({
    url: baseUrl + "/chat/completions",
    auth: "Bearer replacement-key",
  });
  expect(f.keys.size).toBe(1);
});

test("no model tests or plaintext fallback on keychain and session errors", async () => {
  using f = sandbox();
  f.options.locked = true;
  const failed = await f.send({ command: "save", input: remote });
  expect(failed.error).toContain("keychain");
  expect(JSON.stringify(failed)).not.toContain(key);
  f.options.locked = false;
  let count = 0;
  expect(
    (await f.send({ command: "save", input: remote }, () => ++count === 1))
      .error,
  ).toContain("expired");
  expect(f.keys.size).toBe(0);
  expect(f.calls).toHaveLength(0);
  expect(info(f.home).profiles).toEqual([]);
});

test("custom endpoints must be local or HTTPS and reject credentials in metadata", async () => {
  using f = sandbox();
  for (const baseUrl of [
    "http://remote.example",
    "http://localhost.test",
    "https://demo.example/?key=abc",
    "https://demo.example/#fragment",
    "https://a:b@demo.example",
    "file:///tmp/socket",
    "https://demo.example/" + key,
  ])
    expect(
      (await f.send({ command: "save", input: { ...remote, baseUrl } })).error,
    ).toBeDefined();
  for (const input of [
    { ...remote, name: "sk-1234567890abcdef" },
    { ...remote, model: key },
    { ...remote, format: "gemini" as const },
    { ...remote, auth: "none" as const },
    { ...remote, kind: "meta" as const },
  ]) {
    expect((await f.send({ command: "save", input })).error).toBeDefined();
  }
  expect(
    (
      await f.send({
        command: "save",
        input: {
          ...remote,
          baseUrl: "http://127.0.0.1:8000/v1",
          auth: "none",
          key: undefined,
        },
      })
    ).profiles[0].hasKey,
  ).toBe(false);
  expect(f.keys.size).toBe(0);
  chmodSync(f.stored, 0o644);
  expect(info(f.home).error).toBeDefined();
  expect(() => bindings(f.home)).toThrow();
});

test("failed tests revoke readiness and preserve private error details", async () => {
  using f = sandbox();
  const id = (await f.send({ command: "save", input: local })).defaultId!;
  await f.send({ command: "test", id });
  expect(bindings(f.home)?.planner.id).toBe(id);
  expect(f.calls[0].auth).toBeNull();
  f.options.missing = true;
  expect((await f.send({ command: "test", id })).error).toContain(
    "without token usage",
  );
  expect(() => bindings(f.home)).toThrow();
  f.options.content = key;
  const failure = await f.send({ command: "test", id });
  expect(failure.error).toContain("failed");
  expect(JSON.stringify(failure)).not.toContain(key);
});

test("environment credentials stay scoped to their preset", async () => {
  using f = sandbox();
  const original = process.env.OMEGA_MODEL_API_KEY;
  try {
    process.env.OMEGA_MODEL_API_KEY = key;
    expect(info(f.home).legacy).toBe(true);
    const id = (
      await f.send({
        command: "save",
        input: { kind: "meta", model: "my-model" },
      })
    ).defaultId!;
    await f.send({ command: "test", id });
    expect(f.calls[0].auth).toBe("Bearer " + key);
    expect(f.keys.size).toBe(0);
    const b = bindings(f.home)!.planner;
    expect(b.credential).toBe("env");
    await expect(
      f.complete({ ...b, kind: "custom", baseUrl: "https://example.com" }, req),
    ).rejects.toThrow();
    expect(f.calls).toHaveLength(1);
  } finally {
    if (original === undefined) delete process.env.OMEGA_MODEL_API_KEY;
    else process.env.OMEGA_MODEL_API_KEY = original;
  }
});

test("an expired lease after opening the keychain prevents even the test charge", async () => {
  using f = sandbox();
  const id = (await f.send({ command: "save", input: remote })).defaultId!;
  let checks = 0;
  const result = await f.send({ command: "test", id }, () => ++checks === 1);
  expect(result.error).toContain("expired");
  expect(f.calls).toHaveLength(0);
  expect(info(f.home).profiles[0].tested).toBe(false);
});

test("protect a referenced credential during launch, execution and pause, then release on completion", async () => {
  using f = sandbox();
  const { home, send } = f;
  const id = (await send({ command: "save", input: remote })).defaultId!;
  const tested = await send({ command: "test", id });
  const run = { id: crypto.randomUUID(), ended: null };
  const dir = join(home, "project-" + run.id);
  mkdirSync(dir, { mode: 0o700 });
  const remove = { command: "remove", id } as const;
  const pending = withLaunchBindings(home, tested.revision, (routes) => {
    const concurrent = send(remove);
    writeFileSync(
      join(dir, "workflow.json"),
      JSON.stringify({ run, bindings: routes }),
      { mode: 0o600 },
    );
    return concurrent;
  });
  expect((await pending).error).toBeDefined();
  expect((await send(remove)).error).toContain("running or paused");
  const report = join(dir, "status.json");
  writeFileSync(report, JSON.stringify(run), { mode: 0o600 });
  expect(
    (await send({ command: "save", input: { ...remote, id, key: "updated" } }))
      .error,
  ).toContain("running or paused");
  expect(f.keys.size).toBe(1);
  const other = (await send({ command: "save", input: remote })).profiles[1].id;
  expect((await send({ command: "remove", id: other })).error).toBeUndefined();
  expect(f.keys.size).toBe(1);
  writeFileSync(report, JSON.stringify({ ...run, ended: Date.now() }));
  expect((await send(remove)).error).toBeUndefined();
  expect(f.keys.size).toBe(0);
});

test("private checkpoint checks fail closed and never follow a linked workflow", async () => {
  using f = sandbox();
  const id = (await f.send({ command: "save", input: remote })).defaultId!;
  const run = { id: crypto.randomUUID(), ended: null };
  const dir = join(f.home, "project-" + run.id);
  mkdirSync(dir, { mode: 0o700 });
  const report = join(dir, "status.json");
  writeFileSync(report, JSON.stringify(run), { mode: 0o600 });
  const remove = { command: "remove", id } as const;
  expect((await f.send(remove)).error).toContain("credential was kept");
  const valid = join(dir, "legacy.json");
  writeFileSync(valid, JSON.stringify({ run }), { mode: 0o600 });
  const workflow = join(dir, "workflow.json");
  symlinkSync(valid, workflow);
  expect((await f.send(remove)).error).toContain("credential was kept");
  expect(f.keys.size).toBe(1);
  rmSync(workflow);
  writeFileSync(workflow, JSON.stringify({ run }), { mode: 0o600 });
  expect((await f.send(remove)).error).toBeUndefined();
});
