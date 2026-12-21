import { expect, mock, test } from "bun:test";
import { prepareProposal, renderTest } from "../../adapters/src/engineer";
import { publication } from "../../adapters/src/fork/identity";
import { gateSchema, type Gate } from "../../adapters/src/gate";
import { workflows } from "../../adapters/src/gate/actions";
import { dashboard } from "../../adapters/src/gate/sonar";
import { digest, fingerprint, target } from "../../contracts/src";
import { AccountedRejection } from "../../contracts/src/rejection";
import { example } from "./bundle/example";
import { appendDiff, group, regenerate } from "./change/candidate";
import { pair, source } from "./change/fixtures";
import { replay } from "./change/replay";
import { changeSchema, type Change } from "./change/schema";
import type { Ports, Step, Tasks } from "./investigate";
import { repair, repairable } from "./repair";
import { usageFor } from "./usage";

async function setup() {
  const { study, originalTest, testSource, patch, test } = await example();
  const entries = group([study]);
  const mutationIds = entries.map((e) => e.mutation.id);
  const head = "d".repeat(40);
  const change = changeSchema.parse({
    version: 1,
    base: target.baseSha,
    parent: target.baseSha,
    head,
    module: study.module,
    timezone: study.timezone,
    path: patch.path,
    diff: appendDiff(patch.path, originalTest, testSource),
    titles: [patch.title],
    mutationIds,
    beforeDigest: digest(originalTest),
    afterDigest: digest(testSource),
    proofs: await replay(entries, originalTest, testSource, test),
  });
  const issue = { path: patch.path, line: 4, rule: "typescript:S1234" };
  const gate = gateSchema.parse({
    pr: 1,
    head,
    branch: publication(mutationIds, target.baseSha).branch,
    status: "failed",
    url: "https://github.com/tutankhAman/date-fns/pull/1",
    checks: workflows.map(([name], i) => ({
      name,
      status: "ready",
      runId: i + 1,
      attempt: 1,
    })),
    sonar: {
      status: "failed",
      url: dashboard(1),
      revision: head,
      findings: [issue],
    },
  });
  return { study, originalTest, testSource, test, patch, change, issue, gate };
}

test("a grouped publication is left for review even if all proofs pass", async () => {
  const { study, change, gate } = await setup();
  const { studies, originalTest } = await pair();
  const entries = group(studies);
  const combined = regenerate(entries, originalTest, source);
  const proofs = await replay(
    entries,
    originalTest,
    combined,
    async (_, options) => {
      if (!options?.testSource) return study.baseline;
      if (options.mutation)
        return {
          ...study.baseline,
          outcome: "assertion",
          passed: 2,
          failed: 1,
        };
      return { ...study.baseline, passed: 3 };
    },
  );
  const mutationIds = entries.map((e) => e.mutation.id);
  const grouped = changeSchema.parse({
    ...change,
    mutationIds,
    proofs,
    titles: entries.map((e) => e.patch.title),
    afterDigest: digest(combined),
    diff: appendDiff(change.path, originalTest, combined),
  });
  const branch = publication(mutationIds, target.baseSha).branch;
  for (const item of studies)
    expect(repairable(item, grouped, { ...gate, branch }, 1)).toBeFalse();
});

test("published formatting can change whitespace without changing the verified test", async () => {
  const { study, originalTest, testSource, change, gate } = await setup();
  const formatted = testSource.replace("  expect(", "    expect(");
  expect(formatted).not.toBe(testSource);
  const changed = {
    ...change,
    diff: appendDiff(change.path, originalTest, formatted),
  };
  expect(repairable(study, changed, gate, 1)).toBeFalse();
  expect(
    repairable(study, { ...changed, afterDigest: digest(formatted) }, gate, 1),
  ).toBeTrue();
});

test("only two attempts and evidence from the published mutation qualify for repair", async () => {
  const { study, change, gate } = await setup();
  for (const n of [1, 2]) expect(repairable(study, change, gate, n)).toBeTrue();
  for (const n of [0, -1, 1.5, 3, NaN])
    expect(repairable(study, change, gate, n)).toBeFalse();
  expect(repairable({ ...study, finding: null }, change, gate, 1)).toBeFalse();
  const [proof] = change.proofs;
  for (const patch of [
    { timezone: "Europe/Paris" },
    { head: "f".repeat(40) },
    { beforeDigest: digest("other") },
    { afterDigest: digest("other") },
    { diff: change.diff.replace("-2,0 +3", "-1,0 +2") },
    ...["studyDigest", "proofDigest", "patchId", "testId", "mutationId"].map(
      (k) => ({ proofs: [{ ...proof, [k]: digest("other") }] }),
    ),
  ])
    expect(
      repairable(study, { ...change, ...patch } as Change, gate, 1),
    ).toBeFalse();
});

