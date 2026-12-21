import { afterEach, expect, mock, spyOn, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderTest, type Proposal } from "../../adapters/src/engineer";
import type { Command, withWorktree } from "../../adapters/src/host";
import { Lab } from "../../adapters/src/lab";
import {
  digest,
  forkBase,
  makeMutation,
  type Patch,
} from "../../contracts/src";
import { AccountedRejection } from "../../contracts/src/rejection";
import { livePorts, replayPorts } from "./live";

const name = "isWithinInterval";
const source = "return time <= end;\n";
const originalTest = `import { it, expect } from "vitest";
import { isWithinInterval } from "./index.ts";
`;
const mutation = makeMutation({
  module: name,
  sourceDigest: digest(source),
  operator: "EqualityOperator",
  start: { line: 1, column: 12 },
  end: { line: 1, column: 14 },
  replacement: "<",
  status: "Survived",
  reportId: "1",
});
const proposal: Proposal = {
  title: "includes the end",
  args: [100, { start: 0, end: 100 }],
  result: "value",
  expected: true,
};
const { testSource, title } = renderTest(name, originalTest, proposal);
const path = `pkgs/core/src/${name}/test.ts`;
const block = testSource.slice(originalTest.length);
const diff = `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -2,0 +3,${block.split("\n").length - 1} @@\n+${block.slice(0, -1).replaceAll("\n", "\n+")}\n`;
const patch: Patch = {
  version: 1,
  module: name,
  path,
  title,
  diff,
  id: digest(diff),
  testId: digest(block),
  beforeDigest: digest(originalTest),
  afterDigest: digest(testSource),
};
const response = {
  effective_model: "gpt-6.3-astra",
  provider: "openai_codex",
  schema_version: 1,
  exit_code: 0,
  exit_classification: "success",
  model_steps: 1,
  outcome: { status: "completed" },
  structured_output: proposal,
  usage: { turn: { input_tokens: 17, output_tokens: 10 } },
  sandbox_degraded: false,
  tools: { calls: 0, successes: 0, errors: 0, denials: 0 },
  permissions: { mode: "fail-on-ask", auto_approved: 0, denied: 0 },
  stop_reason: "end_turn",
  effective_restrictions: {
    deny_patterns: ["*"],
    max_model_requests: 1,
    max_output_tokens: 2048,
    no_subagents: true,
    no_memory_auto_save: true,
  },
};
const roots: string[] = [];
afterEach(() => {
  for (const dir of roots.splice(0))
    rmSync(dir, { recursive: true, force: true });
});
function fixture(change?: (dir: string) => void, owner?: string) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "ports-")));
  roots.push(root);
  const install = {
    root,
    targetDir: join(root, "target"),
    gitDir: join(root, "git"),
    toolsDir: join(root, "tools"),
  };
  const controller = new AbortController();
  const dirs: string[] = [];
  const checkout: typeof withWorktree = async (installation, run, options) => {
    expect(installation).toEqual(install);
    expect(options?.offline).toBe(true);
    expect(options?.owner).toBe(owner);
    expect(options?.signal).toBe(controller.signal);
    const dir = mkdtempSync(join(root, "trial-"));
    dirs.push(dir);
    const folder = join(dir, "pkgs/core/src", name);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "index.ts"), source);
    writeFileSync(join(dir, path), originalTest);
    change?.(folder);
    return run(dir);
  };
  const sample = {
    failed: false,
    numRuns: 100,
    counterexample: null,
    reportDigest: digest("sample"),
  };
  const lab: Pick<Lab, "test" | "scan" | "property"> = {
    async test(module, options) {
      expect(this).toBe(lab);
      expect(module).toBe(name);
      expect(options).toEqual({ quality: true });
      return {
        outcome: "passed",
        passed: 1,
        failed: 0,
        skipped: 0,
        reportDigest: digest("pass"),
        detail: "passed",
      };
    },
    async scan(module) {
      expect(this).toBe(lab);
      expect(module).toBe(name);
      return { mutations: [mutation], reportDigest: digest("scan") };
    },
    async property(m) {
      expect(this).toBe(lab);
      expect(m).toEqual(mutation);
      return { seed: 1729, original: sample, mutant: sample };
    },
  };
  const createPatch = mock(async (dir: string) => {
    writeFileSync(join(dir, path), testSource);
    return patch;
  });
  const exec = mock(async (_command: Command) => ({
    code: 0,
    stdout: JSON.stringify(response),
    stderr: "",
  }));
  const signals = mock(async (module: string, signal?: AbortSignal) => {
    expect(module).toBe(name);
    expect(signal).toBe(controller.signal);
    return {
      status: "unavailable" as const,
      revision: null,
      coverage: null,
      complexity: null,
      issues: null,
      ncloc: null,
    };
  });
  const deps = { owner, lab, checkout, createPatch, exec, signals };
  const args = [install, "Europe/Paris", controller.signal, deps] as const;
  return {
    dirs,
    install,
    controller,
    ...deps,
    live: livePorts(...args),
    replay: replayPorts(...args),
  };
}

