import { expect, test } from "bun:test";
import type {
  Command,
  Execute,
} from "../../../packages/adapters/src/host/execute";
import { missing, type Signals } from "../../../packages/adapters/src/signals";
import { forkBase, target } from "../../../packages/contracts/src/identity";
import { modules, type CheckId } from "../src/setup/model";
import { machineProbes } from "./probes";

const login = target.owner;
const user = "gh api --hostname github.com user --jq .login";
const auth = "auth status chatgpt --json";
const role = "config show roles.build --json";
const model = "config show model_profiles.gpt-6-3-astra.base_model --json";
const provider =
  "config show model_profiles.gpt-6-3-astra.provider_profile --json";
const status = {
  profile: "chatgpt",
  status: "ok",
  provider: "chatgpt",
  oauth_configured: true,
};
const repository = {
  id: target.repoId,
  default_branch: "main",
  fork: true,
  permissions: { push: true },
};

function fixture() {
  const controller = new AbortController();
  const { signal } = controller;
  const calls: Command[] = [];
  const health = { live: true, ready: true };
  const state = {
    repo: repository as unknown,
    branch: { commit: { sha: forkBase } } as unknown,
    baseline: true,
    list: true,
    reject: false,
  };
  const replies = new Map<string, unknown>([
    [auth, { statuses: [status] }],
    [role, { value: "gpt-6-3-astra" }],
    [model, { value: "gpt-6.3-astra" }],
    [provider, { value: "chatgpt" }],
  ]);
  const rows = new Map<string, Signals>(
    modules.map((name) => [
      name,
      {
        ...missing,
        status: "available",
        revision: forkBase,
        issues: 0,
      },
    ]),
  );
  const baselineCalls: string[][] = [];
  const treeCalls: string[][] = [];
  const exec: Execute = async (command) => {
    calls.push(command);
    command.signal?.throwIfAborted();
    if (state.reject) throw Error("unexpected probe output");
    const argv = command.argv.join(" ");
    const key = command.argv.slice(1).join(" ");
    if (argv === user) return { stdout: login + "\n", stderr: "", code: 0 };
    if (command.argv.includes("user/repos?per_page=1"))
      return { stdout: "1", stderr: "", code: state.list ? 0 : 1 };
    if (replies.has(key))
      return {
        stdout: JSON.stringify({ data: replies.get(key) }),
        stderr: "",
        code: 0,
      };
    return { stdout: "", stderr: "unexpected command", code: 1 };
  };
  const probes = machineProbes(
    {
      home: "/nonexistent/dashboard-probe-home",
      toolchain: "/nonexistent/dashboard-probe-toolchain",
      health: async (s) => {
        s.throwIfAborted();
        return health;
      },
    },
    {
      exec,
      repo: async (s) => {
        s.throwIfAborted();
        return state.repo;
      },
      branch: async (s) => {
        s.throwIfAborted();
        return state.branch;
      },
      baseline: async (names, s) => {
        s.throwIfAborted();
        baselineCalls.push([...names]);
        return state.baseline;
      },
      tree: async (names, s) => {
        s?.throwIfAborted();
        treeCalls.push([...names]);
        return rows;
      },
    },
  );
  const check = (id: CheckId, viewer: string | null = login) =>
    probes.check(id, [...modules], viewer, signal);
  return {
    probes,
    check,
    controller,
    signal,
    calls,
    health,
    state,
    replies,
    rows,
    baselineCalls,
    treeCalls,
  };
}

test("account checks repository access independently of the local checkout", async () => {
  const { probes, signal, calls, state } = fixture();
  expect(probes.checkout()).toBe(false);
  expect(await probes.account(signal)).toEqual({ login, canList: true });
  expect(calls.map(({ argv }) => argv.join(" "))).toEqual([
    user,
    "gh api --hostname github.com user/repos?per_page=1 --jq length",
  ]);
  state.list = false;
  expect(await probes.account(signal)).toEqual({ login, canList: false });
  state.reject = true;
  expect(await probes.account(signal)).toBeNull();
});

