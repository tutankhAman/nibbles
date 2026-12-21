import { expect, test } from "bun:test";
import { digest } from "../../../contracts/src";
import { observe } from "./observations";

const files = ["src/add/test.ts", "src/isWithinInterval/test.ts"];
const baseline = { module: "isWithinInterval", files };
const title = "rejects the next millisecond";
const proof = { ...baseline, title, firstAddedLine: 126, lastAddedLine: 127 };
const passed = { title, status: "passed", failureMessages: [] };
const other = {
  name: `/workspace/test/${files[0]}`,
  status: "passed",
  message: "",
  assertionResults: ["passed", "pending", "skipped", "todo"].map((status) => ({
    ...passed,
    title: status,
    status,
  })),
};
const target = {
  name: `/workspace/test/${files[1]}`,
  status: "passed",
  message: "",
  assertionResults: [passed],
};
const green = {
  numTotalTests: 5,
  numPassedTests: 2,
  numFailedTests: 0,
  numPendingTests: 2,
  numTodoTests: 1,
  numFailedTestSuites: 0,
  success: true,
  testResults: [target, other],
  snapshot: {},
};
const frame = `    at ${target.name}:126:57`;
const message = `AssertionError: expected true to be false // Object.is equality\n${frame}\n    at runWithTimeout (file:///tools/node_modules/vitest/dist/chunks/run.js:3257:10)`;
const failed = { title, status: "failed", failureMessages: [message] };
const broken = { ...target, status: "failed", assertionResults: [failed] };
const red = {
  ...green,
  numPassedTests: 1,
  numFailedTests: 1,
  numFailedTestSuites: 3,
  success: false,
  testResults: [other, broken],
};
function reject(
  report: unknown,
  code = 1,
  expected: Parameters<typeof observe>[2] = proof,
) {
  const result = observe(JSON.stringify(report), code, expected);
  expect(["failed", "invalid"]).toContain(result.outcome);
  expect(result.detail).not.toContain("private");
}

test("reconciles unordered suites and existing skips for baseline and clean runs", () => {
  const raw = JSON.stringify(green);
  for (const expected of [baseline, proof])
    expect(observe(raw, 0, expected)).toMatchObject({
      outcome: "passed",
      passed: 2,
      skipped: 3,
      failed: 0,
      reportDigest: digest(raw),
    });
});
test("rejects suites and assertion frames from the old shared scratch path", () => {
  const legacy = (report: unknown) =>
    JSON.stringify(report).replaceAll("/workspace/test/", "/tmp/test/");
  expect(observe(legacy(green), 0, baseline).outcome).toBe("invalid");
  expect(observe(legacy(red), 1, proof).outcome).toBe("invalid");
  const frameOnly = JSON.stringify(red).replace(
    "at /workspace/test/",
    "at /tmp/test/",
  );
  expect(observe(frameOnly, 1, proof).outcome).toBe("failed");
});

test("counts only the intended failing assertion, not its ancestor suites", () => {
  const raw = JSON.stringify(red);
  expect(observe(raw, 1, proof)).toMatchObject({
    outcome: "assertion",
    passed: 1,
    skipped: 3,
    failed: 1,
    reportDigest: digest(raw),
  });
  expect(observe(raw, 1, { ...proof, firstAddedLine: 125 }).outcome).toBe(
    "assertion",
  );
  reject(red, 1, baseline);
  for (const firstAddedLine of [undefined, 0, 127, 1.5])
    reject(red, 1, { ...proof, firstAddedLine });
});
function withFailure(failure: string) {
  const assertion = { ...failed, failureMessages: [failure] };
  return {
    ...red,
    testResults: [other, { ...broken, assertionResults: [assertion] }],
  };
}

test.each([
  "Error: Test timed out in 5000ms.",
  "Hook timed out in 10000ms.",
  "Error: Hook timed out in 12.5ms while waiting for private.",
  'Error: The setup phase of "aroundEach" hook timed out after 50ms.',
  'AroundHookTeardownError: The teardown phase of "aroundAll" hook timed out after 100ms.',
])("keeps a Vitest timeout inconclusive for any title (%s)", (header) => {
  const raw = JSON.stringify(withFailure(`${header}\r\nprivate\r\n${frame}`));
  for (const expected of [baseline, proof, { ...proof, title: "missing" }]) {
    expect(observe(raw, 1, expected)).toEqual({
      outcome: "timeout",
      detail: "Tests timed out",
      passed: 1,
      failed: 1,
      skipped: 3,
      reportDigest: digest(raw),
    });
  }
});

test("checks report consistency before recognizing a timeout", () => {
  const timeout = withFailure("Error: Test timed out in 5000ms.");
  for (const [report, code] of [
    [timeout, 0],
    [{ ...timeout, numFailedTests: 0 }, 1],
    [{ ...timeout, success: true }, 1],
  ] as const)
    expect(observe(JSON.stringify(report), code, proof).outcome).toBe(
      "invalid",
    );
});

test("does not interpret assertion text or stack frames as timeouts", () => {
  for (const header of [
    "AssertionError: expected timeout to be false",
    "Error: Test timed out in 5000ms. is the wrong message",
    "Error: Timeout while opening a file",
    "Error: failed\nError: Hook timed out in 10000ms.",
  ]) {
    const raw = JSON.stringify(withFailure(`${header}\n${frame}`));
    expect(observe(raw, 1, baseline).outcome).toBe("failed");
  }
  const raw = JSON.stringify(
    withFailure(`${message}\nError: Test timed out in 1ms.`),
  );
  expect(observe(raw, 1, proof).outcome).toBe("assertion");
});

