import { expect, test } from "bun:test";
import { digest, fingerprint, forkBase, target } from "../../../contracts/src";
import { appendDiff, group, regenerate } from "./candidate";
import { pair, source } from "./fixtures";
import { changeSchema, type Change } from "./schema";

async function exampleChange(): Promise<Change> {
  const { studies, originalTest } = await pair();
  const entries = group(studies);
  const testSource = regenerate(entries, originalTest, source);
  const path = entries[0].patch.path;
  return {
    version: 1,
    base: target.baseSha,
    parent: target.baseSha,
    head: "a".repeat(40),
    module: studies[0].module,
    timezone: "UTC",
    path,
    diff: appendDiff(path, originalTest, testSource),
    titles: entries.map((e) => e.patch.title),
    mutationIds: entries.map((e) => e.mutation.id),
    beforeDigest: digest(originalTest),
    afterDigest: digest(testSource),
    proofs: entries.map(({ study, mutation, patch, proposal }) => ({
      mutationId: mutation.id,
      studyDigest: fingerprint(study),
      proofDigest: fingerprint(study.finding!.proof),
      patchId: patch.id,
      testId: patch.testId,
      proposal,
      baselinePassed: 1,
      cleanPassed: 3,
      reruns: 2,
      changed: {
        detail: "src/isWithinInterval/test.ts:8:42 · expected true to be false",
        reportDigest: digest("changed"),
      },
      qualityDigest: digest("quality"),
    })),
  };
}

test("publication records are JSON-safe, linked and ordered with only generated code", async () => {
  const c = await exampleChange();
  expect(changeSchema.parse(JSON.parse(JSON.stringify(c)))).toEqual(c);
  const [a, b] = c.proofs;
  const first = (fields: object) => ({ proofs: [{ ...a, ...fields }, b] });
  for (const tamper of [
    { base: c.head },
    { parent: c.head },
    { path: "src/index.ts" },
    { raw: "private" },
    { beforeDigest: c.afterDigest },
    { titles: [...c.titles].reverse() },
    { mutationIds: [...c.mutationIds].reverse() },
    { proofs: [a] },
    first({ cleanPassed: 2 }),
    first({ reruns: 1 }),
    first({ mutationId: b.mutationId }),
    first({ testId: b.testId }),
    first({ proposal: { ...a.proposal, expected: 111 } }),
    first({ changed: { ...a.changed, detail: "private" } }),
    first({
      changed: {
        ...a.changed,
        detail: "src/other/test.ts:9:5 · Added assertion failed",
      },
    }),
    { diff: c.diff.replace("false", "true") },
    { diff: c.diff.replace(" @@\n", " @@ private\n") },
    { diff: c.diff.replace("it(", "console.log(") },
  ])
    expect(changeSchema.safeParse({ ...c, ...tamper }).success).toBeFalse();
});

test("the current publication base and historical source cannot act as each other's repair parent or head", async () => {
  const old = await exampleChange();
  const base = forkBase;
  const current = { ...old, base, parent: base };
  expect(changeSchema.safeParse(current).success).toBeTrue();
  for (const record of [
    { ...old, base },
    { ...old, parent: base },
    { ...current, head: old.base },
    { ...old, head: base },
    { ...current, parent: "0".repeat(40) },
    { ...old, head: "0".repeat(40) },
  ]) {
    expect(changeSchema.safeParse(record).success).toBeFalse();
  }
});
