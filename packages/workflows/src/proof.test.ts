import { expect, mock, test } from "bun:test";
import { observe } from "../../adapters/src/lab/observations";
import {
  digest,
  findingSchema,
  makeMutation,
  type Mutation,
} from "../../contracts/src";
import {
  holdout,
  summarize,
  verifyTest,
  type Observation,
  type TrialTest,
} from "./proof";

const moduleName = "isAfter";
const original = 'import { isAfter } from "./index";\n// existing\n';
const title = "equal dates are not after";
function proposal(name = title) {
  const block = `\nit("${name}", () => expect(isAfter(0, 0)).toBe(false));\n`;
  const source = original + block;
  const path = `pkgs/core/src/${moduleName}/test.ts`;
  const diff = `diff --git a/${path} b/${path}\nindex abc1234..def4321 100644\n--- a/${path}\n+++ b/${path}\n@@ -2 +2,3 @@ describe\n // existing\n+${block.replace("\n", "\n+")}`;
  const patch = {
    version: 1 as const,
    module: moduleName,
    path,
    title: name,
    diff,
    id: digest(diff),
    testId: digest(block),
    beforeDigest: digest(original),
    afterDigest: digest(source),
  };
  return { patch, source };
}
const { patch, source } = proposal();
function mutation(replacement = ">=", status: Mutation["status"] = "Survived") {
  return makeMutation({
    module: moduleName,
    sourceDigest: digest("a > b"),
    operator: "EqualityOperator",
    start: { line: 1, column: 2 },
    end: { line: 1, column: 3 },
    replacement,
    status,
    reportId: "1",
  });
}
const survivor = mutation();
const pass: Observation = {
  outcome: "passed",
  passed: 3,
  failed: 0,
  skipped: 1,
  reportDigest: digest("report"),
  detail: "",
};
const added = { ...pass, passed: 4 };
const assertion: Observation = { ...pass, outcome: "assertion", failed: 1 };
const sequence = [pass, pass, added, added, assertion, added];
function runner(...results: Observation[]) {
  return mock<TrialTest>(async () => {
    const next = results.shift();
    if (!next) throw new Error("unexpected run");
    return next;
  });
}
const options = { testSource: source, title };
const verify = (run: TrialTest, baseline?: Observation) =>
  verifyTest(run, survivor, patch, original, source, baseline);

test("supports zero-context EOF hunks without an index line", async () => {
  const diff = patch.diff
    .replace("index abc1234..def4321 100644\n", "")
    .replace("@@ -2 +2,3 @@ describe\n // existing", "@@ -2,0 +3,2 @@");
  const finding = await verifyTest(
    runner(...sequence),
    survivor,
    { ...patch, diff, id: digest(diff) },
    original,
    source,
  );
  expect(finding.proof.verdict).toBe("verified");
});

test("malformed evidence stops without fabricating a replacement observation", async () => {
  const run = runner(pass, { ...pass, reportDigest: "invalid" });
  const { proof } = await verify(run);
  expect(proof.verdict).toBe("inconclusive");
  expect(proof.runs).toEqual([
    { ...pass, stage: "baseline", mutationId: survivor.id },
  ]);
});

test("verifies exactly six ordered observations on one edit", async () => {
  const run = runner(...sequence);
  const finding = findingSchema.parse(await verify(run));
  expect(finding.proof.verdict).toBe("verified");
  expect(
    finding.proof.runs.map(({ stage, mutationId, ...observed }) => observed),
  ).toEqual(sequence);
  expect(run.mock.calls).toEqual([
    [moduleName],
    [moduleName, { mutation: survivor }],
    [moduleName, options],
    [moduleName, options],
    [moduleName, { ...options, mutation: survivor }],
    [moduleName, { ...options, quality: true }],
  ]);
  const reuse = runner(...sequence.slice(1));
  expect(await verify(reuse, pass)).toEqual(finding);
  expect(reuse.mock.calls).toEqual(run.mock.calls.slice(1));
});

test("rejects non-survivors, tampering, deletions, misplaced context and extra files before executing", async () => {
  const run = runner(...sequence);
  for (const changes of [
    { path: "index.ts" },
    { beforeDigest: digest("") },
    { afterDigest: digest("") },
    { id: digest("") },
    { testId: digest("") },
    { title: " " },
  ]) {
    await expect(
      verifyTest(run, survivor, { ...patch, ...changes }, original, source),
    ).rejects.toThrow();
  }
  for (const diff of [
    patch.diff + patch.diff,
    patch.diff.replace("100644", "120000"),
    patch.diff.replace(" // existing", "-// existing").replace("+2,3", "+2,2"),
    patch.diff.replace(" // existing", " // different"),
    patch.diff.replace("-2 +2", "-1 +1"),
    patch.diff.replace("index", "old mode 100644\nnew mode 100755\nindex"),
  ]) {
    await expect(
      verifyTest(
        run,
        survivor,
        { ...patch, diff, id: digest(diff) },
        original,
        source,
      ),
    ).rejects.toThrow();
  }
  for (const text of [
    source.trimEnd(),
    source + "extra\n",
    source.replace("existing", "edited"),
  ]) {
    await expect(
      verifyTest(
        run,
        survivor,
        { ...patch, afterDigest: digest(text) },
        original,
        text,
      ),
    ).rejects.toThrow();
  }
  await expect(
    verifyTest(run, { ...survivor, status: "Killed" }, patch, original, source),
  ).rejects.toThrow();
  expect(run).not.toHaveBeenCalled();
});

