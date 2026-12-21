import { expect, mock, test } from "bun:test";
import {
  digest,
  fingerprint,
  forkBase,
  makeMutation,
  type Mutation,
} from "../../contracts/src";
import { example } from "./bundle/example";
import { parseStudy } from "./bundle/study";
import type { Step, Tasks, Ports } from "./investigate";
import { summarize } from "./proof";
import { runLocalScan } from "./local-scan";

const { study } = await example();
const {
  shiftId,
  module: name,
  timezone,
  baseline,
  mutations,
  reportDigest,
} = study;
const scope = { shiftId, module: name, timezone };
const [survived, killed] = mutations;
const signals = {
  ...study.signals,
  status: "available" as const,
  revision: forkBase,
  coverage: 75,
};
const failed = {
  ...baseline,
  passed: 0,
  failed: 1,
  detail: "Expected test result not observed",
  outcome: "failed" as const,
};

function setup(population: Mutation[] = mutations) {
  const steps: Step[] = [];
  const saved = new Map<string, string>();
  const results = new Map<string, unknown>();
  const tasks: Tasks = {
    async perform(step, run, verify) {
      if (verify || step.charge) throw Error("Unexpected model operation");
      const key = fingerprint(step);
      const cached = saved.get(key);
      if (cached) return this.read(cached);
      const result = await run();
      const ref = fingerprint(result);
      saved.set(key, ref);
      results.set(ref, structuredClone(result));
      steps.push(step);
      return result;
    },
    read<T>(ref: string) {
      return structuredClone(results.get(ref)) as T;
    },
  };
  const ports = {
    test: mock<Ports["test"]>(async (_, opts) =>
      opts?.mutation?.status === "Killed" ? failed : baseline,
    ),
    scan: mock<Ports["scan"]>(async () => ({
      mutations: population,
      reportDigest,
    })),
    signals: mock<Ports["signals"]>(async () => signals),
  };
  const run = (opts: Parameters<typeof runLocalScan>[3] = {}) =>
    runLocalScan(scope, ports, tasks, opts);
  return { steps, run, ports, tasks, results };
}

test("Omega hands off scan evidence to unchanged tests and commits no new detections", async () => {
  const { run, steps, ports } = setup();
  const checkpoints: number[] = [];
  const output = await run({
    onCheckpoint: (index) => checkpoints.push(index),
  });
  expect(checkpoints).toEqual([1, 2, 3, 4, 5, 6]);
  expect(ports.test.mock.calls).toEqual([
    [name],
    [name, { mutation: killed }],
    [name, { mutation: survived }],
  ]);
  expect(ports.signals.mock.calls).toEqual([[name]]);
  expect(ports.scan.mock.calls).toEqual([[name]]);
  const localScan = {
    control: { mutationId: killed.id, run: failed },
    survivor: { mutationId: survived.id, run: baseline },
  };
  const scan = { focus: "calendar" as const, mutations, reportDigest };
  const base = { ...scope, baseline, signals };
  expect(output).toEqual({
    version: 1,
    ...base,
    ...scan,
    localScan,
    proposal: null,
    finding: null,
    property: null,
    holdout: null,
  });
  const study = parseStudy(output);
  expect(study).toEqual(output!);
  expect(summarize(study.mutations, [])).toMatchObject({
    detected: 0,
    testsAdded: 0,
    remaining: 1,
  });
  const scanRef = fingerprint(scan);
  const sessionId = fingerprint(scope);
  expect(
    steps.map(({ key, role, summary, input }) => [key, role, summary, input]),
  ).toEqual([
    ["baseline", "verifier", "Run original tests", { sessionId }],
    ["signals", "planner", "Read module signals", { sessionId }],
    [
      "scan",
      "investigator",
      "Scan local mutations",
      { module: name, focus: "calendar" },
    ],
    [
      "control",
      "verifier",
      "Recheck killed mutation",
      { scanRef, mutationId: killed.id },
    ],
    [
      "survivor",
      "verifier",
      "Recheck surviving mutation",
      { scanRef, mutationId: survived.id },
    ],
    [
      "publish",
      "publisher",
      "Publish local scan",
      {
        baseRef: fingerprint(base),
        scanRef,
        localScanRef: fingerprint(localScan),
      },
    ],
  ]);
});

test("pause at a real scan checkpoint and re-enter the slot without repeating saved work", async () => {
  const { steps, run, ports } = setup();
  const drain = new AbortController();
  const checkpoints: number[] = [];
  expect(
    await run({
      drain: drain.signal,
      onCheckpoint(index) {
        checkpoints.push(index);
        if (index === 3) drain.abort();
      },
    }),
  ).toBeNull();
  expect(checkpoints).toEqual([1, 2, 3]);
  expect(steps.map((step) => step.key)).toEqual([
    "baseline",
    "signals",
    "scan",
  ]);
  const complete = await run();
  expect(complete?.localScan?.control?.mutationId).toBe(killed.id);
  expect(await run()).toEqual(complete);
  expect(steps).toHaveLength(6);
  expect(ports.test).toHaveBeenCalledTimes(3);
  expect(ports.signals).toHaveBeenCalledTimes(1);
  expect(ports.scan).toHaveBeenCalledTimes(1);
});

