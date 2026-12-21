import { digest, target, type Base } from "../../../../packages/contracts/src";
import { example } from "../../../../packages/workflows/src/bundle/example";
import {
  appendDiff,
  group,
} from "../../../../packages/workflows/src/change/candidate";
import { replay } from "../../../../packages/workflows/src/change/replay";
import { changeSchema } from "../../../../packages/workflows/src/change";

export async function sample(shiftId?: string, base: Base = target.baseSha) {
  const { study, originalTest, testSource, patch, test } = await example();
  if (shiftId) study.shiftId = shiftId;
  const entries = group([study]);
  const change = changeSchema.parse({
    version: 1,
    base,
    parent: base,
    head: "d".repeat(40),
    module: study.module,
    timezone: study.timezone,
    path: patch.path,
    diff: appendDiff(patch.path, originalTest, testSource),
    titles: [patch.title],
    mutationIds: entries.map((e) => e.mutation.id),
    beforeDigest: digest(originalTest),
    afterDigest: digest(testSource),
    proofs: await replay(entries, originalTest, testSource, test),
  });
  return { study, change, test };
}