for (const [index, change, verdict] of [
  [0, { passed: 0 }, "inconclusive"],
  [0, { outcome: "failed", failed: 1 }, "inconclusive"],
  [1, { ...assertion, passed: 2 }, "rejected"],
  [1, { skipped: 2 }, "inconclusive"],
  [2, { passed: 3 }, "inconclusive"],
  [3, { outcome: "failed", failed: 1 }, "inconclusive"],
  [4, added, "rejected"],
  [4, { outcome: "failed" }, "rejected"],
  [4, { failed: 2 }, "rejected"],
  [4, { outcome: "invalid" }, "inconclusive"],
  [5, { skipped: 0 }, "inconclusive"],
  ...sequence.map(
    (_, i) => [i, { outcome: "timeout" }, "inconclusive"] as const,
  ),
] as const) {
  test(`stops at ${index}: ${JSON.stringify(change)}`, async () => {
    const last = { ...sequence[index], ...change, detail: "private detail" };
    const run = runner(...sequence.slice(0, index), last);
    const { proof } = findingSchema.parse(await verify(run));
    expect(proof.verdict).toBe(verdict);
    expect(proof.reason).not.toContain("private");
    expect(proof.runs).toHaveLength(index + 1);
    expect(proof.runs.at(-1)).toMatchObject({
      ...last,
      mutationId: survivor.id,
    });
  });
}

test("does not replace a failed baseline or swallow runner errors", async () => {
  const run = runner();
  expect(
    (await verify(run, { ...pass, outcome: "invalid" })).proof.verdict,
  ).toBe("inconclusive");
  expect(run).not.toHaveBeenCalled();
  await expect(verify(runner(...sequence.slice(0, 5)))).rejects.toThrow(
    "unexpected run",
  );
});

test("totals reconcile reruns, distinct tests and distinct mutations independently", async () => {
  const other = mutation("<");
  const first = await verify(runner(...sequence));
  const second = await verifyTest(
    runner(...sequence),
    other,
    patch,
    original,
    source,
  );
  const alternate = proposal("another equality case");
  const third = await verifyTest(
    runner(...sequence),
    other,
    alternate.patch,
    original,
    alternate.source,
  );
  const open = mutation("==");
  const missed = await verifyTest(
    runner(...sequence.slice(0, 4), added),
    open,
    patch,
    original,
    source,
  );
  const excluded = [
    mutation("1", "Timeout"),
    mutation("2", "Invalid"),
    mutation("3", "Ignored"),
  ];
  expect(summarize(excluded, [])).toMatchObject({ before: null, after: null });
  const population = [
    ...excluded,
    survivor,
    { ...survivor, reportId: "4" },
    other,
    open,
    mutation("4", "Killed"),
    mutation("5", "NoCoverage"),
  ];
  expect(summarize(population, [first, first, second, missed])).toEqual({
    total: 8,
    killed: 1,
    survived: 3,
    uncovered: 1,
    timeout: 1,
    invalid: 1,
    ignored: 1,
    detected: 2,
    testsAdded: 1,
    remaining: 1,
    before: 20,
    after: 60,
  });
  expect(summarize(population, [first, second, third])).toMatchObject({
    detected: 2,
    testsAdded: 2,
  });
});

test("rejects unknown, conflicting and forged evidence even on retries", async () => {
  const finding = await verify(runner(...sequence));
  const killed = mutation(">=", "Killed");
  expect(() => summarize([survivor, killed], [])).toThrow();
  expect(() => summarize([], [finding])).toThrow();
  expect(() => summarize([killed], [finding])).toThrow();
  expect(() =>
    summarize([survivor], [{ ...finding, mutation: killed }]),
  ).toThrow();
  expect(() =>
    summarize([survivor], [finding, { ...finding, id: digest("") }]),
  ).toThrow();
});

test("a reported Vitest timeout cannot reject a survivor or count as a detected holdout", async () => {
  const file = `src/${moduleName}/test.ts`;
  const report = JSON.stringify({
    numTotalTests: 1,
    numPassedTests: 0,
    numFailedTests: 1,
    numPendingTests: 0,
    numTodoTests: 0,
    numFailedTestSuites: 1,
    success: false,
    testResults: [
      {
        name: `/workspace/test/${file}`,
        status: "failed",
        message: "",
        assertionResults: [
          {
            title: "existing test",
            status: "failed",
            failureMessages: ["Error: Test timed out in 5000ms."],
          },
        ],
      },
    ],
  });
  const timeout = observe(report, 1, { module: moduleName, files: [file] });
  const baseline = { ...pass, passed: 1, skipped: 0 };
  const { proof } = await verify(runner(baseline, timeout));
  const hidden = await holdout(runner(timeout), survivor, patch, source);
  expect([proof.verdict, proof.reason, hidden]).toEqual([
    "inconclusive",
    "survivor: timeout",
    "inconclusive",
  ]);
});

test("holdout checks original survival first and requires one intended assertion", async () => {
  const hidden = mutation("<");
  const timeout = { ...pass, outcome: "timeout" as const };
  for (const [expected, ...results] of [
    ["already-detected", assertion],
    ["inconclusive", timeout],
    ["inconclusive", pass, timeout],
    ["inconclusive", pass, { ...assertion, outcome: "failed" }],
    ["inconclusive", pass, { ...assertion, failed: 2 }],
    ["missed", pass, added],
    ["generalized", pass, assertion],
  ] as const) {
    const run = runner(...results);
    expect(await holdout(run, hidden, patch, source)).toBe(expected);
    const calls: Parameters<TrialTest>[] = [
      [moduleName, { mutation: hidden }],
      [moduleName, { ...options, mutation: hidden }],
    ];
    expect(run.mock.calls).toEqual(calls.slice(0, results.length));
  }
});
