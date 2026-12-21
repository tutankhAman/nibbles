import { expect, test } from "bun:test";
import { digest, parseAppend } from "../../../contracts/src";
import { example } from "../bundle/example";
import { appendDiff, checkFormat, group, regenerate } from "./candidate";
import { pair, source } from "./fixtures";

test("rebuilds only the original test plus independently rendered proposals in stable mutation order", async () => {
  const { studies, originalTest } = await pair();
  const entries = group(studies);
  expect(entries.map((entry) => entry.mutation.id)).toEqual(
    studies.map((s) => s.finding!.mutation.id).sort(),
  );
  const rendered = regenerate(entries, originalTest, source);
  expect(regenerate(group([...studies].reverse()), originalTest, source)).toBe(
    rendered,
  );
  expect(rendered.startsWith(originalTest)).toBeTrue();
  for (const entry of entries)
    expect(rendered).toContain('it("' + entry.patch.title + '"');
  const path = entries[0].patch.path;
  const diff = appendDiff(path, originalTest, rendered);
  expect(parseAppend(diff, path)?.block).toBe(
    rendered.slice(originalTest.length),
  );
  expect(diff).not.toContain("import");
});

test("requires compatible verified findings and unique mutations and test names", async () => {
  const {
    studies: [a, b],
  } = await pair();
  const bad = structuredClone(b);
  bad.finding!.proof.verdict = "rejected";
  for (const studies of [
    [],
    [a, a],
    [a, { ...b, timezone: "Europe/Paris" }],
    [a, bad],
    [a, { ...b, proposal: null, finding: null }],
    [a, { ...b, module: "unknown" }],
    [a, { ...b, version: 2 }],
    Array(5).fill(a),
  ])
    expect(() => group(studies)).toThrow();
});

test("refuses changed source, mismatched digests and false hunk context", async () => {
  const { study, originalTest } = await example();
  const entries = group([study]);
  expect(() => regenerate(entries, originalTest, source + " ")).toThrow();
  expect(() => regenerate(entries, originalTest + "\n", source)).toThrow();
  entries[0].patch.afterDigest = digest("other");
  expect(() => regenerate(entries, originalTest, source)).toThrow();
  const incorrect = group([study]);
  incorrect[0].patch.diff = incorrect[0].patch.diff.replace(
    "-2,0 +3,",
    "-9,0 +10,",
  );
  expect(() => regenerate(incorrect, originalTest, source)).toThrow();
});

test("formatting may only change whitespace outside generated literals and tokens", async () => {
  const { originalTest, testSource } = await example();
  const valid = testSource.replace("expect(", "expect(\n    ");
  expect(() => checkFormat(originalTest, testSource, valid)).not.toThrow();
  for (const value of [
    testSource.replace("import", "// import"),
    testSource.replace("timestamp just", "timestamp  just"),
    testSource.replace("false", "true"),
    testSource.replace("it(", "i t("),
    testSource.trimEnd(),
    testSource + "// private\n",
    testSource + " ".repeat(32768) + "\n",
  ])
    expect(() => checkFormat(originalTest, testSource, value)).toThrow();
});

test("rejects repeated titles and validates the actual Git context lines", async () => {
  const { patch, study, originalTest, testSource } = await example();
  const repeated = await pair(patch.title);
  expect(() => group(repeated.studies)).toThrow();
  const entries = group([study]);
  const lastLine = originalTest.split("\n").at(-2)!;
  entries[0].patch.diff = entries[0].patch.diff.replace(
    "@@ -2,0 +3,4 @@",
    "@@ -2 +2,5 @@\n " + lastLine,
  );
  expect(regenerate(entries, originalTest, source)).toBe(testSource);
  entries[0].patch.diff = entries[0].patch.diff.replace(
    lastLine,
    "different text",
  );
  expect(() => regenerate(entries, originalTest, source)).toThrow();
});

test("the fork formatter can move a trailing comma from the call to the interval literal", async () => {
  const diff = await Bun.file(
    new URL("../../../../examples/interval/test.patch", import.meta.url),
  ).text();
  const before = parseAppend(
    diff,
    "pkgs/core/src/isWithinInterval/test.ts",
  )!.block;
  const after = before.replace(
    `isWithinInterval(
      1704067201001,
      { start: 1704067200000, end: 1704067201000 },
    ),`,
    `isWithinInterval(1704067201001, {
      start: 1704067200000,
      end: 1704067201000,
    }),`,
  );
  expect(before).not.toBe(after);
  expect(() => checkFormat("", before, after)).not.toThrow();
  for (const bad of [
    after.replace("1000,", "1000,,"),
    after.replace("1001,", "1001"),
    after.replace("false);", "false, ,);"),
    after.replace("() =>", "(,) =>"),
    after.replace("1001,", "1002,"),
  ])
    expect(() => checkFormat("", before, bad)).toThrow();
});

test("formatting cannot add or remove a sparse array hole or change expression syntax", () => {
  const block = "expect(f([1, 2], [])).toBe(true);\n";
  expect(() =>
    checkFormat("", block, block.replace("2]", "2,]")),
  ).not.toThrow();
  for (const bad of [
    block.replace("2]", "2,,]"),
    block.replace("[]", "[,]"),
    block.replace("1,", "1,,"),
    block.replace("2]", ",]"),
    block.replace("true", "tr ue"),
  ]) {
    expect(() => checkFormat("", block, bad)).toThrow();
    expect(() => checkFormat("", bad, block)).toThrow();
  }
});
