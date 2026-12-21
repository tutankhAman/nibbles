import { renderTest, type Proposal } from "../../../adapters/src/engineer";
import { digest, makeMutation, type Patch } from "../../../contracts/src";
import { verifyTest, type Observation, type TrialTest } from "../proof";
import type { Study } from "./study";

const name = "isWithinInterval";
const path = `pkgs/core/src/${name}/test.ts`;
const scenario: Proposal = {
  title: "excludes a timestamp just after the end",
  args: [6, { start: 0, end: 5 }],
  result: "value",
  expected: false,
};
const originalTest =
  'import { expect, it } from "vitest";\nimport { isWithinInterval } from "./index.ts";\n';

export async function example() {
  const mutation = makeMutation({
    module: name,
    operator: "ConditionalExpression",
    status: "Survived",
    reportId: "1",
    start: { line: 1, column: 0 },
    end: { line: 1, column: 8 },
    replacement: "true",
    sourceDigest: digest("t <= end"),
  });
  const hidden = makeMutation({
    ...mutation,
    reportId: "2",
    status: "Killed",
    replacement: "false",
  });
  const { testSource, title } = renderTest(name, originalTest, scenario);
  const block = testSource.slice(originalTest.length);
  const additions = block.trimEnd().split("\n");
  const diff = [
    `diff --git a/${path} b/${path}`,
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -2,0 +3,${additions.length} @@`,
    ...additions.map((line) => "+" + line),
    "",
  ].join("\n");
  const patch: Patch = {
    version: 1,
    id: digest(diff),
    testId: digest(block),
    module: name,
    path,
    title,
    diff,
    beforeDigest: digest(originalTest),
    afterDigest: digest(testSource),
  };
  const baseline: Observation = {
    outcome: "passed",
    passed: 1,
    skipped: 0,
    failed: 0,
    reportDigest: digest("baseline"),
    detail: "",
  };
  const test: TrialTest = async (_, options) => {
    if (!options?.testSource) return baseline;
    if (options.mutation)
      return { ...baseline, outcome: "assertion", failed: 1 };
    return { ...baseline, passed: 2 };
  };
  const study: Study = {
    version: 1,
    shiftId: "80f2e076-ef03-4a98-b5f3-acb2fbd60629",
    module: name,
    timezone: "UTC",
    focus: "boundary",
    baseline,
    signals: {
      status: "unavailable",
      revision: null,
      coverage: null,
      issues: null,
      complexity: null,
      ncloc: null,
    },
    reportDigest: digest("scan"),
    mutations: [mutation, hidden],
    proposal: {
      model: "gpt-6.3-astra",
      usage: {
        inputTokens: 12,
        outputTokens: 24,
        estimatedUsdMicros: null,
        coveredUsdMicros: null,
      },
      proposal: structuredClone(scenario),
    },
    finding: await verifyTest(test, mutation, patch, originalTest, testSource),
    property: null,
    holdout: null,
  };
  return { study, originalTest, testSource, patch, test };
}
