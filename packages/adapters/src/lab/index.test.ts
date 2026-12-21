import { afterEach, expect, test } from "bun:test";
import {
  renameSync,
  realpathSync,
  symlinkSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { digest, makeMutation } from "../../../contracts/src";
import { Lab, applyMutation } from "./index";

const name = "isWithinInterval";
const source = "return time <= end;\n";
const original = 'it("existing", check);\r\n';
const mutation = makeMutation({
  module: name,
  sourceDigest: digest(source),
  operator: "EqualityOperator",
  reportId: "1",
  status: "Survived",
  replacement: "<",
  start: { line: 1, column: 12 },
  end: { line: 1, column: 14 },
});
const raw = JSON.stringify({
  files: {
    [`src/${name}/index.ts`]: {
      language: "typescript",
      source,
      mutants: [
        {
          id: "1",
          mutatorName: mutation.operator,
          status: "Survived",
          replacement: "<",
          location: {
            start: { line: 1, column: 13 },
            end: { line: 1, column: 15 },
          },
        },
      ],
    },
  },
});
const title = "includes the endpoint";
const testSource = original + `it("${title}", check);\n`;
function report(paths = [name], line?: number) {
  return JSON.stringify({
    success: !line,
    numTotalTests: paths.length,
    numPassedTests: paths.length - Number(!!line),
    numFailedTests: Number(!!line),
    numFailedTestSuites: Number(!!line),
    numPendingTests: 0,
    numTodoTests: 0,
    testResults: paths.map((path) => {
      const file = `/workspace/test/src/${path}/test.ts`;
      const status = line ? "failed" : "passed";
      return {
        name: file,
        message: "",
        status,
        assertionResults: [
          {
            title,
            status,
            failureMessages: line
              ? [
                  `AssertionError: expected false to be true\n    at ${file}:${line}:5`,
                ]
              : [],
          },
        ],
      };
    }),
  });
}
test("checks the complete main suite, not just the named module", async () => {
  const paths = [
    name,
    "_lib/getTimezoneOffsetInMilliseconds",
    "locale/en-US/_lib/match",
  ];
  const { lab, jobs, src } = fixture(report(paths), report());
  for (const path of paths.slice(1)) {
    mkdirSync(join(src, path), { recursive: true });
    writeFileSync(join(src, path, "test.ts"), original);
  }
  writeFileSync(join(src, "extra.test.ts"), original);
  expect(await lab.test(name)).toMatchObject({ outcome: "passed", passed: 3 });
  expect(jobs).toEqual([{ kind: "test", module: name, quality: false }]);
  expect((await lab.test(name)).outcome).toBe("invalid");
});
test("rejects linked suites elsewhere in the inventory", async () => {
  const { lab, src, jobs } = fixture(report());
  mkdirSync(join(src, "other"));
  symlinkSync(join(src, name, "test.ts"), join(src, "other/test.ts"));
  await expect(lab.test(name)).rejects.toThrow(/^Invalid lab files$/);
  expect(jobs).toHaveLength(0);
});
test("sends only replayed bytes and counts assertions only on appended lines", async () => {
  const { lab, jobs, dir } = fixture(
    { code: 1, stdout: report([name], 2) },
    { code: 1, stdout: report([name], 1) },
  );
  const options = { mutation, title, testSource, quality: true };
  expect((await lab.test(name, options)).outcome).toBe("assertion");
  expect(jobs).toEqual([
    {
      kind: "test",
      module: name,
      source: "return time < end;\n",
      testSource,
      quality: true,
    },
  ]);
  expect((await lab.test(name, options)).outcome).toBe("failed");
  writeFileSync(join(dir, "test.ts"), original.trimEnd());
  await expect(
    lab.test(name, { title, testSource: original.trimEnd() + "more" }),
  ).rejects.toThrow("Invalid");
});
test("accepts a separated block below the byte limit and rejects malformed options", async () => {
  const { lab, dir, jobs } = fixture(report());
  const base = original.trimEnd();
  writeFileSync(join(dir, "test.ts"), base);
  expect(
    (
      await lab.test(name, {
        title,
        testSource: base + "\r\n" + "x".repeat(32765),
      })
    ).outcome,
  ).toBe("passed");
  for (const invalid of [
    null,
    { quality: 1 },
    ...[0xd800, 0xdc00].map((unit) => ({
      title,
      testSource: base + "\n" + String.fromCharCode(unit),
    })),
  ]) {
    // @ts-expect-error runtime inputs can bypass TypeScript
    await expect(lab.test(name, invalid)).rejects.toThrow(/^Invalid/);
  }
  expect(jobs).toHaveLength(1);
});
test("rejects invalid test inputs before execution", async () => {
  const { lab, jobs } = fixture();
  for (const options of [
    { title },
    { testSource },
    { mutation: { ...mutation, module: "add" } },
    { mutation: { ...mutation, replacement: "bad" } },
    ...["", "  ", "a\nb", "a\rb", "a\u2028b", "a\u2029b", "a\0b"].map(
      (title) => ({ title, testSource }),
    ),
    ...[
      "changed",
      original,
      original + " \n",
      original + "x\0",
      original + "é".repeat(16384),
    ].map((testSource) => ({ title, testSource })),
  ]) {
    await expect(lab.test(name, options)).rejects.toThrow(/^Invalid/);
  }
  expect(jobs).toHaveLength(0);
});
test("distinguishes quality, timeouts, abort and execution errors", async () => {
  const { lab } = fixture(
    { code: 3, stdout: "private" },
    { code: 124, stdout: "private" },
    Error("Command timed out"),
    Error("private"),
  );
  const zero = { passed: 0, failed: 0, skipped: 0 };
  expect(await lab.test(name, { quality: true })).toEqual({
    ...zero,
    outcome: "failed",
    detail: "Quality checks failed",
    reportDigest: digest("private"),
  });
  for (const raw of ["private", ""])
    expect(await lab.test(name)).toEqual({
      ...zero,
      outcome: "timeout",
      detail: "Tests timed out",
      reportDigest: digest(raw),
    });
  await expect(lab.test(name)).rejects.toThrow(/^Sandbox execution failed$/);
  const aborted = fixture(report());
  aborted.controller.abort();
  await expect(aborted.lab.test(name)).rejects.toThrow(/^Sandbox aborted$/);
});
const success = { failed: false, numRuns: 100, counterexample: null };
const counterexample = { start: -8640000000000000, end: 8639999999999999 };
const failure = { failed: true, numRuns: 1, counterexample };
const green = JSON.stringify({ seed: 1729, ...success });
const red = JSON.stringify({ seed: 1729, ...failure }) + "\n";
test("checks original and exact mutant separately and hashes unmodified reports", async () => {
  const { lab, jobs } = fixture(green, red);
  expect(await lab.property(mutation)).toEqual({
    seed: 1729,
    original: { ...success, reportDigest: digest(green) },
    mutant: { ...failure, reportDigest: digest(red) },
  });
  expect(jobs).toEqual([
    { kind: "property", module: name },
    { kind: "property", module: name, source: "return time < end;\n" },
  ]);
});
test("rejects unsupported or stale mutations before either property job", async () => {
  const { lab, jobs } = fixture();
  for (const bad of [
    { ...mutation, module: "add" },
    { ...mutation, replacement: "bad" },
  ])
    await expect(lab.property(bad)).rejects.toThrow(/^Invalid/);
  expect(jobs).toHaveLength(0);
});
test("rejects worker failures and inconsistent property reports", async () => {
  const invalid = [
    { seed: 1 },
    { failed: "true" },
    { extra: 0 },
    { numRuns: 0 },
    { numRuns: 101 },
    { numRuns: 2.5 },
    { counterexample: null },
    { failed: false, numRuns: 100 },
    { ...success, numRuns: 99 },
    ...[
      { start: 2, end: 1 },
      { start: 1.5, end: 2 },
      { start: 0, end: 8640000000000000 },
      { start: -8640000000000001, end: 0 },
      { ...counterexample, extra: 1 },
    ].map((counterexample) => ({ counterexample })),
  ];
  for (const response of [
    { code: 1, stdout: green },
    "private log",
    ...invalid.map((fields) =>
      JSON.stringify({ seed: 1729, ...failure, ...fields }),
    ),
  ]) {
    const { lab, jobs } = fixture(response);
    await expect(lab.property(mutation)).rejects.toThrow(
      /^Invalid property report$/,
    );
    expect(jobs).toHaveLength(1);
  }
  await expect(fixture(green, "{}").lab.property(mutation)).rejects.toThrow(
    /^Invalid property report$/,
  );
});
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});
function fixture(
  ...responses: (string | Error | { code: number; stdout: string })[]
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "nibbles-lab-")));
  roots.push(root);
  for (const name of ["core", "tz", "utc"]) {
    const pkg = join(root, "pkgs", name);
    mkdirSync(join(pkg, "src"), { recursive: true });
    writeFileSync(join(pkg, "package.json"), "{}");
  }
  mkdirSync(join(root, "node_modules"));
  mkdirSync(join(root, "pkgs/core/node_modules"));
  const src = join(root, "pkgs/core/src");
  const dir = join(src, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "index.ts"), source);
  writeFileSync(join(dir, "test.ts"), original);
  const jobs: unknown[] = [];
  const controller = new AbortController();
  const lab = new Lab(
    { root, targetDir: root, toolsDir: root, gitDir: root },
    {
      signal: controller.signal,
      exec: async ({ input }) => {
        if (!input) return { code: 0, stdout: "", stderr: "" };
        jobs.push(JSON.parse(input));
        const result = responses.shift();
        if (!result || result instanceof Error) throw result;
        return {
          stderr: "private log",
          ...(typeof result === "string"
            ? { code: 0, stdout: result }
            : result),
        };
      },
    },
  );
  return { lab, jobs, src, dir, root, controller };
}
test("rejects failed scans, mismatched sources and unsafe names without exposing paths", async () => {
  const { lab, jobs } = fixture(
    { code: 1, stdout: raw },
    raw.replace("time", "date"),
  );
  await expect(lab.scan("../private")).rejects.toThrow(/^Invalid module$/);
  await expect(lab.scan("missing")).rejects.toThrow(/^Invalid lab files$/);
  await expect(lab.scan(name)).rejects.toThrow(/^Scan failed$/);
  await expect(lab.scan(name)).rejects.toThrow("Invalid mutation report");
  expect(jobs).toHaveLength(2);
});
function link(path: string, root: string) {
  const moved = join(root, "outside");
  renameSync(path, moved);
  symlinkSync(moved, path);
}
test.each([
  "pkgs",
  "pkgs/core",
  "pkgs/core/src",
  `pkgs/core/src/${name}`,
  `pkgs/core/src/${name}/index.ts`,
  `pkgs/core/src/${name}/test.ts`,
])("rejects linked %s before scanning", async (path) => {
  const { lab, root, jobs } = fixture(raw);
  link(join(root, path), root);
  await expect(lab.scan(name)).rejects.toThrow(/^Invalid lab files$/);
  expect(jobs).toHaveLength(0);
});
test("scan binds the worker report to the pinned source", async () => {
  const { lab, jobs } = fixture(raw);
  expect(await lab.scan(name)).toEqual({
    mutations: [mutation],
    reportDigest: digest(raw),
  });
  expect(jobs).toEqual([{ kind: "scan", module: name }]);
  expect(applyMutation(source, mutation)).toBe("return time < end;\n");
});
test("rejects a linked installation and impossible assertion locations", async () => {
  const { root, lab } = fixture({ code: 1, stdout: report([name], 3) }, raw);
  expect((await lab.test(name, { mutation, title, testSource })).outcome).toBe(
    "failed",
  );
  const outside = mkdtempSync(join(tmpdir(), "nibbles-snapshot-"));
  roots.push(outside);
  link(root, outside);
  await expect(lab.scan(name)).rejects.toThrow("Invalid lab files");
});