for (const id of ["runner", "omega"] as const) {
  test(`${id} requires a live, ready service`, async () => {
    const { check, health } = fixture();
    expect(await check(id)).toBe(true);
    health.live = false;
    expect(await check(id)).toBe(false);
    health.live = true;
    health.ready = false;
    expect(await check(id)).toBe(false);
  });
}

test("github requires the expected viewer and a writable target fork", async () => {
  const { check, state } = fixture();
  expect(await check("github")).toBe(true);
  expect(await check("github", null)).toBe(false);
  expect(await check("github", "other-viewer")).toBe(false);
  for (const override of [
    { id: target.repoId + 1 },
    { default_branch: "other" },
    { fork: false },
    { permissions: { push: false } },
    { permissions: undefined },
  ]) {
    state.repo = { ...repository, ...override };
    expect(await check("github")).toBe(false);
  }
});

test("tirion uses only the fixed read-only JSON queries without explicit credentials", async () => {
  const { check, calls } = fixture();
  expect(await check("tirion")).toBe(true);
  expect(calls.map(({ argv }) => argv.slice(1).join(" ")).sort()).toEqual(
    [auth, role, model, provider].sort(),
  );
  for (const { argv, env } of calls) {
    expect(argv[0]).toMatch(/(?:^|\/)tirion$/);
    expect(
      Object.keys(env).filter((key) =>
        /TOKEN|PASSWORD|SECRET|API_KEY/i.test(key),
      ),
    ).toEqual([]);
  }
});

test("tirion rejects missing authentication and mismatched model configuration", async () => {
  for (const [key, data] of [
    [auth, { statuses: [] }],
    [auth, { statuses: [{ ...status, oauth_configured: false }] }],
    [auth, { statuses: [{ ...status, status: "error" }] }],
    [role, { value: "other" }],
    [model, { value: "other" }],
    [provider, { value: "other" }],
  ] as const) {
    const { check, replies } = fixture();
    replies.set(key, data);
    expect(await check("tirion")).toBe(false);
  }
});

test("baseline rechecks the remote pin and requires a passing run", async () => {
  const { check, state, baselineCalls } = fixture();
  expect(await check("baseline")).toBe(true);
  expect(baselineCalls).toEqual([[...modules]]);
  state.branch = { commit: { sha: target.baseSha } };
  expect(await check("baseline")).toBe(false);
  state.branch = {};
  expect(await check("baseline")).toBe(false);
  expect(baselineCalls).toHaveLength(1);
  state.branch = { commit: { sha: forkBase } };
  state.baseline = false;
  expect(await check("baseline")).toBe(false);
});

test("sonar requires every requested module available at the exact fork pin", async () => {
  const { check, rows, treeCalls } = fixture();
  expect(await check("sonar")).toBe(true);
  expect(treeCalls).toEqual([[...modules]]);
  rows.set(modules[1], {
    ...missing,
    status: "available",
    revision: target.baseSha,
    coverage: 80,
  });
  expect(await check("sonar")).toBe(false);
  rows.set(modules[1], { ...missing, status: "stale", revision: forkBase });
  expect(await check("sonar")).toBe(false);
  rows.delete(modules[1]);
  expect(await check("sonar")).toBe(false);
});

test("rejected probes return false without exposing output and can retry", async () => {
  const { check, state } = fixture();
  state.reject = true;
  expect(await check("tirion")).toBe(false);
  state.reject = false;
  expect(await check("tirion")).toBe(true);
});

test("sonar rejects ncloc alone but accepts explicit zero quality metrics", async () => {
  const { check, rows } = fixture();
  rows.set(modules[1], {
    ...missing,
    status: "available",
    revision: forkBase,
    ncloc: 110,
  });
  expect(await check("sonar")).toBe(false);

  for (const metric of ["issues", "coverage", "complexity"] as const) {
    rows.set(modules[1], {
      ...missing,
      status: "available",
      revision: forkBase,
      [metric]: 0,
    });
    expect(await check("sonar")).toBe(true);
  }
});

test("aborted probes reject instead of reporting a failed check", async () => {
  const { check, controller } = fixture();
  controller.abort();
  await expect(check("tirion")).rejects.toThrow();
});
