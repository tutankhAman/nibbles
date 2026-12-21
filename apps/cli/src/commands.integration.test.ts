import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeMutation } from "../../../packages/contracts/src";
import { readStudy, saveStudy } from "../../../packages/workflows/src/bundle";
import { example } from "../../../packages/workflows/src/bundle/example";
import type { Ports } from "../../../packages/workflows/src/investigate";
import { commands, type Io } from "./commands";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(realpathSync(tmpdir()), "commands-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

async function fixture(choice = "1") {
  const files = await example();
  const { study } = files;
  const sample = {
    failed: false,
    numRuns: 100,
    counterexample: null,
    reportDigest: study.reportDigest,
  };
  const ports: Ports = {
    scan: async () => ({
      mutations: study.mutations,
      reportDigest: study.reportDigest,
    }),
    test: mock(files.test),
    patch: async () => files,
    signals: async () => study.signals,
    generate: mock(async () => study.proposal!),
    property: async () => ({ seed: 1729, original: sample, mutant: sample }),
  };
  const generate = mock(async () => ({
    content: choice,
    raw: "fixture-secret",
  })).mockResolvedValueOnce({ content: "boundary", raw: "fixture-secret" });
  const install = { root, targetDir: root, gitDir: root, toolsDir: root };
  const out: string[] = [],
    progress: string[] = [];
  const io: Io = {
    dataRoot: root,
    toolchain: "tools",
    apiKey: "fixture-secret",
    out: (line) => out.push(line),
    progress: (line) => progress.push(line),
    prepare: mock(async () => install),
    livePorts: mock(() => ports),
    replayPorts: mock(() => ports),
    provider: mock(() => ({
      id: "fixture",
      supports: ["text"] as ["text"],
      generate,
    })),
  };
  async function json(...args: string[]) {
    const code = await commands([...args, "--json"], io);
    expect(out).toHaveLength(1);
    return { code, result: JSON.parse(out.pop()!) };
  }
  return { io, install, study, ports, generate, out, progress, json };
}

function trace(id: string) {
  return readFileSync(join(root, "runs", id, "events.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
}

test("help and invalid invocations never prepare or dispatch", async () => {
  const { io, out, json } = await fixture();
  expect(await commands([], io)).toBe(0);
  expect(out.join(" ")).toContain("trial --live");
  out.length = 0;
  expect((await json("--help")).code).toBe(0);
  for (const args of [
    ["trial"],
    ["trial", "--live", "--module", "../private"],
    ["trial", "--live", "--live"],
    ["trial", "--live", "--module"],
    ["prepare", "--json"],
    ["prepare", "--live"],
    ["replay"],
    ["replay", "--private"],
    ["replay", "file", "extra"],
    ["sample"],
  ]) {
    const { code, result } = await json(...args);
    expect(code).not.toBe(0);
    expect(result.error).toBeTruthy();
    expect(JSON.stringify(result)).not.toContain("private");
  }
  io.apiKey = " ";
  expect((await json("trial", "--live")).code).not.toBe(0);
  expect(io.prepare).not.toHaveBeenCalled();
  expect(io.provider).not.toHaveBeenCalled();
  expect(readdirSync(root)).toEqual([]);
});

test("prepare warms only the configured cache and reports known failures", async () => {
  const { io, json } = await fixture();
  io.signal = new AbortController().signal;
  expect((await json("prepare")).code).toBe(0);
  expect(io.prepare).toHaveBeenCalledWith(join(root, "cache"), "tools", {
    signal: io.signal,
  });
  expect(io.provider).not.toHaveBeenCalled();
  io.prepare = async () => {
    throw Error("Invalid cache");
  };
  expect((await json("prepare")).result).toMatchObject({
    step: "prepare",
    error: "Invalid cache",
  });
});

test.each([
  "Offline image unavailable",
  "Fork base verification failed",
  "Installed dependencies failed verification",
  "Invalid sandbox mount",
])("prepare reports %s verbatim only on an exact match", async (message) => {
  const { io, json } = await fixture();
  io.prepare = async () => {
    throw Error(message);
  };
  expect(await json("prepare")).toEqual({
    code: 1,
    result: { step: "prepare", error: message },
  });
  io.prepare = async () => {
    throw Error(message + " " + root);
  };
  expect(await json("prepare")).toEqual({
    code: 1,
    result: { step: "prepare", error: "Operation failed" },
  });
});

test("cancelled offline setup cannot start replay even if prepare returns successfully", async () => {
  const { io, json, study, install } = await fixture();
  const path = await saveStudy(root, study);
  const control = new AbortController();
  io.signal = control.signal;
  io.prepare = async () => {
    control.abort(Error(root));
    return install;
  };
  expect(await json("replay", path)).toEqual({
    code: 1,
    result: {
      runId: study.shiftId,
      step: "prepare",
      error: "Operation aborted",
    },
  });
  expect(io.replayPorts).not.toHaveBeenCalled();
});

async function rejectDestination(home: string) {
  const { io, json, generate, ports, progress } = await fixture();
  io.dataRoot = home;
  const before = readdirSync(root, { recursive: true });
  const { code, result } = await json("trial", "--live");
  expect(io.prepare).not.toHaveBeenCalled();
  expect(io.provider).not.toHaveBeenCalled();
  expect(io.livePorts).not.toHaveBeenCalled();
  expect(generate).not.toHaveBeenCalled();
  expect(ports.generate).not.toHaveBeenCalled();
  expect(readdirSync(root, { recursive: true })).toEqual(before);
  expect(code).toBe(1);
  expect(result).toMatchObject({
    step: "create run",
    error: "Invalid study destination",
  });
  expect(JSON.stringify([result, progress])).not.toContain(root);
}

test("a linked home or ancestor cannot redirect a live trial", async () => {
  const target = join(root, "target");
  mkdirSync(target, { mode: 0o700 });
  const alias = join(root, "alias");
  symlinkSync(target, alias);
  await rejectDestination(alias);
  await rejectDestination(join(alias, "nested"));
  expect(readdirSync(target)).toEqual([]);
});

test("a linked runs directory cannot receive any live trial data", async () => {
  const target = join(root, "target");
  mkdirSync(target, { mode: 0o700 });
  symlinkSync(target, join(root, "runs"));
  await rejectDestination(root);
  expect(readdirSync(target)).toEqual([]);
});

test.each([0o755, 0o500])(
  "trial requires private writable home and runs directories (mode %i)",
  async (mode) => {
    const home = join(root, "home");
    const runs = join(home, "runs");
    for (const path of [home, runs]) {
      mkdirSync(path);
      chmodSync(path, mode);
      try {
        await rejectDestination(home);
      } finally {
        chmodSync(path, 0o700);
      }
    }
  },
);

test("real SDK trial saves fresh private evidence and started-only progress", async () => {
  const { json, io, study, generate, progress, install } = await fixture();
  study.mutations.push(
    makeMutation({
      ...study.mutations[0],
      replacement: "0",
      status: "Timeout",
      reportId: "3",
    }),
  );
  const { code, result } = await json("trial", "--live");
  expect(code).toBe(0);
  expect(result.verdict).toBe("verified");
  expect(result.summary).toMatchObject({
    killed: 1,
    detected: 1,
    timeout: 1,
    testsAdded: 1,
  });
  expect(result.runId).not.toBe(study.shiftId);
  const dir = join(root, "runs", result.runId);
  expect(statSync(dir).mode & 0o777).toBe(0o700);
  expect(result.studyPath.startsWith(dir + "/")).toBe(true);
  expect((await readStudy(result.studyPath)).shiftId).toBe(result.runId);
  expect(io.livePorts).toHaveBeenCalledWith(
    install,
    "UTC",
    expect.any(AbortSignal),
  );
  expect(generate).toHaveBeenCalledTimes(2);
  const events = trace(result.runId);
  expect(progress).toHaveLength(
    events.filter((e) => e.outcome === "started").length,
  );
  expect(progress[0]).toMatch(/^\d{4}-.*Z .*verifier.*Run original tests/);
  expect(progress.filter((line) => line.includes("Tirion"))).toHaveLength(1);
  expect(JSON.stringify([events, result, progress])).not.toContain(
    "fixture-secret",
  );
});

test("offline replay checks six fresh stages without a model or new evidence", async () => {
  const { io, study, out, ports, install, json } = await fixture();
  const path = await saveStudy(root, study);
  const before = readdirSync(root, { recursive: true });
  delete io.apiKey;
  expect(await commands(["replay", path], io)).toBe(0);
  expect(io.prepare).toHaveBeenCalledWith(join(root, "cache"), "tools", {
    offline: true,
    signal: undefined,
  });
  expect(io.replayPorts).toHaveBeenCalledWith(install, "UTC", undefined);
  expect(ports.test).toHaveBeenCalledTimes(6);
  const text = out.splice(0).join("\n");
  for (const part of [
    "Nibbles",
    "Verified locally",
    "UTC",
    "1/2",
    "2/2",
    study.finding!.patch.title,
    study.mutations[0].id.slice(0, 8),
    "intended failure",
    "study.json",
  ])
    expect(text).toContain(part);
  expect(text.split("\n").length).toBeLessThanOrEqual(19);
  expect(text.split("\n").every((line) => line.length <= 100)).toBe(true);
  ports.scan = async () => {
    throw Error(root);
  };
  const { code, result } = await json("replay", path);
  expect(code).not.toBe(0);
  expect(result.error).toBe("Replay failed");
  expect(JSON.stringify(result)).not.toContain(root);
  expect(result.verdict).not.toBe("verified");
  expect(io.provider).not.toHaveBeenCalled();
  expect(io.livePorts).not.toHaveBeenCalled();
  expect(readdirSync(root, { recursive: true })).toEqual(before);
});

test("offline progress tracks each dispatch and stops at the failed check", async () => {
  const { study, ports, progress, json } = await fixture();
  const path = await saveStudy(root, study);
  const run = ports.test;
  const seen: string[] = [];
  ports.test = (name, options) => {
    seen.push(progress.at(-1) ?? "");
    return run(name, options);
  };
  expect((await json("replay", path)).code).toBe(0);
  expect(progress.slice(0, 1)).toEqual([
    `Replay · ${study.shiftId.slice(0, 8)} · ${study.module}`,
  ]);
  expect(seen).toEqual([
    expect.stringMatching(/baseline.*original tests/i),
    expect.stringMatching(/exact mutation/i),
    expect.stringMatching(/clean.*1\/2/i),
    expect.stringMatching(/clean.*2\/2/i),
    expect.stringMatching(/changed.*mutation/i),
    expect.stringMatching(/regression/i),
  ]);
  expect(progress.slice(1)).toEqual(seen);
  progress.length = 0;
  ports.test = async (name, options) => {
    if (options?.testSource) throw Error(root);
    return run(name, options);
  };
  expect((await json("replay", path)).code).toBe(1);
  expect(progress.slice(1)).toEqual(seen.slice(0, 3));
  expect(progress.join(" ")).not.toContain(root);
});

test("offline human report shows only the fresh changed assertion", async () => {
  const { io, study, ports, out, json } = await fixture();
  const path = await saveStudy(root, study);
  const run = ports.test;
  const detail = `src/${study.module}/test.ts:126:57 · expected true to be false`;
  ports.test = async (name, options) => {
    const result = await run(name, options);
    return {
      ...result,
      detail: result.outcome === "assertion" ? detail : root,
    };
  };
  expect(await commands(["replay", path], io)).toBe(0);
  expect(out.join("\n")).toContain(detail);
  expect(out.join("\n")).not.toContain(root);
  out.length = 0;
  expect(JSON.stringify((await json("replay", path)).result)).not.toContain(
    detail,
  );
});

test("human output distinguishes original detections from additions and stays compact", async () => {
  const { io, study, ports, progress, out } = await fixture();
  const run = ports.test;
  ports.test = async (name, options) => {
    const result = await run(name, options);
    return {
      ...result,
      passed: result.passed + 3147,
      skipped: 19,
      detail:
        result.outcome === "assertion"
          ? `src/${study.module}/test.ts:131:5 · expected true to be false`
          : "",
    };
  };
  expect(await commands(["trial", "--live"], io)).toBe(0);
  expect(out.join("\n")).toContain(
    "1/2 original · 1 newly verified · 2/2 total",
  );
  expect(out.join("\n")).toContain("3148 passed");
  expect(out.join("\n")).toContain("19 skipped");
  expect(out.join("\n")).toContain("Property");
  expect(out.join("\n")).toContain("Holdout");
  expect(out.join("\n")).toContain("study.json");
  expect(out.join("\n")).not.toContain(root);
  const lines = [...progress, ...out].join("\n").split("\n");
  expect(lines.length).toBeLessThanOrEqual(30);
  expect(lines.every((line) => line.length <= 100)).toBe(true);
});

test("replay never prints arbitrary paths or assertion text from worker results", async () => {
  const { io, study, ports, out } = await fixture();
  const path = await saveStudy(join(root, "private"), study);
  const run = ports.test;
  const prefix = `src/${study.module}/test.ts:126:57 · expected true to be `;
  for (const detail of [
    prefix + "fixture-secret",
    prefix + "false\n" + root,
    prefix.replace(study.module, "private") + "false",
    prefix + "9".repeat(101),
  ]) {
    ports.test = async (name, options) => ({
      ...(await run(name, options)),
      detail,
    });
    expect(await commands(["replay", path], io)).toBe(0);
    const text = out.splice(0).join("\n");
    expect(text).toContain("supplied study.json");
    expect(text).not.toContain("private");
    expect(text).not.toContain(prefix);
    expect(text).not.toContain(root);
  }
});

test.each([
  [null, "No mutations found"],
  ["Timeout", "No measured mutations"],
  ["NoCoverage", "1 uncovered"],
  ["Killed", "No surviving mutations"],
] as const)(
  "human report distinguishes %s results from false detections",
  async (status, label) => {
    const { io, study, out } = await fixture("NONE");
    study.mutations = status ? [{ ...study.mutations[1], status }] : [];
    expect(await commands(["trial", "--live"], io)).toBe(0);
    const text = out.join("\n");
    expect(text).toContain(label);
    expect(text).toContain("1 passed");
    expect(text).not.toContain("0/0");
  },
);

test("zero survivors and rejected proofs save different truthful outcomes", async () => {
  const zero = await fixture("NONE");
  zero.study.mutations = [];
  const first = await zero.json("trial", "--live", "--module", "isAfter");
  expect(first.code).toBe(0);
  expect(first.result.summary.detected).toBe(0);
  expect((await readStudy(first.result.studyPath)).module).toBe("isAfter");
  expect(zero.ports.generate).not.toHaveBeenCalled();
  expect(zero.progress.join(" ")).not.toContain("Tirion");
  const rejected = await fixture();
  rejected.ports.test = async (_, opts) => ({
    ...rejected.study.baseline,
    passed: opts?.testSource ? 2 : 1,
  });
  const second = await rejected.json("trial", "--live");
  expect(second.code).not.toBe(0);
  expect(second.result.verdict).toBe("rejected");
  expect(second.result.summary.detected).toBe(0);
  expect((await readStudy(second.result.studyPath)).shiftId).not.toBe(
    first.result.runId,
  );
});

test("invalid investigator response leaves a failed log, no retries or leaked output", async () => {
  const { json, ports, generate, progress } = await fixture("private");
  const { code, result } = await json("trial", "--live");
  expect(code).not.toBe(0);
  expect(result.step).toBe("investigator");
  expect(generate).toHaveBeenCalledTimes(2);
  expect(ports.generate).not.toHaveBeenCalled();
  const events = trace(result.runId);
  expect(events.at(-1).outcome).toBe("failed");
  expect(readdirSync(join(root, "runs", result.runId))).toEqual([
    "events.jsonl",
  ]);
  expect(JSON.stringify([events, result, progress])).not.toMatch(
    /private|fixture-secret/,
  );
});

test("cancel during baseline stops before model dispatch and reports safely on stderr", async () => {
  const { io, ports, progress, out, generate, study } = await fixture();
  const control = new AbortController();
  io.signal = control.signal;
  ports.test = async () => {
    control.abort(Error(root));
    return study.baseline;
  };
  expect(await commands(["trial", "--live"], io)).not.toBe(0);
  expect(out).toEqual([]);
  expect(progress.at(-1)).toMatch(/baseline.*abort/i);
  expect(progress.join(" ")).not.toContain(root);
  expect(generate).not.toHaveBeenCalled();
});

test.each([1, 2, 3])(
  "a changed fork before trial model request %i prevents dispatch",
  async (at) => {
    const { json, ports, generate, progress } = await fixture();
    let checks = 0;
    ports.verifyBase = async () => {
      if (++checks === at) throw Error("private");
    };
    const { code, result } = await json("trial", "--live");
    expect(code).toBe(1);
    expect(checks).toBe(at);
    const role = ["planner", "investigator", "engineer"][at - 1];
    const events = trace(result.runId);
    expect(events.some((e) => e.jobId === role)).toBeFalse();
    expect(events.at(-1)).toMatchObject({
      jobId: "preflight." + role,
      role: "verifier",
      outcome: "failed",
      message: "Fork base verification failed",
    });
    expect(result).toMatchObject({
      step: "preflight." + role,
      error: "Fork base verification failed",
    });
    expect(generate).toHaveBeenCalledTimes(at - 1);
    expect(ports.generate).not.toHaveBeenCalled();
    expect(
      JSON.stringify([progress, result, trace(result.runId)]),
    ).not.toContain("private");
  },
);