test("live sends only pinned inputs to isolated proposal and patches an independent checkout", async () => {
  const { live, dirs, exec, controller } = fixture();
  expect((await live.signals(name)).status).toBe("unavailable");
  expect((await live.property(mutation)).seed).toBe(1729);
  const result = await live.generate(mutation, "check endpoint");
  expect(result.proposal).toEqual(proposal);
  expect(result.usage.inputTokens).toBe(17);
  const [command] = exec.mock.calls[0];
  expect(command.signal).toBe(controller.signal);
  for (const input of [source, originalTest, "Europe/Paris", "check endpoint"])
    expect(command.input).toContain(JSON.stringify(input));
  expect(await live.patch(name, result.proposal)).toEqual({
    patch,
    originalTest,
    testSource,
  });
  expect(new Set(dirs).size).toBe(2);
});

test("live generation preserves the receipt of a completed but invalid proposal", async () => {
  const { live, exec, createPatch } = fixture();
  exec.mockResolvedValueOnce({
    code: 0,
    stdout: JSON.stringify({
      ...response,
      structured_output: { ...proposal, code: "private payload" },
      usage: {
        turn: {
          ...response.usage.turn,
          estimated_usd_micros: 22,
          subscription_covered_usd_micros: 0,
        },
      },
    }),
    stderr: "private",
  });
  const error: unknown = await live.generate(mutation).catch((error) => error);
  expect(error).toBeInstanceOf(AccountedRejection);
  expect(error).toMatchObject({
    message: "Invalid proposal",
    provider: "tirion",
    usage: {
      inputTokens: 17,
      outputTokens: 10,
      estimatedUsdMicros: 22,
      coveredUsdMicros: 0,
    },
  });
  expect(JSON.stringify(error)).not.toContain("private");
  expect(exec).toHaveBeenCalledTimes(1);
  expect(createPatch).not.toHaveBeenCalled();
});

test("live generation sanitizes preflight, provider and unconfirmed metadata failures", async () => {
  const { live, exec } = fixture();
  const attempt = async (feedback?: string) => {
    const result = live.generate(mutation, feedback);
    await expect(result).rejects.toThrow(/^Invalid proposal$/);
    await expect(result).rejects.not.toBeInstanceOf(AccountedRejection);
  };
  await attempt("Authorization: Bearer private");
  expect(exec).not.toHaveBeenCalled();
  exec.mockRejectedValueOnce(Error("private"));
  await attempt();
  for (const patch of [
    { usage: undefined },
    { sandbox_degraded: true },
    { outcome: { status: "failed" } },
  ]) {
    exec.mockResolvedValueOnce({
      code: 0,
      stdout: JSON.stringify({ ...response, structured_output: {}, ...patch }),
      stderr: "private",
    });
    await attempt();
  }
  expect(exec).toHaveBeenCalledTimes(4);
});

