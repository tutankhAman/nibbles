import { digest, fingerprint, proofSchema } from "../../../contracts/src";
import { verifyTest, type Observation, type TrialTest } from "../proof";
import { appendDiff, check, type Entry } from "./candidate";
import { safeDetail, type Summary } from "./schema";

function summary(
  item: Entry,
  baseline: Observation,
  changed: Observation,
  quality: Observation,
): Summary {
  const { study, mutation, patch, proposal } = item;
  check(
    study.baseline.passed === baseline.passed &&
      study.baseline.skipped === baseline.skipped,
  );
  const detail = changed.detail || "Added assertion failed";
  check(safeDetail(study.module, detail));
  return {
    mutationId: mutation.id,
    studyDigest: fingerprint(study),
    proofDigest: fingerprint(item.proof),
    patchId: patch.id,
    testId: patch.testId,
    proposal,
    baselinePassed: baseline.passed,
    cleanPassed: quality.passed,
    reruns: 2,
    changed: { detail, reportDigest: changed.reportDigest },
    qualityDigest: quality.reportDigest,
  };
}

async function singleton(
  item: Entry,
  original: string,
  source: string,
  test: TrialTest,
) {
  const diff = appendDiff(item.patch.path, original, source);
  const patch = {
    ...item.patch,
    diff,
    id: digest(diff),
    afterDigest: digest(source),
    testId: digest(source.slice(original.length)),
  };
  const { proof } = await verifyTest(
    test,
    item.mutation,
    patch,
    original,
    source,
  );
  check(proof.verdict === "verified");
  return summary(item, proof.runs[0], proof.runs[4], proof.runs[5]);
}

const observation = proofSchema.shape.runs.element.omit({
  stage: true,
  mutationId: true,
});
export async function replay(
  items: Entry[],
  original: string,
  testSource: string,
  test: TrialTest,
): Promise<Summary[]> {
  if (items.length === 1)
    return [await singleton(items[0], original, testSource, test)];
  const { module } = items[0].study;
  const run = async (options?: Parameters<TrialTest>[1]) =>
    observation.parse(await test(module, options));
  const baseline = await run();
  const expected = baseline.passed + items.length;
  function passing(result: Observation, count: number) {
    check(
      result.outcome === "passed" &&
        result.failed === 0 &&
        result.passed === count &&
        result.skipped === baseline.skipped,
    );
  }
  passing(baseline, items[0].study.baseline.passed);
  for (const { mutation } of items)
    passing(await run({ mutation }), baseline.passed);
  const added = { testSource, title: items[0].patch.title };
  passing(await run(added), expected);
  passing(await run(added), expected);
  const failures: Observation[] = [];
  for (const { mutation, patch } of items) {
    const result = await run({ testSource, mutation, title: patch.title });
    check(
      result.outcome === "assertion" &&
        result.failed === 1 &&
        result.passed === expected - 1 &&
        result.skipped === baseline.skipped,
    );
    failures.push(result);
  }
  const quality = await run({ ...added, quality: true });
  passing(quality, expected);
  return items.map((item, i) => summary(item, baseline, failures[i], quality));
}
