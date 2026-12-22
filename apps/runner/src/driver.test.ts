import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { orderModules } from "../../../packages/adapters/src/ranking";
import type { readSignals } from "../../../packages/adapters/src/signals";
import type { Command } from "../../../packages/adapters/src/host";
import { origin, verifyForkTip } from "../../../packages/adapters/src/host/git";
import { Lab } from "../../../packages/adapters/src/lab";
import { digest, forkBase, trialPlan } from "../../../packages/contracts/src";
import { openVault, type Vault } from "../../../packages/storage/src/vault";
import { Queue } from "../../../packages/storage/src/shifts/queue";
import { readStudy } from "../../../packages/workflows/src/bundle";
import { example } from "../../../packages/workflows/src/bundle/example";
import type { Ports } from "../../../packages/workflows/src/investigate";
import { Work } from "./work";
import { migrations } from "./scope";
import { driver } from "./driver";
import { Engine } from "./engine";
import { createReportReader } from "./report/reader";
import { reportSchema, proofSchema } from "./report/schema";
import { markdown } from "./report/markdown";

const fixed = {
  status: "available",
  revision: forkBase,
  complexity: 6,
  ncloc: 10,
  issues: 1,
  coverage: null,
} as const;
const owner = digest("controller");
const key = "test-provider-key";
const first = "b317e23a-4647-46c1-834d-5ff584a4567a";
const second = "ac98f532-1330-4e60-a36b-aefd55028496";
const endpoint = "unix:///var/run/docker.sock";
let root: string, home: string;
let vault: Vault;
beforeEach(() => {
  root = mkdtempSync(join(realpathSync(tmpdir()), "driver-"));
  home = join(root, "state");
  vault = openVault(join(root, "vault"), migrations);
});
afterEach(() => {
  vault.close();
  rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const queue = new Queue(vault.db);
  const { shiftId } = queue.start(
    "start",
    { ...trialPlan("getMonth"), timezones: ["Asia/Kolkata"] },
    1000,
  );
  const controller = new AbortController();
  const work = new Work(queue, vault, queue.move(shiftId, "prepared", 1020), {
    now: () => 1100,
    signal: controller.signal,
  });
  const reportDigest = digest("report");
  const never = async () => {
    throw Error("Unexpected test generation");
  };
  const ports: Ports = {
    test: async () => ({
      outcome: "passed",
      passed: 10,
      failed: 0,
      skipped: 0,
      reportDigest,
      detail: "",
    }),
    signals: async () => ({
      status: "unavailable",
      revision: null,
      coverage: null,
      complexity: null,
      ncloc: null,
      issues: null,
    }),
    scan: async () => ({ reportDigest, mutations: [] }),
    generate: never,
    patch: never,
    property: never,
  };
  const install = { root: home, gitDir: home, targetDir: home, toolsDir: home };
  let i = 0;
  const server = { id: first, endpoint };
  const deps = {
    exec: mock(async ({ argv }: Command) => ({
      code: 0,
      stderr: "",
      stdout: argv[1] === "context" ? server.endpoint : server.id,
    })),
    cleanupOwned: mock(async () => 2),
    prepare: mock(async () => install),
    rank: mock(async (modules: string[]) =>
      orderModules(
        modules.map((module) => ({
          module,
          signals: fixed,
          changes: 0,
          survivors: null,
        })),
      ),
    ),
    livePorts: mock(
      (
        _install: unknown,
        _zone: string,
        _active: AbortSignal | undefined,
        adapters: { owner: string; signals?: typeof readSignals },
      ) => ({ ...ports, signals: adapters.signals ?? ports.signals }),
    ),
    transport: mock(async (_url: string, _init: RequestInit) =>
      Response.json({
        choices: [
          {
            message: {
              role: "assistant",
              content: i++ === 0 ? "calendar" : "NONE",
            },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
      }),
    ),
  };
  const reopen = () => driver(home, "toolchain", key, deps);
  return {
    deps,
    work,
    controller,
    runtime: reopen(),
    install,
    shiftId,
    queue,
    server,
    reopen,
  };
}

test("first reap and preparation share private cache and owner, then run and save one checkpointed scope", async () => {
  const { deps, runtime, work, install, controller, shiftId, queue } =
    fixture();
  const cache = join(home, "cache");
  expect(await runtime.reap(owner)).toBe(2);
  expect(deps.cleanupOwned).toHaveBeenCalledWith(cache, owner, {
    legacy: false,
    exec: expect.any(Function),
  });
  expect(await runtime.reap(owner, true)).toBe(2);
  expect(deps.cleanupOwned).toHaveBeenCalledWith(cache, owner, {
    legacy: true,
    exec: expect.any(Function),
  });
  for (const dir of [home, cache])
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  const signal = new AbortController().signal;
  const session = await runtime.prepare(owner, signal);
  expect(deps.prepare).toHaveBeenCalledWith(cache, "toolchain", {
    owner,
    signal,
    exec: expect.any(Function),
  });
  const study = await session(work, new AbortController().signal);
  expect(study).toMatchObject({
    shiftId,
    module: "getMonth",
    timezone: "Asia/Kolkata",
  });
  expect(deps.livePorts).toHaveBeenCalledWith(
    install,
    "Asia/Kolkata",
    controller.signal,
    { owner, lab: expect.any(Lab) },
  );
  expect(deps.transport).toHaveBeenCalledTimes(2);
  expect(queue.ledger.totals(shiftId).requests).toBe(2);
  expect(JSON.stringify(queue.events(shiftId))).not.toContain(key);
  if (!study) throw Error("Expected a study");
  await runtime.save(study);
  await runtime.save(study);
  const dir = join(home, "runs", shiftId);
  for (const path of [join(home, "runs"), dir])
    expect(statSync(path).mode & 0o777).toBe(0o700);
  const names = readdirSync(dir);
  expect(names).toHaveLength(1);
  expect(await readStudy(join(dir, names[0], "study.json"))).toEqual(study);
});

test("preflight cancellation and invalid owners stop before any adapter call", async () => {
  const { runtime, deps } = fixture();
  await expect(runtime.reap("not-an-owner")).rejects.toThrow();
  await expect(
    runtime.prepare("not-an-owner", new AbortController().signal),
  ).rejects.toThrow();
  await expect(runtime.prepare(owner, AbortSignal.abort())).rejects.toThrow();
  expect(deps.cleanupOwned).not.toHaveBeenCalled();
  expect(deps.prepare).not.toHaveBeenCalled();
  expect(existsSync(home)).toBe(false);
  expect(deps.exec).not.toHaveBeenCalled();
});

test("draining before the first Omega node pauses without sending a model request", async () => {
  const { runtime, work, deps } = fixture();
  const session = await runtime.prepare(owner, new AbortController().signal);
  expect(await session(work, AbortSignal.abort())).toBeNull();
  expect(deps.transport).not.toHaveBeenCalled();
});

test("work cancellation reaches an in-flight model request without logging credentials", async () => {
  const { runtime, work, deps, controller, queue, shiftId } = fixture();
  let sent: AbortSignal | null | undefined;
  deps.transport.mockImplementation(async (_, init) => {
    sent = init.signal;
    controller.abort();
    throw Error(key);
  });
  const session = await runtime.prepare(owner, new AbortController().signal);
  await expect(session(work, new AbortController().signal)).rejects.toThrow(
    /^Omega trial failed$/,
  );
  expect(sent).not.toBe(controller.signal);
  expect(sent?.aborted).toBe(true);
  expect(deps.transport).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(queue.events(shiftId))).not.toContain(key);
});

test("unsafe or linked cache and output paths fail closed", async () => {
  const { runtime, deps } = fixture();
  await runtime.reap(owner);
  chmodSync(join(home, "cache"), 0o755);
  await expect(
    runtime.prepare(owner, new AbortController().signal),
  ).rejects.toThrow();
  expect(deps.prepare).not.toHaveBeenCalled();
  const { study } = await example();
  await expect(
    runtime.save({ ...study, shiftId: "../../escape" }),
  ).rejects.toThrow();
  expect(existsSync(join(root, "escape"))).toBe(false);
  symlinkSync(join(home, "cache"), join(home, "runs"));
  await expect(runtime.save(study)).rejects.toThrow();
  expect(readdirSync(join(home, "cache"))).toEqual([]);
});

function identity() {
  return join(home, "worker-daemons", owner, "identity");
}

function interrupt(at: "info" | "prepare") {
  const script = `
    import { writeSync } from "node:fs";
    import { driver } from ${JSON.stringify(import.meta.resolve("./driver"))};
    function stop(step) {
      if (step === ${JSON.stringify(at)}) {
        writeSync(1, step);
        process.kill(process.pid, "SIGKILL");
      }
    }
    const runtime = driver(${JSON.stringify(home)}, "toolchain", "", {
      exec: async ({argv}) => {
        if (argv.includes("info")) stop("info");
        return { code: 0, stderr: "", stdout: argv[1] === "context" ? "${endpoint}" : "${first}" };
      },
      prepare: async () => stop("prepare")
    });
    await runtime.prepare("${owner}", new AbortController().signal);`;
  const child = Bun.spawnSync(
    [process.execPath, "--no-env-file", "--no-install", "-e", script],
    { env: {}, timeout: 4000, stderr: "inherit" },
  );
  expect(child.signalCode).toBe("SIGKILL");
  expect(child.stdout.toString()).toBe(at);
}

test("SIGKILL during preparation leaves a durable daemon binding before the first launch", async () => {
  const { deps, server, reopen } = fixture();
  interrupt("prepare");
  const file = identity();
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(readFileSync(file, "utf8")).toMatch(/^[0-9a-f]{64}$/);
  server.id = second;
  await expect(reopen().reap(owner)).rejects.toThrow(
    "Original Docker daemon required",
  );
  await expect(
    reopen().prepare(owner, new AbortController().signal),
  ).rejects.toThrow("Original Docker daemon required");
  expect(deps.prepare).not.toHaveBeenCalled();
  expect(deps.cleanupOwned).not.toHaveBeenCalled();
  server.id = first;
  server.endpoint = "unix:///run/user/docker.sock";
  expect(await reopen().reap(owner)).toBe(2);
});

test("death before the identity probe commits leaves no binding or work to recover", async () => {
  const { deps, server, reopen } = fixture();
  interrupt("info");
  deps.exec.mockRejectedValueOnce(Error(key));
  await expect(reopen().reap(owner)).rejects.toThrow(
    /^Docker daemon unavailable$/,
  );
  expect(existsSync(identity())).toBe(false);
  expect(deps.cleanupOwned).not.toHaveBeenCalled();
  server.id = second;
  expect(await reopen().reap(owner)).toBe(2);
});

test("legacy adoption enforces the first observed daemon on subsequent cleanup", async () => {
  const { server, runtime, reopen, deps } = fixture();
  expect(await runtime.reap(owner, true)).toBe(2);
  server.id = second;
  await expect(reopen().reap(owner, true)).rejects.toThrow(
    "Original Docker daemon required",
  );
  expect(deps.cleanupOwned).toHaveBeenCalledTimes(1);
  expect(await reopen().reap(digest("another-owner"))).toBe(2);
});

test("an empty inventory from a swapped socket cannot discharge cleanup", async () => {
  const { server, runtime, reopen, deps } = fixture();
  deps.cleanupOwned.mockImplementationOnce(async () => {
    server.id = second;
    return 0;
  });
  await expect(runtime.reap(owner)).rejects.toThrow(
    "Original Docker daemon required",
  );
  server.id = first;
  expect(await reopen().reap(owner)).toBe(2);
});

test("a daemon swap after preparation stops the scope before model or lab use", async () => {
  const { runtime, server, deps, work } = fixture();
  const session = await runtime.prepare(owner, new AbortController().signal);
  server.id = second;
  await expect(session(work, new AbortController().signal)).rejects.toThrow(
    "Original Docker daemon required",
  );
  expect(deps.livePorts).not.toHaveBeenCalled();
  expect(deps.transport).not.toHaveBeenCalled();
});

test("missing, unsafe, linked or corrupt identity cannot be rebound as a new owner", async () => {
  const { runtime, reopen, deps } = fixture();
  await runtime.reap(owner);
  const path = identity();
  chmodSync(path, 0o644);
  await expect(reopen().reap(owner)).rejects.toThrow(
    /^Invalid worker binding$/,
  );
  chmodSync(path, 0o600);
  writeFileSync(path, "invalid");
  await expect(reopen().reap(owner)).rejects.toThrow();
  rmSync(path);
  await expect(reopen().reap(owner)).rejects.toThrow(
    /^Invalid worker binding$/,
  );
  symlinkSync(join(root, "missing"), path);
  await expect(reopen().reap(owner)).rejects.toThrow(
    /^Invalid worker binding$/,
  );
  expect(deps.cleanupOwned).toHaveBeenCalledTimes(1);
});

test("copying the binding to a different owner or data root cannot transfer authority", async () => {
  const { runtime, deps } = fixture();
  await runtime.reap(owner);
  const dir = join(home, "worker-daemons");
  const other = digest("another-owner");
  renameSync(join(dir, owner), join(dir, other));
  await expect(runtime.reap(other)).rejects.toThrow();
  renameSync(join(dir, other), join(dir, owner));
  const moved = join(root, "moved");
  renameSync(home, moved);
  await expect(
    driver(moved, "toolchain", key, deps).reap(owner),
  ).rejects.toThrow();
  expect(deps.cleanupOwned).toHaveBeenCalledTimes(1);
});

test("losing the entire worker directory cannot transfer cleanup to a different daemon", async () => {
  const { deps, runtime, server, reopen } = fixture();
  const runnerVault = openVault(join(root, "real-controller"), migrations);
  const engine = new Engine(runnerVault, runtime);
  const moved = new Engine(runnerVault, reopen());
  const original = new Engine(runnerVault, reopen());
  try {
    deps.prepare.mockRejectedValueOnce(Error("cannot provision"));
    deps.cleanupOwned.mockRejectedValueOnce(Error("daemon offline"));
    await engine.boot();
    const { shiftId } = engine.start("pinned", trialPlan("isWithinInterval"));
    await engine.idle();
    expect(engine.ready).toBeFalse();
    await engine.close();
    rmSync(join(home, "worker-daemons"), { recursive: true });
    server.id = second;
    await expect(moved.boot()).rejects.toThrow();
    expect(deps.cleanupOwned).toHaveBeenCalledTimes(1);
    await moved.close();
    server.id = first;
    await original.boot();
    expect(original.ready).toBeTrue();
    expect(deps.cleanupOwned).toHaveBeenCalledTimes(2);
    expect(original.queue.status(shiftId)?.latest?.message).toBe(
      "Cleanup verified after restart",
    );
  } finally {
    await engine.close();
    await moved.close();
    await original.close();
    runnerVault.close();
  }
});

test("legacy probes defer binding until the controller accepts every owner", async () => {
  const { runtime, deps, server } = fixture();
  const staged = mock((_hash: string) => {});
  deps.cleanupOwned.mockRejectedValueOnce(Error("Wrong home"));
  await expect(runtime.reap(owner, true, staged)).rejects.toThrow("Wrong home");
  expect(existsSync(identity())).toBeFalse();
  expect(staged).not.toHaveBeenCalled();
  server.id = second;
  expect(await runtime.reap(owner, true, staged)).toBe(2);
  expect(staged).toHaveBeenCalledTimes(1);
  expect(existsSync(identity())).toBeFalse();
});

test("an Omega planner response at its length cap settles its tokens and blocks dispatch on replay", async () => {
  const { deps, runtime, queue, shiftId, work } = fixture();
  deps.transport.mockResolvedValueOnce(
    Response.json({
      choices: [
        {
          message: { role: "assistant", content: "" },
          finish_reason: "length",
        },
      ],
      usage: {
        prompt_tokens: 79,
        completion_tokens: 256,
        completion_tokens_details: { reasoning_tokens: 256 },
        total_tokens: 335,
      },
    }),
  );
  const signal = new AbortController().signal;
  const session = await runtime.prepare(owner, signal);
  await expect(session(work, signal)).rejects.toThrow();
  expect(work.failure).toBe("rejected");
  expect(queue.ledger.totals(shiftId)).toMatchObject({
    requests: 1,
    unknown: 0,
    tokens: 335,
    reservedTokens: 0,
  });
  queue.restart(1200);
  const restarted = new Work(
    queue,
    vault,
    queue.move(shiftId, "prepared", 1210),
    { now: () => 1300, signal },
  );
  await expect(session(restarted, signal)).rejects.toThrow();
  expect(restarted.failure).toBe("rejected");
  expect(deps.transport).toHaveBeenCalledTimes(1);
  expect(
    queue.events(shiftId).filter((e) => e.outcome === "rejected"),
  ).toHaveLength(1);
});

test.each([
  ["stop", 100, 20, 119, 0],
  ["length", 100, 20, 0, 0],
  ["stop", 100, 20, 119, 10],
  ["length", 100, 20, 121, 21],
  ["stop", 100, 20, -1, 0],
  ["stop", 100, -1, 120, 0],
] as const)(
  "a %s receipt for %i + %i inconsistent with total %i or reasoning %i stays held",
  async (
    finish_reason,
    prompt_tokens,
    completion_tokens,
    total_tokens,
    reasoning_tokens,
  ) => {
    const { deps, runtime, queue, shiftId, work } = fixture();
    deps.transport.mockResolvedValueOnce(
      Response.json({
        choices: [
          {
            message: { role: "assistant", content: "calendar" },
            finish_reason,
          },
        ],
        usage: {
          prompt_tokens,
          completion_tokens,
          total_tokens,
          completion_tokens_details: { reasoning_tokens },
        },
      }),
    );
    const signal = new AbortController().signal;
    const session = await runtime.prepare(owner, signal);
    await expect(session(work, signal)).rejects.toThrow();
    expect(work.failure).toBe("held");
    expect(queue.ledger.totals(shiftId)).toMatchObject({
      requests: 0,
      unknown: 1,
      tokens: 0,
      reservedTokens: 8192,
    });
    expect(deps.transport).toHaveBeenCalledTimes(1);
  },
);

test.each(["length", "stop"])(
  "cache counts cannot substitute for prompt tokens on a %s reply",
  async (finish_reason) => {
    const { deps, runtime, queue, shiftId, work } = fixture();
    deps.transport.mockResolvedValueOnce(
      Response.json({
        choices: [
          {
            message: { role: "assistant", content: "calendar" },
            finish_reason,
          },
        ],
        usage: {
          completion_tokens: 20,
          cache_read_input_tokens: 5,
          cache_creation_input_tokens: 6,
        },
      }),
    );
    deps.transport.mockResolvedValueOnce(
      Response.json({
        choices: [
          {
            message: { role: "assistant", content: "NONE" },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
      }),
    );
    const signal = new AbortController().signal;
    const session = await runtime.prepare(owner, signal);
    if (finish_reason === "length") {
      await expect(session(work, signal)).rejects.toThrow();
      expect(work.failure).toBe("held");
      expect(queue.ledger.totals(shiftId)).toMatchObject({
        requests: 0,
        unknown: 1,
        tokens: 0,
        reservedTokens: 8192,
      });
      expect(deps.transport).toHaveBeenCalledTimes(1);
    } else {
      expect(await session(work, signal)).not.toBeNull();
      expect(queue.ledger.totals(shiftId)).toMatchObject({
        requests: 2,
        tokens: 8197,
        unknown: 0,
      });
      expect(
        queue
          .events(shiftId)
          .find((ev) => ev.jobId === "0.planner" && ev.outcome === "succeeded")
          ?.usage,
      ).toEqual({ outputTokens: 20 });
    }
  },
);

test("rank only after installation and feed the pinned module signals into the actual workflow", async () => {
  const { runtime, deps, work, install } = fixture();
  const signal = new AbortController().signal;
  await expect(runtime.rank!(["getMonth"], {}, signal)).rejects.toThrow(
    "Installation required",
  );
  expect(deps.rank).not.toHaveBeenCalled();
  const execute = await runtime.prepare(owner, signal);
  const ranking = await runtime.rank!(["getMonth"], {}, signal);
  expect(deps.rank).toHaveBeenCalledWith(
    ["getMonth"],
    {},
    { root: install.root, signal },
  );
  work.options.signals = ranking.rows[0].signals;
  const study = await execute(work, signal);
  expect(study?.signals).toEqual(fixed);
  const pinned = deps.livePorts.mock.calls[0][3].signals!;
  await expect(pinned("anotherModule")).rejects.toThrow();
  await expect(pinned("getMonth", AbortSignal.abort())).rejects.toThrow();
  deps.prepare.mockRejectedValueOnce(Error("reset"));
  await expect(runtime.prepare(owner, signal)).rejects.toThrow("reset");
  await expect(runtime.rank!(["getMonth"], {}, signal)).rejects.toThrow(
    "Installation required",
  );
});

test("a scheduled scope cannot fall back to a new live analysis", async () => {
  const { runtime, work, deps } = fixture();
  const signal = new AbortController().signal;
  const execute = await runtime.prepare(owner, signal);
  work.lease.schedule = { ref: digest("ranking"), order: ["getMonth"] };
  await expect(execute(work, signal)).rejects.toThrow(
    "Missing scheduled signals",
  );
  expect(deps.livePorts).not.toHaveBeenCalled();
  expect(deps.transport).not.toHaveBeenCalled();
});

test("an explicit draft binds preflight to the runner home and keeps the publisher on the original daemon", async () => {
  const { deps, controller, work, server } = fixture();
  const checkDraft = mock(async (_root: string, _signal: AbortSignal) => {});
  const publish = mock(async () => undefined);
  const machine = driver(home, "toolchain", key, {
    ...deps,
    checkDraft,
    publish,
  });
  const execute = await machine.prepare(owner, controller.signal);
  expect(checkDraft).not.toHaveBeenCalled();
  await machine.checkDraft!(controller.signal);
  expect(checkDraft).toHaveBeenCalledWith(home, controller.signal);
  const { study } = await example();
  const drain = new AbortController();
  await execute.publish!(work, study, drain.signal);
  expect(publish).toHaveBeenCalledWith(
    work,
    study,
    expect.objectContaining({ create: expect.any(Function) }),
    drain.signal,
  );
  expect(deps.livePorts.mock.calls[0][2]).toBe(work.options.signal);
  server.id = second;
  await expect(execute.publish!(work, study, drain.signal)).rejects.toThrow();
  expect(publish).toHaveBeenCalledTimes(1);
});

test.each([
  [1, "budget"],
  [2, "preflight"],
] as const)(
  "a request limit of %i stops the next call for %s when main moves during the scan",
  async (requestLimit, reason) => {
    const { deps, runtime } = fixture();
    const original = deps.livePorts.getMockImplementation()!;
    let checks = 0;
    deps.livePorts.mockImplementation((...args) => ({
      ...original(...args),
      async verifyBase() {
        if (++checks === 2) throw Error("private");
      },
    }));
    const state = openVault(join(root, "checks"), migrations);
    const engine = new Engine(state, runtime);
    try {
      await engine.boot();
      const { shiftId } = engine.start("pin", {
        ...trialPlan("getMonth"),
        mode: "shift",
        onUncertainModel: "scan",
        requestLimit,
        timezones: ["UTC", "Europe/Paris"],
      });
      await engine.idle();
      expect(checks).toBe(requestLimit);
      expect(deps.transport).toHaveBeenCalledTimes(1);
      expect(engine.queue.status(shiftId)).toMatchObject({
        state: "failed",
        reason,
        slot: 0,
        totals: {
          requests: 1,
          unknown: 0,
          reservedRequests: 0,
          reservedTokens: 0,
        },
      });
      expect(
        engine.queue.ledger.intent(shiftId, "0.investigator"),
      ).toBeUndefined();
      expect(JSON.stringify(engine.queue.events(shiftId))).not.toContain(
        "private",
      );
    } finally {
      await engine.close();
      state.close();
    }
  },
);

const scanPlan = {
  ...trialPlan("isWithinInterval"),
  mode: "shift" as const,
  timezones: ["UTC", "Asia/Kolkata", "Europe/Paris"],
  onUncertainModel: "scan" as const,
  requestLimit: 9,
  tokenLimit: 740000,
};

async function heldDriver(role: "planner" | "engineer") {
  const { deps, runtime } = fixture();
  const { study } = await example();
  const original = deps.livePorts.getMockImplementation()!;
  const generate = mock(async () => {
    throw Error(key);
  });
  const verifyBase = mock(async () => {});
  const testModule: Ports["test"] = async (_, options) =>
    options?.mutation?.status === "Killed"
      ? { ...study.baseline, outcome: "failed", passed: 0, failed: 1 }
      : study.baseline;
  deps.livePorts.mockImplementation((...args) => ({
    ...original(...args),
    generate,
    verifyBase,
    scan: async () => ({
      mutations: study.mutations,
      reportDigest: study.reportDigest,
    }),
    test: testModule,
  }));
  const replies = role === "engineer" ? ["calendar", "1"] : [];
  deps.transport.mockImplementation(async () => {
    if (!replies.length) throw Error(key);
    return Response.json({
      choices: [
        {
          message: { role: "assistant", content: replies.shift() },
          finish_reason: "stop",
        },
      ],
      usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
    });
  });
  const state = openVault(join(root, "scan-hold"), migrations);
  const engine = new Engine(state, runtime);
  return { engine, state, deps, generate, verifyBase };
}

test.each(["offline", "pause", "drift", "disabled"] as const)(
  "three pinned reads before a model charge handle %s without paying twice",
  async (kind) => {
    const { engine, state, deps, generate } = await heldDriver("engineer");
    const original = deps.livePorts.getMockImplementation()!;
    let checks = 0,
      reads = 0;
    const q = engine.queue;
    let id: string;
    deps.livePorts.mockImplementation((...args) => {
      const verifyBase: Ports["verifyBase"] = async (onRetry) => {
        if (++checks === 1) return;
        await verifyForkTip(
          { root: home, gitDir: home, toolsDir: home, targetDir: home },
          {
            onRetry,
            waitForRetry: async () => {},
            exec: async () => {
              if (++reads === 3) {
                if (kind === "pause")
                  engine.act("pause", id, "pause", q.get(id).revision);
                if (kind === "drift")
                  return {
                    code: 0,
                    stdout: "a".repeat(40) + "\trefs/heads/main\n",
                    stderr: "",
                  };
              }
              return {
                code: 128,
                stdout: "",
                stderr:
                  "fatal: unable to access '" +
                  origin +
                  "/': Could not resolve host: github.com\n",
              };
            },
          },
        );
      };
      return { ...original(...args), verifyBase };
    });
    try {
      await engine.boot();
      const { onUncertainModel, ...common } = scanPlan;
      id = engine.start("offline", {
        ...common,
        ...(kind !== "disabled" && { onForkUnavailable: "scan" }),
        ...(kind !== "offline" && { onUncertainModel }),
      }).shiftId;
      await engine.idle();
      if (kind === "pause") {
        expect(q.get(id)).toMatchObject({ state: "paused", slot: 1 });
        engine.act("resume", id, "resume", q.get(id).revision);
        await engine.idle();
      }
      const offline = kind === "offline" || kind === "pause";
      const s = q.status(id);
      expect(s).toMatchObject({
        state: offline ? "partial" : "failed",
        reason: offline ? "scope" : "preflight",
        accepted: offline ? 2 : 0,
        blocked: offline ? 1 : 0,
        totals: {
          requests: 1,
          tokens: 5,
          reservedRequests: 0,
          reservedTokens: 0,
          unknown: 0,
        },
      });
      expect(reads).toBe(3);
      expect(checks).toBe(2);
      expect(deps.transport).toHaveBeenCalledTimes(1);
      expect(generate).not.toHaveBeenCalled();
      expect(q.ledger.intent(id, "0.investigator")).toBeUndefined();
      const events = q.events(id, 0, 300);
      expect(events.filter((e) => e.jobId === "0.offline")).toHaveLength(
        Number(offline),
      );
      expect(events.filter((e) => e.jobId === "0.hold")).toBeEmpty();
      expect(JSON.stringify(events)).not.toContain("github.com");
      if (offline) {
        const { report } = await createReportReader(q, state)(id);
        expect(report.localScans).toEqual({
          studies: 2,
          controls: 2,
          survivors: 2,
          unconfirmed: 0,
        });
        expect(markdown(report)).toContain(
          "The fork read failed before a model request",
        );
        expect(markdown(report)).not.toContain("missing receipt");
        expect(
          reportSchema.safeParse({
            ...report,
            plan: { ...report.plan, onForkUnavailable: undefined },
          }).success,
        ).toBeFalse();
      }
    } finally {
      await engine.close();
      state.close();
    }
  },
);

test.each(["planner", "engineer"] as const)(
  "held %s keeps the reservation while Omega rechecks only later scopes locally",
  async (role) => {
    const { engine, state, deps, generate, verifyBase } =
      await heldDriver(role);
    const { queue } = engine;
    try {
      await engine.boot();
      const { shiftId } = engine.start("scan", scanPlan);
      await engine.idle();
      const paid = role === "engineer" ? 2 : 0;
      expect(queue.status(shiftId)).toMatchObject({
        state: "partial",
        reason: "scope",
        slot: 2,
        accepted: 2,
        blocked: 1,
        totals: {
          requests: paid,
          tokens: paid * 5,
          unknown: 1,
          reservedRequests: 1,
          reservedTokens: paid ? 220000 : 8192,
        },
      });
      expect(deps.transport).toHaveBeenCalledTimes(paid || 1);
      expect(generate).toHaveBeenCalledTimes(paid ? 1 : 0);
      expect(verifyBase).toHaveBeenCalledTimes(paid + 1);
      expect(queue.results(shiftId).map((r) => r.reason)).toEqual([
        "uncertain",
        null,
        null,
      ]);
      const events = queue.events(shiftId, 0, 300);
      expect(events.filter((e) => e.jobId === "0.hold")).toHaveLength(1);
      expect(JSON.stringify(events)).not.toContain(key);
      for (const slot of [1, 2]) {
        expect(
          events
            .filter((e) => e.jobId === slot + ".local")
            .map((e) => e.checkpoint),
        ).toEqual([1, 2, 3, 4, 5, 6]);
        expect(queue.ledger.ref(shiftId, slot + ".engineer")).toBeUndefined();
      }
      const path = join(home, "runs", shiftId);
      expect(readdirSync(path)).toHaveLength(2);
      const { report, proof } = await createReportReader(queue, state)(shiftId);
      expect(report).toMatchObject({
        localScans: { studies: 2, controls: 2, survivors: 2, unconfirmed: 0 },
        summary: { detected: 0, testsAdded: 0, killed: 1, survived: 1 },
      });
      const { mutations } = (await example()).study;
      for (const mutation of mutations) {
        const detail = proof(1, mutation.id);
        expect(detail).toMatchObject({
          finding: null,
          recheck: {
            confirmed: true,
            run: {
              outcome: mutation.status === "Killed" ? "failed" : "passed",
            },
          },
        });
        expect(
          proofSchema.safeParse({
            ...detail,
            recheck: { ...detail.recheck, confirmed: false },
          }).success,
        ).toBeFalse();
      }
      for (const change of [
        { plan: { ...report.plan, onUncertainModel: undefined } },
        { totals: { ...report.totals, unknown: 0 } },
        { totals: { ...report.totals, reservedRequests: 0 } },
        { localScans: { ...report.localScans, studies: 0 } },
        { localScans: { ...report.localScans, studies: 3 } },
        { localScans: { ...report.localScans, controls: 3 } },
        { localScans: { ...report.localScans, survivors: 3 } },
        { localScans: { ...report.localScans, unconfirmed: 5 } },
      ])
        expect(
          reportSchema.safeParse({ ...report, ...change }).success,
        ).toBeFalse();
      for (const name of readdirSync(path)) {
        const dir = join(path, name);
        expect(readdirSync(dir)).toEqual(["study.json"]);
        expect(await readStudy(join(dir, "study.json"))).toMatchObject({
          shiftId,
          signals: fixed,
          finding: null,
          proposal: null,
          localScan: {
            control: { run: { outcome: "failed" } },
            survivor: { run: { outcome: "passed" } },
          },
        });
      }
    } finally {
      await engine.close();
      state.close();
    }
  },
);

test("a scan requires the explicit model hold boundary even with valid credentials", async () => {
  const { runtime, work, deps } = fixture();
  const signal = new AbortController().signal;
  const session = await runtime.prepare(owner, signal);
  await expect(session.scan!(work, signal)).rejects.toThrow(
    "Local scan unavailable",
  );
  expect(deps.transport).not.toHaveBeenCalled();
});

test("reopening a drained local scan reuses four receipts without repeating a checkpoint", async () => {
  const { engine, state, deps } = await heldDriver("planner");
  const original = deps.livePorts.getMockImplementation()!;
  let controls = 0;
  let resume: Engine | undefined;
  let reopened: Vault | undefined;
  let id: string;
  deps.livePorts.mockImplementation((...args) => {
    const ports = original(...args);
    const run: Ports["test"] = async (module, opts) => {
      if (opts?.mutation?.status === "Killed" && ++controls === 1)
        engine.act("pause", id, "pause", engine.queue.get(id).revision);
      return ports.test(module, opts);
    };
    return { ...ports, test: run };
  });
  try {
    await engine.boot();
    id = engine.start("drain", {
      ...scanPlan,
      timezones: ["UTC", "Asia/Kolkata"],
    }).shiftId;
    await engine.idle();
    expect(engine.queue.status(id)).toMatchObject({
      state: "paused",
      slot: 1,
      checkpoint: 4,
    });
    await engine.close();
    state.close();
    reopened = openVault(join(root, "scan-hold"), migrations);
    resume = new Engine(reopened, driver(home, "toolchain", key, deps));
    await resume.boot();
    resume.act("resume", id, "resume", resume.queue.get(id).revision);
    await resume.idle();
    expect(resume.queue.status(id)).toMatchObject({
      state: "partial",
      accepted: 1,
      blocked: 1,
      reason: "scope",
    });
    const events = resume.queue.events(id, 0, 300);
    expect(
      events.filter((e) => e.jobId === "1.local").map((e) => e.checkpoint),
    ).toEqual([1, 2, 3, 4, 5, 6]);
    expect(
      events
        .filter((e) => e.outcome === "skipped" && e.kind === "step")
        .map((e) => e.jobId),
    ).toEqual(["1.baseline", "1.signals", "1.scan", "1.control"]);
    expect(controls).toBe(1);
    expect(deps.transport).toHaveBeenCalledTimes(1);
  } finally {
    if (reopened) {
      await resume?.close();
      reopened.close();
    } else {
      await engine.close();
      state.close();
    }
  }
});

test("a failed local checkpoint stops dispatch before the next tool", async () => {
  const { engine, state, deps } = await heldDriver("planner");
  try {
    state.db
      .exec(`CREATE TRIGGER refuse_checkpoint BEFORE INSERT ON shift_events
      WHEN json_extract(NEW.event,'$.jobId')='1.local'
      BEGIN SELECT RAISE(ABORT,'simulated checkpoint write error'); END`);
    await engine.boot();
    const { shiftId } = engine.start("write-error", scanPlan);
    await engine.idle();
    expect(engine.queue.status(shiftId)).toMatchObject({
      reason: "storage",
      slot: 1,
      blocked: 1,
      accepted: 0,
    });
    expect(engine.queue.ledger.ref(shiftId, "1.baseline")).toBeDefined();
    expect(engine.queue.ledger.ref(shiftId, "1.signals")).toBeUndefined();
    expect(deps.transport).toHaveBeenCalledTimes(1);
  } finally {
    await engine.close();
    state.close();
  }
});
