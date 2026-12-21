import { digest, makeMutation, type Patch } from "../../../contracts/src";
import { renderTest } from "../../../adapters/src/engineer";
import { example } from "../bundle/example";
import type { Study } from "../bundle";
import { verifyTest } from "../proof";

export const source = "t <= end";
export async function pair(name = "includes the end") {
  const { study, originalTest, test, patch } = await example();
  const proposal = {
    ...study.proposal!.proposal,
    title: name,
    args: [5, { start: 0, end: 5 }],
    expected: true,
  };
  const mutation = makeMutation({
    ...study.finding!.mutation,
    reportId: "3",
    replacement: "t < end",
  });
  const { title, testSource } = renderTest(
    study.module,
    originalTest,
    proposal,
  );
  const block = testSource.slice(originalTest.length);
  const diff =
    patch.diff.split("\n").slice(0, 4).join("\n") +
    "\n" +
    block
      .split("\n")
      .slice(0, -1)
      .map((line) => "+" + line + "\n")
      .join("");
  const second: Patch = {
    ...patch,
    title,
    diff,
    id: digest(diff),
    testId: digest(block),
    afterDigest: digest(testSource),
  };
  const other: Study = {
    ...study,
    mutations: [mutation],
    proposal: { ...study.proposal!, proposal },
    finding: await verifyTest(test, mutation, second, originalTest, testSource),
  };
  return { studies: [study, other], originalTest };
}
