import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { digest, trialPlan } from "../../../packages/contracts/src";
import { openVault, type Vault } from "../../../packages/storage/src/vault";
import { Queue } from "../../../packages/storage/src/shifts/queue";
import { readStudy } from "../../../packages/workflows/src/bundle";
import { example } from "../../../packages/workflows/src/bundle/example";
import type { Ports } from "../../../packages/workflows/src/investigate";
import { Work } from "./work";
import { migrations } from "./scope";
import { driver } from "./driver";

const owner = digest("controller");
const key = "test-provider-key";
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
  const deps = {
    cleanupOwned: mock(async () => 2),
    prepare: mock(async () => install),
    livePorts: mock(() => ports),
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
  const runtime = driver(home, "toolchain", key, deps);
  return { deps, work, controller, runtime, install, shiftId, queue };
}

test("first reap and preparation share private cache and owner, then run and save one checkpointed scope", async () => {
  const { deps, runtime, work, install, controller, shiftId, queue } =
    fixture();
  const cache = join(home, "cache");
  expect(await runtime.reap(owner)).toBe(2);
  expect(deps.cleanupOwned).toHaveBeenCalledWith(cache, owner, {
    legacy: false,
  });
  expect(await runtime.reap(owner, true)).toBe(2);
  expect(deps.cleanupOwned).toHaveBeenCalledWith(cache, owner, {
    legacy: true,
  });
  for (const dir of [home, cache])
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  const signal = new AbortController().signal;
  const session = await runtime.prepare(owner, signal);
  expect(deps.prepare).toHaveBeenCalledWith(cache, "toolchain", {
    owner,
    signal,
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
    { owner },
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