test("requires the exact file set and nonempty suites", () => {
  for (const list of [
    [],
    [files[0]],
    [...files, files[0]],
    [...files, "src/x/test.ts"],
    ["../add", files[1]],
  ])
    reject(green, 0, { ...baseline, files: list });
  for (const suite of [
    null,
    other,
    { ...target, name: `/other/${files[1]}` },
    { ...target, assertionResults: [] },
    { ...target, message: "private" },
    { ...target, status: "skipped" },
  ])
    reject({ ...green, testResults: [other, suite] }, 0, baseline);
  reject({ ...green, testResults: [] }, 0);
  reject(green, 0, { ...baseline, module: "missing" });
});
test("rejects inconsistent totals, statuses, success flags and exits", () => {
  for (const field of [
    "numTotalTests",
    "numPassedTests",
    "numFailedTests",
    "numPendingTests",
    "numTodoTests",
    "numFailedTestSuites",
    "success",
    "testResults",
  ])
    reject({ ...green, [field]: 1.5 }, 0);
  reject(green, 1);
  reject(red, 0);
  reject(red, 2);
  reject({ ...red, numFailedTestSuites: 0 });
  reject({ ...red, success: true });
  reject({ ...red, testResults: [other, { ...broken, status: "passed" }] });
  reject(
    {
      ...green,
      testResults: [
        other,
        { ...target, assertionResults: [{ ...passed, status: "unknown" }] },
      ],
    },
    0,
  );
  reject(
    {
      ...green,
      testResults: [
        other,
        {
          ...target,
          assertionResults: [{ ...passed, failureMessages: ["private"] }],
        },
      ],
    },
    0,
  );
});
test("rejects absent, misplaced, duplicate, skipped and unrelated titles", () => {
  for (const report of [red, green]) {
    const code = report.success ? 0 : 1;
    reject(report, code, { ...proof, title: "passed" });
    reject(report, code, { ...proof, title: "missing" });
    const duplicate = {
      ...other,
      assertionResults: [passed, ...other.assertionResults.slice(1)],
    };
    reject(
      { ...report, testResults: [duplicate, report.success ? target : broken] },
      code,
    );
  }
  reject(
    {
      ...green,
      numPassedTests: 1,
      numPendingTests: 3,
      testResults: [
        other,
        { ...target, assertionResults: [{ ...passed, status: "skipped" }] },
      ],
    },
    0,
  );
  reject({
    ...red,
    numTotalTests: 6,
    numFailedTests: 2,
    testResults: [
      other,
      {
        ...broken,
        assertionResults: [failed, { ...failed, title: "unrelated" }],
      },
    ],
  });
});
test("rejects non-assertions and misleading or missing first frames", () => {
  for (const failureMessages of [
    null,
    [],
    [message, message],
    [1],
    ["private"],
    [message.replace("AssertionError", "TypeError")],
    [message.replace("expected true", "Test timed out")],
    [message.replace("expected true", "expected timeout")],
    [
      message.replace(
        frame,
        `    at /workspace/test/src/add/test.ts:200:1\n${frame}`,
      ),
    ],
    [message.replace(":57", ":0")],
    [message.replace(":126:", ":128:")],
    [message.replace(frame, "")],
  ])
    reject({
      ...red,
      testResults: [
        other,
        { ...broken, assertionResults: [{ ...failed, failureMessages }] },
      ],
    });
  reject({
    ...red,
    testResults: [other, { ...broken, message: "private import error" }],
  });
});
test("an entirely skipped baseline is not a passing run", () => {
  const skipped = {
    ...target,
    assertionResults: [{ ...passed, status: "pending" }],
  };
  reject(
    {
      ...green,
      numPassedTests: 0,
      numPendingTests: 1,
      numTodoTests: 0,
      numTotalTests: 1,
      testResults: [skipped],
    },
    0,
    { ...baseline, files: [files[1]] },
  );
});
test("a different first frame cannot be hidden by a later target frame", () => {
  const failureMessages = [
    message.replace(
      frame,
      `    at helper (/workspace/test/src/add/test.ts:130:1)\n${frame}`,
    ),
  ];
  reject({
    ...red,
    testResults: [
      other,
      { ...broken, assertionResults: [{ ...failed, failureMessages }] },
    ],
  });
});
test("malformed input is invalid and never leaks raw content", () => {
  for (const raw of ["private", "null", "{}", "[]"]) {
    const result = observe(raw, 0, proof);
    expect(result.outcome).toBe("invalid");
    expect(result.reportDigest).toBe(digest(raw));
    expect(result.detail).not.toContain("private");
  }
});

test("include only the new assertion line and simple comparisons in the evidence", () => {
  const ok = observe(JSON.stringify(red), 1, proof);
  expect(ok.detail).toBe(
    "src/isWithinInterval/test.ts:126:57 · expected true to be false",
  );
  const raw = JSON.stringify(red).replace(
    "expected true to be false",
    "expected private to be hidden",
  );
  expect(observe(raw, 1, proof).detail).toBe(
    "src/isWithinInterval/test.ts:126:57 · Added assertion failed",
  );
});