test("stale, non-actionable and unrelated findings cannot authorize a repair", async () => {
  const { study, change, gate, issue } = await setup();
  const { sonar, checks } = gate;
  const issues = (...rows: unknown[]) => ({
    sonar: { ...sonar, findings: rows },
  });
  expect(
    repairable(
      study,
      change,
      {
        ...gate,
        sonar: { ...sonar, findings: [issue, { ...issue, line: 5 }] },
      },
      1,
    ),
  ).toBeTrue();
  for (const patch of [
    { branch: "nibbles/" + "0".repeat(64) },
    { status: "stale" },
    { sonar: { ...sonar, revision: "e".repeat(40) } },
    { checks: [{ ...checks[0], status: "failed" }, ...checks.slice(1)] },
    issues(),
    issues({ ...issue, line: 2 }),
    issues({ ...issue, line: 80 }),
    issues({ ...issue, rule: "private" }),
    issues({ ...issue, message: "private" }),
    issues(issue, { ...issue, path: "pkgs/core/src/isBefore/test.ts" }),
  ])
    expect(
      repairable(study, change, { ...gate, ...patch } as Gate, 1),
    ).toBeFalse();
});

async function worker() {
  const env = await setup();
  const { study, change, gate, originalTest } = env;
  const next = {
    ...study.proposal!,
    proposal: {
      ...study.proposal!.proposal,
      title: "excludes a later timestamp",
      args: [7, { start: 0, end: 5 }],
    },
  };
  const sample = {
    numRuns: 100,
    failed: false,
    counterexample: null,
    reportDigest: digest("property"),
  };
  const generate = mock<Ports["generate"]>(async () => next);
  const test = mock<Ports["test"]>(async (name, opts) => ({
    ...(await env.test(name, opts)),
    reportDigest: digest("fresh"),
  }));
  const patch = mock<Ports["patch"]>(async (name, proposal) => {
    const { title, testSource } = renderTest(name, originalTest, proposal);
    const diff = appendDiff(change.path, originalTest, testSource);
    return {
      originalTest,
      testSource,
      patch: {
        ...env.patch,
        title,
        diff,
        id: digest(diff),
        testId: digest(testSource.slice(originalTest.length)),
        afterDigest: digest(testSource),
      },
    };
  });
  const property = mock<Ports["property"]>(async () => ({
    seed: 1729,
    original: sample,
    mutant: sample,
  }));
  const ports: Ports = {
    test,
    generate,
    patch,
    property,
    scan: async () => {
      throw Error("unexpected scan");
    },
    signals: async () => {
      throw Error("unexpected planning");
    },
  };
  const jobs = new Map<string, { step: Step; result: unknown }>();
  const admissions: Step[] = [];
  const tasks: Tasks = {
    async perform(step, run) {
      admissions.push(step);
      const saved = jobs.get(step.key);
      if (saved) {
        if (fingerprint(step) !== fingerprint(saved.step))
          throw Error("Mismatched retry");
        return JSON.parse(JSON.stringify(saved.result));
      }
      const result = await run();
      jobs.set(step.key, { step, result: structuredClone(result) });
      return result;
    },
    read() {
      throw Error("unexpected read");
    },
  };
  const run = (attempt = 1, current = gate) =>
    repair(study, change, current, attempt, ports, tasks);
  return {
    ...env,
    next,
    jobs,
    generate,
    test,
    patch,
    property,
    ports,
    run,
    admissions,
  };
}

test("a repair reruns baseline, proof, holdout and properties for the same survivor", async () => {
  const {
    run,
    study,
    change,
    gate,
    issue,
    generate,
    property,
    jobs,
    test,
    next,
  } = await worker();
  const before = fingerprint([study, change, gate]);
  const result = await run();
  expect(fingerprint([study, change, gate])).toBe(before);
  expect(result.finding?.mutation).toEqual(study.finding!.mutation);
  expect(result.finding?.proof.verdict).toBe("verified");
  expect(result.finding?.patch.testId).not.toBe(study.finding!.patch.testId);
  expect(result.baseline.reportDigest).toBe(digest("fresh"));
  expect(result.proposal).toEqual(next);
  expect(result.holdout?.mutationId).toBe(study.mutations[1].id);
  expect(result.property?.seed).toBe(1729);
  expect(property).toHaveBeenCalledTimes(1);
  expect(test.mock.calls[0]).toEqual([study.module]);
  expect(test.mock.calls.some(([, opts]) => opts?.quality)).toBeTrue();
  expect(generate).toHaveBeenCalledTimes(1);
  const [mutation, feedback] = generate.mock.calls[0];
  expect(mutation).toEqual(study.finding!.mutation);
  expect(JSON.parse(feedback!)).toMatchObject({
    previous: study.proposal!.proposal,
    path: change.path,
    first: 3,
    findings: [issue],
  });
  expect(feedback).not.toContain(gate.url);
  const job = jobs.get("repair.1.engineer")!;
  expect(job.step).toEqual({
    key: "repair.1.engineer",
    charge: "tirion",
    role: "engineer",
    summary: "Revise the reported test",
    input: {
      feedbackDigest: digest(feedback!),
      head: gate.head,
      branch: gate.branch,
      pr: gate.pr,
      attempt: 1,
      mutationId: mutation.id,
      studyDigest: fingerprint(study),
      changeDigest: fingerprint(change),
      baselineRef: fingerprint(result.baseline),
    },
  });
  expect(usageFor(job.step.charge, job.result)).toEqual(next.usage);
  for (const key of [
    "baseline",
    "engineer",
    "patch",
    "proof",
    "holdout",
    "property",
    "verify",
  ])
    expect(jobs.has("repair.1." + key)).toBeTrue();
});

