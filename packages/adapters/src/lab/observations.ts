import { digest, moduleName, type Proof } from "../../../contracts/src";
import { projectDir } from "./workspace";

export type Observation = Omit<Proof["runs"][number], "stage" | "mutationId">;
type Expectation = {
  module: string;
  title?: string;
  firstAddedLine?: number;
  lastAddedLine?: number;
  files: readonly string[];
};
type Assertion = {
  title: string;
  status: "passed" | "failed" | "pending" | "skipped" | "todo";
  failure?: string;
};
const root = `${projectDir}/`;

function check(valid: unknown): asserts valid {
  if (!valid) throw Error("Invalid Vitest result");
}
function record(value: unknown): Record<string, unknown> {
  check(value && typeof value === "object" && !Array.isArray(value));
  return value as Record<string, unknown>;
}
function assertion(value: unknown): Assertion {
  const { title, status, failureMessages } = record(value);
  check(typeof title === "string" && title.trim());
  check(Array.isArray(failureMessages));
  if (status === "failed") {
    check(
      failureMessages.length === 1 && typeof failureMessages[0] === "string",
    );
    return { title, status, failure: failureMessages[0] };
  }
  check(failureMessages.length === 0);
  check(
    status === "passed" ||
      status === "pending" ||
      status === "skipped" ||
      status === "todo",
  );
  return { title, status };
}
function suite(value: unknown, remaining: Set<string>) {
  const { name, status, message, assertionResults } = record(value);
  check(typeof name === "string" && remaining.delete(name));
  check(Array.isArray(assertionResults) && assertionResults.length > 0);
  const assertions = assertionResults.map(assertion);
  const failure = assertions.find((a) => a.status === "failed");
  check(status === (failure ? "failed" : "passed"));
  check(message === "" || (failure && message === failure.failure));
  return { name, assertions };
}
function collect(results: unknown, files: readonly string[], target: string) {
  const remaining = new Set<string>();
  for (const file of files) {
    check(/^src\/(?:[\w.-]+\/)+test\.ts$/.test(file));
    check(!file.split("/").some((part) => part === "." || part === ".."));
    remaining.add(root + file);
  }
  check(remaining.size === files.length && remaining.has(target));
  check(Array.isArray(results) && results.length === remaining.size);
  return results.map((result) => suite(result, remaining));
}
function reconcile(
  report: Record<string, unknown>,
  assertions: Assertion[],
  code: number,
) {
  const counts = { passed: 0, failed: 0, pending: 0, skipped: 0, todo: 0 };
  for (const a of assertions) counts[a.status]++;
  const { passed, failed, todo } = counts;
  check(passed + failed > 0);
  const pending = counts.pending + counts.skipped;
  check(report.numTotalTests === assertions.length);
  check(report.numPassedTests === passed && report.numFailedTests === failed);
  check(report.numPendingTests === pending && report.numTodoTests === todo);
  const suites = report.numFailedTestSuites;
  check(typeof suites === "number" && Number.isSafeInteger(suites));
  check(failed === 0 ? suites === 0 : suites > 0);
  check(report.success === (failed === 0) && code === (failed === 0 ? 0 : 1));
  return { passed, failed, skipped: pending + todo };
}
function timedOut({ failure }: Assertion) {
  if (!failure) return false;
  const [header] = failure.split(/\r?\n/, 1);
  return (
    /^(?:Error: )?(?:Test|Hook) timed out in \d+(?:\.\d+)?ms(?: while waiting for .+)?\.$/.test(
      header,
    ) ||
    /^(?:(?:Error|AroundHookSetupError|AroundHookTeardownError): )?The (?:setup|teardown) phase of "around(?:Each|All)" hook timed out after \d+(?:\.\d+)?ms\.$/.test(
      header,
    )
  );
}
function intendedFailure(
  message: string,
  { firstAddedLine: first, lastAddedLine: last }: Expectation,
  target: string,
) {
  if (!first || !Number.isSafeInteger(first) || first < 1) return false;
  const [header, ...stack] = message.split(/\r?\n/);
  if (
    !/^AssertionError: expected \S/.test(header) ||
    /time(?:d\s*)?out/i.test(header)
  )
    return false;
  const frame = stack.find((line) => /^\s*at\s/.test(line));
  const match = frame?.trim().match(/^at (\S+):([1-9]\d*):([1-9]\d*)$/);
  if (!match || match[1] !== target) return false;
  const line = Number(match[2]);
  const column = Number(match[3]);
  if (
    !Number.isSafeInteger(line) ||
    line < first ||
    !Number.isSafeInteger(column)
  )
    return false;
  if (last !== undefined && (!Number.isSafeInteger(last) || line > last))
    return false;
  return (
    target.slice(root.length) +
    ":" +
    line +
    ":" +
    column +
    " · " +
    comparison(header)
  );
}
function comparison(header: string) {
  const value = /^(?:true|false|[+-]?\d{1,16}(?:\.\d{1,12})?)$/;
  const parts = header.split(" // ")[0].split(" ");
  let reason = details.assertion;
  if (
    parts.length === 6 &&
    parts[3] === "to" &&
    parts[4] === "be" &&
    value.test(parts[2]) &&
    value.test(parts[5])
  )
    reason = "expected " + parts[2] + " to be " + parts[5];
  return reason;
}

function classify(
  expected: Expectation,
  target: string,
  suites: ReturnType<typeof collect>,
  failed: number,
) {
  if (expected.title === undefined) return failed === 0 ? "passed" : "failed";
  const matches = suites.flatMap(({ name, assertions }) =>
    assertions
      .filter((a) => a.title === expected.title)
      .map((a) => ({ name, ...a })),
  );
  if (matches.length !== 1 || matches[0].name !== target) return "failed";
  const match = matches[0];
  if (failed === 0 && match.status === "passed") return "passed";
  if (failed === 1 && match.failure) {
    const detail = intendedFailure(match.failure, expected, target);
    if (detail) return { outcome: "assertion" as const, detail };
  }
  return "failed";
}
const details = {
  passed: "Tests passed",
  assertion: "Added assertion failed",
  failed: "Expected test result not observed",
  invalid: "Invalid test report",
};
export function observe(
  raw: string,
  code: number,
  expectation: Expectation,
): Observation {
  const reportDigest = digest(raw);
  try {
    const report = record(JSON.parse(raw));
    const target = `${root}src/${moduleName.parse(expectation.module)}/test.ts`;
    const suites = collect(report.testResults, expectation.files, target);
    const assertions = suites.flatMap((s) => s.assertions);
    const counts = reconcile(report, assertions, code);
    if (assertions.some(timedOut))
      return {
        ...counts,
        reportDigest,
        outcome: "timeout",
        detail: "Tests timed out",
      };
    const result = classify(expectation, target, suites, counts.failed);
    const verdict: Pick<Observation, "outcome" | "detail"> =
      typeof result === "string"
        ? { outcome: result, detail: details[result] }
        : result;
    return { ...counts, reportDigest, ...verdict };
  } catch {
    return {
      outcome: "invalid",
      passed: 0,
      failed: 0,
      skipped: 0,
      reportDigest,
      detail: details.invalid,
    };
  }
}
