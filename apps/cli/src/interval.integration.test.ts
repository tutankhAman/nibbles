import { expect, test } from "bun:test";
import { join } from "node:path";
import { eventSchema, fingerprint } from "../../../packages/contracts/src";
import { readStudy } from "../../../packages/workflows/src/bundle";
import { summarize } from "../../../packages/workflows/src/proof";

const dir = join(import.meta.dir, "../../../examples/interval");

test("the public interval patch and its six observations describe exactly one additional detection", async () => {
  const { finding, mutations, holdout, property } = await readStudy(
    join(dir, "study.json"),
  );
  if (!finding) throw Error("Missing demonstrated finding");
  expect(finding.patch.diff).toBe(
    await Bun.file(join(dir, "test.patch")).text(),
  );
  expect(finding.proof.runs.map((r) => r.mutationId)).toEqual(
    Array(6).fill(finding.mutation.id),
  );
  expect(
    finding.proof.runs.map((r) => [r.stage, r.passed, r.failed, r.skipped]),
  ).toEqual([
    ["baseline", 3148, 0, 19],
    ["survivor", 3148, 0, 19],
    ["clean", 3149, 0, 19],
    ["repeat", 3149, 0, 19],
    ["changed", 3148, 1, 19],
    ["regression", 3149, 0, 19],
  ]);
  expect(summarize(mutations, [finding])).toMatchObject({
    total: 20,
    killed: 19,
    survived: 1,
    detected: 1,
    remaining: 0,
    testsAdded: 1,
  });
  expect(holdout?.outcome).toBe("already-detected");
  expect(property?.mutant.counterexample).toEqual({ start: 0, end: 0 });
});

test("the public trace pairs each job and links its outputs through publication", async () => {
  const study = await readStudy(join(dir, "study.json"));
  const {
    shiftId,
    baseline,
    signals,
    focus,
    mutations,
    reportDigest,
    proposal,
    finding,
    holdout,
    property,
  } = study;
  if (!finding || !proposal) throw Error("Missing completed study");
  const lines = (await Bun.file(join(dir, "events.jsonl")).text())
    .trimEnd()
    .split("\n");
  expect(lines).toHaveLength(24);
  const results = new Map<string, string>();
  let last = 0;
  for (const [i, line] of lines.entries()) {
    const { resultRef, usage, ...rest } = JSON.parse(line);
    const event = eventSchema.parse(rest);
    expect(event).toMatchObject({
      shiftId,
      seq: i + 1,
      attempt: 1,
      outcome: i % 2 ? "succeeded" : "started",
    });
    expect(Date.parse(event.at)).toBeGreaterThanOrEqual(last);
    last = Date.parse(event.at);
    if (i % 2 === 0) {
      expect(resultRef).toBeUndefined();
      expect(usage).toBeUndefined();
      continue;
    }
    const { jobId, role, inputDigest, message } = event;
    expect(JSON.parse(lines[i - 1])).toMatchObject({
      jobId,
      role,
      inputDigest,
      message,
    });
    expect(resultRef).toMatch(/^[a-f0-9]{64}$/);
    const value = jobId === "planner" ? focus : "1";
    if (jobId === "planner" || jobId === "investigator")
      expect(resultRef).toBe(fingerprint({ content: value, usage }));
    if (jobId === "engineer") expect(usage).toEqual(proposal.usage);
    results.set(jobId, resultRef);
  }
  expect(results.size).toBe(12);
  const scanRef = fingerprint({ focus, mutations, reportDigest });
  const proposalRef = fingerprint({
    scanRef,
    mutationId: finding.mutation.id,
    proposal,
  });
  expect(Object.fromEntries(results)).toMatchObject({
    baseline: fingerprint(baseline),
    signals: fingerprint(signals),
    scan: scanRef,
    engineer: proposalRef,
    patch: fingerprint(finding.patch),
    proof: fingerprint(finding),
    property: fingerprint(property),
    holdout: fingerprint(holdout),
    verify: fingerprint({ proposalRef, finding, property, holdout }),
    publish: fingerprint(study),
  });
});