test("replay exposes only local operations, preserves lab receivers and rejects unsafe paths and proposals", async () => {
  const { replay, dirs, signals, exec, createPatch } = fixture();
  expect(Object.keys(replay).sort()).toEqual(["patch", "scan", "test"]);
  const { scan, test: run } = replay;
  expect((await scan(name)).mutations).toEqual([mutation]);
  expect((await run(name, { quality: true })).passed).toBe(1);
  for (const bad of ["../private", "constructor", "https://private"]) {
    await expect(replay.patch(bad, proposal)).rejects.toThrow(
      /^Invalid module$/,
    );
    await expect(scan(bad)).rejects.toThrow(/^Invalid module$/);
    await expect(run(bad)).rejects.toThrow(/^Invalid module$/);
  }
  expect(dirs).toHaveLength(0);
  await expect(
    replay.patch(name, { ...proposal, title: "private\ncode" }),
  ).rejects.toThrow(/^Patch rejected$/);
  expect(createPatch).not.toHaveBeenCalled();
  expect(await replay.patch(name, proposal)).toEqual({
    patch,
    originalTest,
    testSource,
  });
  expect(signals).not.toHaveBeenCalled();
  expect(exec).not.toHaveBeenCalled();
});

test("rejects mismatched, oversized and linked inputs before provider launch", async () => {
  for (const change of [
    (folder: string) => writeFileSync(join(folder, "index.ts"), source + " "),
    (folder: string) =>
      writeFileSync(join(folder, "test.ts"), originalTest + " ".repeat(131072)),
    (folder: string) => {
      const file = join(folder, "test.ts");
      rmSync(file);
      symlinkSync("index.ts", file);
    },
  ]) {
    const { live, exec, dirs } = fixture(change);
    await expect(
      live.generate({ ...mutation, module: "../private" }),
    ).rejects.toThrow(/^Invalid module$/);
    expect(dirs).toHaveLength(0);
    await expect(live.generate(mutation)).rejects.toThrow(/^Invalid proposal$/);
    expect(exec).not.toHaveBeenCalled();
  }
});

test("rejects changed file, mismatched patch identities and private errors", async () => {
  const { replay, createPatch } = fixture();
  createPatch.mockImplementationOnce(async (dir) => {
    writeFileSync(join(dir, path), testSource + " ");
    return patch;
  });
  for (const fields of [
    { beforeDigest: digest("other") },
    { afterDigest: digest("other") },
    { title: "other" },
  ])
    createPatch.mockImplementationOnce(async (dir) => {
      writeFileSync(join(dir, path), testSource);
      return { ...patch, ...fields };
    });
  createPatch.mockRejectedValueOnce(Error("/private/untrusted"));
  for (let i = 0; i < 5; i++)
    await expect(replay.patch(name, proposal)).rejects.toThrow(
      /^Patch rejected$/,
    );
});

test("cancellation blocks dispatch and discards late results without echoing reasons", async () => {
  const { live, controller, exec, dirs, signals } = fixture();
  signals.mockImplementationOnce(async () => {
    controller.abort("private");
    return {
      status: "unavailable",
      revision: null,
      coverage: null,
      complexity: null,
      issues: null,
      ncloc: null,
    };
  });
  await expect(live.signals(name)).rejects.toThrow(/^Command cancelled$/);
  await expect(live.generate(mutation)).rejects.toThrow(/^Command cancelled$/);
  await expect(live.patch(name, proposal)).rejects.toThrow(
    /^Command cancelled$/,
  );
  expect(dirs).toHaveLength(0);
  expect(exec).not.toHaveBeenCalled();
});