test("recovery reuses generation, invalidates changed input and separates attempts", async () => {
  const { run, gate, issue, generate, patch } = await worker();
  patch.mockRejectedValueOnce(Error("interrupted"));
  await expect(run()).rejects.toThrow("interrupted");
  const result = await run();
  expect(await run()).toEqual(result);
  const different = {
    ...gate,
    sonar: { ...gate.sonar, findings: [{ ...issue, line: 5 }] },
  };
  await expect(run(1, different)).rejects.toThrow("Mismatched retry");
  expect(generate).toHaveBeenCalledTimes(1);
  expect(await run(2, different)).toEqual(result);
  expect(generate).toHaveBeenCalledTimes(2);
});

test("invalid gates, exhausted attempts and a broken baseline never dispatch", async () => {
  const { run, study, gate, jobs, test, generate } = await worker();
  await expect(run(3)).rejects.toThrow();
  await expect(
    run(1, { ...gate, branch: "nibbles/" + "a".repeat(64) }),
  ).rejects.toThrow();
  expect(jobs.size).toBe(0);
  test.mockResolvedValueOnce({ ...study.baseline, passed: 2 });
  await expect(run()).rejects.toThrow();
  expect(generate).not.toHaveBeenCalled();
});

test("a rejected model receipt survives and an unchanged proposal never reaches verification", async () => {
  const { run, generate, next, patch, study } = await worker();
  const receipt = new AccountedRejection("tirion", next.usage);
  generate.mockRejectedValueOnce(receipt);
  await expect(run()).rejects.toBe(receipt);
  generate.mockResolvedValueOnce({
    ...study.proposal!,
    usage: { ...next.usage, inputTokens: 1 },
  });
  await expect(run(2)).rejects.toThrow();
  expect(patch).not.toHaveBeenCalled();
});

test("a test that still passes the mutation cannot replace the verified study", async () => {
  const { run, study, ports, property } = await worker();
  ports.test = async (_, opts) => ({
    ...study.baseline,
    passed: opts?.testSource ? 2 : 1,
  });
  await expect(run()).rejects.toThrow();
  expect(property).not.toHaveBeenCalled();
});

test("a rejected local input cannot admit a paid repair", async () => {
  const { run, ports, admissions, originalTest } = await worker();
  const exec = mock(async () => {
    throw Error("unexpected dispatch");
  });
  const prepare: NonNullable<Ports["prepareGeneration"]> = async (
    mutation,
    feedback,
  ) =>
    prepareProposal(
      {
        module: mutation.module,
        mutation,
        source,
        timezone: "UTC",
        feedback,
        tests: originalTest + "// api_key: private\n",
      },
      { exec },
    );
  ports.prepareGeneration = prepare;
  ports.generate = async (m, f) => (await prepare(m, f))();
  await expect(run()).rejects.toThrow(/^Invalid proposal$/);
  expect(admissions.map((step) => step.key)).toEqual(["repair.1.baseline"]);
  expect(exec).not.toHaveBeenCalled();
});

test("repair preparation preserves task identity and a completed receipt across recovery", async () => {
  const { run, ports, jobs, next, generate, study } = await worker();
  const send = mock(async () => next);
  const prepare = mock<NonNullable<Ports["prepareGeneration"]>>(
    async () => send,
  );
  ports.prepareGeneration = prepare;
  const first = await run();
  const original = await worker();
  await original.run();
  expect(jobs.get("repair.1.engineer")?.step).toEqual(
    original.jobs.get("repair.1.engineer")?.step,
  );
  expect(prepare.mock.calls[0][0]).toEqual(study.finding!.mutation);
  expect(prepare.mock.calls[0][1]).toEqual(original.generate.mock.calls[0][1]);
  expect(await run()).toEqual(first);
  expect(send).toHaveBeenCalledTimes(1);
  expect(generate).not.toHaveBeenCalled();
});

test("a provider rejection after admission retains its accounted receipt", async () => {
  const { run, ports, next, admissions } = await worker();
  const receipt = new AccountedRejection("tirion", next.usage);
  ports.prepareGeneration = async () => async () => {
    throw receipt;
  };
  await expect(run()).rejects.toBe(receipt);
  expect(admissions.filter((s) => s.charge === "tirion")).toHaveLength(1);
});
