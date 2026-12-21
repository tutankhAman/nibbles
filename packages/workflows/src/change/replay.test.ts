import { expect, test } from "bun:test";
import { digest, fingerprint } from "../../../contracts/src";
import { example } from "../bundle/example";
import type { TrialTest, Observation } from "../proof";
import { group, regenerate } from "./candidate";
import { pair, source } from "./fixtures";
import { replay } from "./replay";

test("the singleton replays all six proof stages on the formatted bytes", async () => {
  const { study, originalTest, testSource, test: run } = await example();
  const formatted = testSource.replace("expect(", "expect(\n    ");
  const inputs: Parameters<TrialTest>[1][] = [];
  const [proof] = await replay(
    group([study]),
    originalTest,
    formatted,
    async (module, args) => {
      inputs.push(args);
      return run(module, args);
    },
  );
  expect(inputs).toHaveLength(6);
  expect(inputs.slice(2).every((o) => o?.testSource === formatted)).toBeTrue();
  expect(inputs.at(-1)?.quality).toBeTrue();
  expect(proof).toMatchObject({
    baselinePassed: 1,
    cleanPassed: 2,
    reruns: 2,
    studyDigest: fingerprint(study),
    proofDigest: fingerprint(study.finding!.proof),
    changed: { detail: "Added assertion failed" },
  });
  await expect(
    replay(group([study]), originalTest, formatted, async () => study.baseline),
  ).rejects.toThrow();
});

async function combined(fault?: string) {
  const { studies, originalTest } = await pair();
  const entries = group(studies);
  const candidate = regenerate(entries, originalTest, source);
  const base = entries[0].study.baseline;
  const caught: string[] = [];
  let clean = 0;
  const test: TrialTest = async (_, args) => {
    if (!args) return fault === "baseline" ? { ...base, passed: 2 } : base;
    if (!args.testSource)
      return fault === "survivor" ? { ...base, outcome: "timeout" } : base;
    expect(args.testSource).toBe(candidate);
    if (args.mutation) {
      const item = entries.find((e) => e.mutation.id === args.mutation?.id);
      expect(args.title).toBe(item?.patch.title);
      caught.push(args.mutation.id);
      const changed: Observation = {
        ...base,
        outcome: "assertion",
        passed: 2,
        failed: 1,
        reportDigest: digest(args.mutation.id),
      };
      if (fault === "other") return { ...changed, outcome: "failed" };
      if (fault === "multiple") return { ...changed, failed: 2, passed: 1 };
      if (fault === "detail") return { ...changed, detail: "private" };
      return changed;
    }
    if (args.quality && fault === "quality")
      return { ...base, outcome: "failed" };
    if (++clean === 2 && fault === "repeat") return { ...base, skipped: 1 };
    return {
      ...base,
      passed: 3,
      reportDigest: digest(args.quality ? "quality" : "clean"),
    };
  };
  const proofs = await replay(entries, originalTest, candidate, test);
  expect(caught).toEqual(entries.map((e) => e.mutation.id));
  expect(proofs).toHaveLength(2);
  for (const p of proofs)
    expect(p).toMatchObject({
      cleanPassed: 3,
      baselinePassed: 1,
      reruns: 2,
      qualityDigest: digest("quality"),
      changed: { reportDigest: digest(p.mutationId) },
    });
}
test("one combined candidate catches each mutation only at its intended title", async () =>
  combined());
test.each([
  "baseline",
  "survivor",
  "other",
  "multiple",
  "detail",
  "quality",
  "repeat",
])("block an inconclusive combined %s result", async (fault) =>
  expect(combined(fault)).rejects.toThrow(),
);
