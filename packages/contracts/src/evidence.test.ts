import { expect, test } from "bun:test";
import * as c from "./index";

const sourceDigest = "b".repeat(64);
const span = {
  module: "isAfter",
  sourceDigest,
  operator: "EqualityOperator",
  start: { line: 1, column: 0 },
  end: { line: 1, column: 2 },
  replacement: "!=",
};
const fields = { ...span, status: "Survived", reportId: "0" } as const;

test("mutation identity binds exactly the source edit", () => {
  const mutation = c.makeMutation(fields);
  expect(mutation.id).toBe(
    c.fingerprint({ baseSha: c.target.baseSha, ...span }),
  );
  expect(
    c.makeMutation({ ...fields, status: "Killed", reportId: "99" }).id,
  ).toBe(mutation.id);
  for (const invalid of [
    { replacement: "==" },
    { sourceDigest: "abc" },
    { status: "Unknown" },
    { extra: true },
    { start: { ...span.start, extra: true } },
  ])
    expect(
      c.mutationSchema.safeParse({ ...mutation, ...invalid }).success,
    ).toBeFalse();
  for (const start of [
    { line: 0, column: 0 },
    { line: 1, column: -1 },
    span.end,
    { line: 2, column: 0 },
  ])
    expect(() => c.makeMutation({ ...fields, start })).toThrow();
});

function patchFor(
  module = "isAfter",
  block = 'it("checks equality", check)\n',
) {
  const path = `pkgs/core/src/${module}/test.ts`;
  const diff = `diff --git a/${path} b/${path}\nindex 0123456..abcdef0 100644\n--- a/${path}\n+++ b/${path}\n@@ -1 +1,2 @@\n existing\n+${block}`;
  return {
    version: 1 as const,
    id: c.digest(diff),
    testId: c.digest(block),
    module,
    path,
    beforeDigest: sourceDigest,
    afterDigest: c.digest("existing\n" + block),
    title: "Check equality",
    diff,
  };
}

test("patch binds the unified diff, added block, and module path", () => {
  const patch = patchFor();
  expect(c.patchSchema.parse(patch)).toEqual(patch);
  for (const invalid of [
    { id: sourceDigest },
    { testId: sourceDigest },
    { module: "format" },
    { path: "../test.ts" },
    { afterDigest: "wrong" },
    patchFor("isAfter", "é".repeat(17000) + "\n"),
  ])
    expect(
      c.patchSchema.safeParse({ ...patch, ...invalid }).success,
    ).toBeFalse();
  for (const diff of [
    "not a patch",
    patch.diff.replaceAll("isAfter", "format"),
    patch.diff + patch.diff,
    patch.diff.replace("@@ -1", "bad -1"),
  ])
    expect(
      c.patchSchema.safeParse({ ...patch, diff, id: c.digest(diff) }).success,
    ).toBeFalse();
});

function evidence() {
  const mutation = c.makeMutation(fields);
  const patch = patchFor();
  const ids = { mutationId: mutation.id, patchId: patch.id };
  const runs = (
    [
      "baseline",
      "survivor",
      "clean",
      "repeat",
      "changed",
      "regression",
    ] as const
  ).map((stage, i): c.Run => ({
    mutationId: mutation.id,
    stage,
    outcome: i === 4 ? "assertion" : "passed",
    passed: i < 2 || i === 4 ? 3 : 4,
    skipped: 2,
    failed: i === 4 ? 1 : 0,
    reportDigest: sourceDigest,
    detail: "",
  }));
  const proof: c.Proof = {
    version: 1 as const,
    ...ids,
    verdict: "verified",
    reason: "detected",
    runs,
  };
  return {
    version: 1 as const,
    id: c.fingerprint(ids),
    mutation,
    patch,
    proof,
  };
}

test("verified proof requires six ordered runs and exactly one new test detecting the change", () => {
  const { proof } = evidence();
  const { runs } = proof;
  expect(c.proofSchema.parse(proof)).toEqual(proof);
  for (const invalid of [runs.slice(1), [...runs, runs[0]], runs.toReversed()])
    expect(
      c.proofSchema.safeParse({ ...proof, runs: invalid }).success,
    ).toBeFalse();
  for (const [i, run] of runs.entries()) {
    for (const change of [
      { mutationId: sourceDigest },
      { passed: run.passed + 1 },
      { failed: run.failed + 1 },
      { skipped: 1 },
      { outcome: "timeout" },
      { reportDigest: "x" },
      { extra: 1 },
    ])
      expect(
        c.proofSchema.safeParse({
          ...proof,
          runs: runs.map((item, index) =>
            index === i ? { ...run, ...change } : item,
          ),
        }).success,
      ).toBeFalse();
  }
  const changed = runs[4];
  for (const change of [
    { outcome: "passed" },
    { failed: 0, passed: 4 },
    { failed: 2, passed: 2 },
  ])
    expect(
      c.proofSchema.safeParse({
        ...proof,
        runs: runs.map((item, index) =>
          index === 4 ? { ...changed, ...change } : item,
        ),
      }).success,
    ).toBeFalse();
  for (const verdict of ["inconclusive", "rejected"] as const) {
    const partial = { ...proof, verdict, runs: [runs[0]] };
    expect(c.proofSchema.parse(partial)).toEqual(partial);
    expect(
      c.proofSchema.safeParse({ ...partial, mutationId: sourceDigest }).success,
    ).toBeFalse();
  }
});

test("finding links proof, patch, mutation and module", () => {
  const finding = evidence();
  const { proof } = finding;
  expect(c.findingSchema.parse(finding)).toEqual(finding);
  const patch = patchFor("format");
  const ids = { mutationId: proof.mutationId, patchId: patch.id };
  for (const invalid of [
    { id: sourceDigest },
    { proof: { ...proof, patchId: sourceDigest } },
    {
      proof: {
        ...proof,
        mutationId: sourceDigest,
        runs: [],
        verdict: "rejected",
      },
    },
    { patch, proof: { ...proof, ...ids }, id: c.fingerprint(ids) },
  ])
    expect(
      c.findingSchema.safeParse({ ...finding, ...invalid }).success,
    ).toBeFalse();
});

test("evidence cannot certify removals, replacements or a mode change", () => {
  const p = patchFor();
  for (const diff of [
    p.diff.replace("100644", "100755"),
    p.diff.replace("+1,2", "+1").replace("\n existing", "\n-existing"),
    p.diff
      .replace("-1 +1,2", "-1,2 +1,2")
      .replace("\n existing", "\n-removed\n existing"),
    p.diff.replace("-1 +1,2", "-1 +8,2"),
    p.diff.trimEnd(),
  ])
    expect(
      c.patchSchema.safeParse({ ...p, diff, id: c.digest(diff) }).success,
    ).toBeFalse();
});

test("an empty baseline or a previously killed mutant earns no verified finding", () => {
  const finding = evidence();
  const runs = finding.proof.runs.map((r) => ({ ...r, passed: r.passed - 3 }));
  expect(
    c.proofSchema.safeParse({ ...finding.proof, runs }).success,
  ).toBeFalse();
  for (const status of [
    "Killed",
    "Timeout",
    "NoCoverage",
    "Ignored",
    "Invalid",
  ])
    expect(
      c.findingSchema.safeParse({
        ...finding,
        mutation: { ...finding.mutation, status },
      }).success,
    ).toBeFalse();
});