test("a missing candidate produces explicit null evidence without a rerun or placeholder task", async () => {
  for (const list of [[survived], [killed], []]) {
    const { steps, run, ports } = setup(list);
    const checkpoints: number[] = [];
    const result = await run({ onCheckpoint: (i) => checkpoints.push(i) });
    expect(checkpoints).toEqual([1, 2, 3, 4, 5, 6]);
    expect(result?.localScan).toEqual({
      control: list.includes(killed)
        ? { mutationId: killed.id, run: failed }
        : null,
      survivor: list.includes(survived)
        ? { mutationId: survived.id, run: baseline }
        : null,
    });
    expect(ports.test).toHaveBeenCalledTimes(list.length + 1);
    expect(steps).toHaveLength(4 + list.length);
  }
});

test("record discordant controls and inconclusive survivors without changing Stryker counts", async () => {
  const { run, ports } = setup();
  const timeout = {
    ...baseline,
    passed: 0,
    outcome: "timeout" as const,
    detail: "Tests timed out",
  };
  ports.test.mockImplementation(async (_, opts) =>
    opts?.mutation?.id === survived.id ? timeout : baseline,
  );
  const output = await run();
  expect(output?.mutations).toEqual(mutations);
  expect(output?.localScan).toEqual({
    control: { mutationId: killed.id, run: baseline },
    survivor: { mutationId: survived.id, run: timeout },
  });
  expect(output?.finding).toBeNull();
});

test("a closed or malformed scope cannot start work", async () => {
  const { tasks, steps, ports, run } = setup();
  const controller = new AbortController();
  controller.abort();
  expect(await run({ drain: controller.signal })).toBeNull();
  await expect(run({ signal: controller.signal })).rejects.toMatchObject({
    name: "AbortError",
  });
  await expect(
    runLocalScan({ ...scope, timezone: "private" }, ports, tasks),
  ).rejects.toThrow(/^Invalid local scope$/);
  expect(steps).toBeEmpty();
  expect(ports.test).not.toHaveBeenCalled();
});

test("abort during an unmodified run stops before saving its result or reading the next mutation", async () => {
  const { steps, run, ports } = setup();
  const controller = new AbortController();
  ports.test.mockImplementation(async (_, opts) => {
    if (opts?.mutation) controller.abort();
    return baseline;
  });
  await expect(run({ signal: controller.signal })).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(steps.map((step) => step.key)).toEqual([
    "baseline",
    "signals",
    "scan",
  ]);
  expect(ports.test).toHaveBeenCalledTimes(2);
});

test("a failed baseline or stale analysis stops before mutation testing", async () => {
  const first = setup();
  first.ports.test.mockResolvedValue(failed);
  await expect(first.run()).rejects.toThrow(/^Baseline failed$/);
  expect(first.ports.signals).not.toHaveBeenCalled();
  const second = setup();
  second.ports.signals.mockResolvedValue(study.signals);
  await expect(second.run()).rejects.toThrow(/^Sonar signals unavailable$/);
  expect(second.ports.scan).not.toHaveBeenCalled();
});

test("only distinct mutations from one pinned module and source may run", async () => {
  for (const other of [
    survived,
    { ...killed, id: digest("wrong") },
    makeMutation({ ...killed, module: "isAfter" }),
    makeMutation({ ...killed, sourceDigest: digest("other") }),
  ]) {
    const { run, steps, ports } = setup([survived, other]);
    await expect(run()).rejects.toThrow(/^Local scan failed$/);
    expect(steps.map((step) => step.key)).toEqual(["baseline", "signals"]);
    expect(ports.test).toHaveBeenCalledTimes(1);
  }
});

test("a failed tool and unsafe detail are redacted before handing off or persisting", async () => {
  for (const throws of [false, true]) {
    const { run, steps, ports } = setup();
    ports.test.mockImplementation(async (_, opts) => {
      if (!opts?.mutation) return baseline;
      if (throws) throw Error("private");
      return { ...failed, detail: "private" };
    });
    const seen: number[] = [];
    await expect(run({ onCheckpoint: (i) => seen.push(i) })).rejects.toThrow(
      /^Local scan failed$/,
    );
    expect(seen).toEqual([1, 2, 3]);
    expect(steps.map((step) => step.key)).toEqual([
      "baseline",
      "signals",
      "scan",
    ]);
  }
});

test("a mismatched scan ref or cached publication cannot substitute evidence", async () => {
  for (const target of ["scan", "publish"]) {
    const { steps, run, results } = setup();
    const result = await run();
    const scan = { focus: "calendar", mutations, reportDigest };
    if (target === "scan")
      results.set(fingerprint(scan), { ...scan, mutations: [killed] });
    else
      results.set(fingerprint(result), {
        ...result,
        timezone: "Europe/London",
      });
    await expect(run()).rejects.toThrow(/^Local scan failed$/);
    expect(steps).toHaveLength(6);
  }
});

test("the final artifact is checked by digest and read errors stay private", async () => {
  const { tasks, run } = setup();
  const output = await run();
  const read = tasks.read;
  let count = 0;
  tasks.read = <T>(ref: string) => {
    if (ref === fingerprint(output) && ++count === 2) throw Error("private");
    return read<T>(ref);
  };
  await expect(run()).rejects.toThrow(/^Local scan failed$/);
});

test("a rejected checkpoint stops the next work item", async () => {
  const { steps, run } = setup();
  await expect(
    run({
      onCheckpoint(i) {
        if (i === 2) throw Error("checkpoint unavailable");
      },
    }),
  ).rejects.toThrow();
  expect(steps.map((step) => step.key)).toEqual(["baseline", "signals"]);
});