test("the runner generation reaches local worktrees and real Lab construction only", async () => {
  const owner = digest("one runner generation");
  const { live, replay, controller, exec, install } = fixture(undefined, owner);
  const seen: Lab[] = [];
  const scan = spyOn(Lab.prototype, "scan").mockImplementation(async function (
    this: Lab,
  ) {
    seen.push(this);
    return { mutations: [], reportDigest: digest("scan") };
  });
  try {
    for (const ports of [livePorts, replayPorts]) {
      await ports(install, "UTC", controller.signal, { owner }).scan(name);
    }
  } finally {
    scan.mockRestore();
  }
  const expected = new Lab(install, {
    owner,
    timezone: "UTC",
    signal: controller.signal,
  });
  expect(seen).toEqual([expected, expected]);
  await live.generate(mutation);
  await replay.patch(name, proposal);
  expect(JSON.stringify(exec.mock.calls)).not.toContain(owner);
});

test("live generation validates a local snapshot once and defers provider work", async () => {
  const { live, dirs, exec } = fixture();
  await expect(
    live.prepareGeneration(mutation, "Bearer private"),
  ).rejects.toThrow(/^Invalid proposal$/);
  const send = await live.prepareGeneration(mutation, "check endpoint");
  expect(exec).not.toHaveBeenCalled();
  expect(dirs).toHaveLength(2);
  rmSync(dirs[1], { recursive: true });
  expect((await send()).proposal).toEqual(proposal);
  expect(exec.mock.calls[0][0].input).toContain("check endpoint");
  expect(exec.mock.calls[0][0].input).toContain(JSON.stringify(originalTest));
  await expect(send()).rejects.toThrow(/^Invalid proposal$/);
  expect(exec).toHaveBeenCalledTimes(1);
  expect(dirs).toHaveLength(2);
});

test("cancelling after input preparation prevents dispatch", async () => {
  const { live, controller, exec } = fixture();
  const send = await live.prepareGeneration(mutation);
  controller.abort("private");
  await expect(send()).rejects.toThrow(/^Command cancelled$/);
  expect(exec).not.toHaveBeenCalled();
});

test("a prompt guard rejects module documentation during preparation", async () => {
  const annotated = source + "// token: private\n";
  const { live, exec } = fixture((folder) =>
    writeFileSync(join(folder, "index.ts"), annotated),
  );
  const current = makeMutation({
    ...mutation,
    sourceDigest: digest(annotated),
  });
  await expect(live.prepareGeneration(current)).rejects.toThrow(
    /^Invalid proposal$/,
  );
  expect(exec).not.toHaveBeenCalled();
});

test("live model preflight forwards transient fork reads for durable recording", async () => {
  const { live, exec } = fixture();
  exec.mockResolvedValueOnce({
    code: 128,
    stdout: "",
    stderr:
      "fatal: unable to access 'https://github.com/tutankhAman/date-fns.git/': Could not resolve host: github.com\n",
  });
  exec.mockResolvedValueOnce({
    code: 0,
    stdout: forkBase + "\trefs/heads/main\n",
    stderr: "",
  });
  const retry = mock((attempt: number, ms: number) => {
    expect(exec).toHaveBeenCalledTimes(1);
    expect(attempt).toBe(2);
    expect(ms).toBeGreaterThanOrEqual(7500);
    expect(ms).toBeLessThan(8000);
  });
  await live.verifyBase(retry);
  expect(retry).toHaveBeenCalledTimes(1);
  expect(exec).toHaveBeenCalledTimes(2);
}, 15_000);

test("live work rechecks the advertised main tip and replay has no such network capability", async () => {
  const { live, replay, exec, controller } = fixture();
  expect(replay).not.toHaveProperty("verifyBase");
  exec.mockResolvedValueOnce({
    code: 0,
    stdout: forkBase + "\trefs/heads/main\n",
    stderr: "",
  });
  await live.verifyBase();
  const [{ argv, signal }] = exec.mock.calls[0];
  expect(argv).toContain("ls-remote");
  expect(signal).toBe(controller.signal);
  exec.mockResolvedValueOnce({
    code: 0,
    stdout: "f".repeat(40) + "\trefs/heads/main\n",
    stderr: "",
  });
  await expect(live.verifyBase()).rejects.toThrow();
});
