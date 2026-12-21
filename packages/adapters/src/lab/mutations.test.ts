import { expect, test } from "bun:test";
import { digest, makeMutation } from "../../../contracts/src";
import { applyMutation, parseMutations } from "./mutations";

const name = "isWithinInterval";
const path = `src/${name}/index.ts`;
const source = "😀 a &&\r\n b;\n";
const start = { line: 1, column: 4 },
  end = { line: 2, column: 3 };
const mutant = {
  id: "17",
  mutatorName: "ConditionalExpression",
  status: "Survived",
  location: { start, end },
  replacement: "true",
  coveredBy: ["3"],
};
const file = { language: "typescript", source, mutants: [mutant] };
function report(mutants: unknown = [mutant]) {
  return JSON.stringify({
    files: { [path]: { ...file, mutants } },
    schemaVersion: "1",
  });
}
function parse(raw = report()) {
  return parseMutations(raw, name, source);
}

test("replays a half-open UTF-16 range across CRLF and binds both digests", () => {
  const raw = report();
  const result = parse(raw);
  const expected = makeMutation({
    module: name,
    sourceDigest: digest(source),
    start: { line: 1, column: 3 },
    end: { line: 2, column: 2 },
    operator: mutant.mutatorName,
    replacement: "true",
    status: "Survived",
    reportId: "17",
  });
  expect(result).toEqual({ mutations: [expected], reportDigest: digest(raw) });
  expect(applyMutation(source, expected)).toBe("😀 true;\n");
  expect(parse(report([])).mutations).toEqual([]);
});

test("maps outcomes, deduplicates stable IDs and keeps different operators", () => {
  for (const status of [
    "Killed",
    "Survived",
    "NoCoverage",
    "Timeout",
    "Ignored",
    "CompileError",
    "RuntimeError",
  ] as const) {
    const first = { ...mutant, status };
    const second = { ...first, id: "18" };
    const { mutations } = parse(
      report([
        first,
        second,
        { ...second, id: "19", mutatorName: "BooleanLiteral" },
      ]),
    );
    expect(mutations.map((m) => m.reportId)).toEqual(["17", "19"]);
    expect(mutations[0].status).toBe(
      status === "CompileError" || status === "RuntimeError"
        ? "Invalid"
        : status,
    );
    expect(mutations[0].id).not.toBe(mutations[1].id);
  }
  expect(() => parse(report([mutant, mutant]))).toThrow();
  expect(() =>
    parse(report([mutant, { ...mutant, id: "18", status: "Killed" }])),
  ).toThrow();
});

test("rejects invalid reports without echoing inputs", () => {
  for (const files of [
    null,
    {},
    { other: file },
    { other: file, [path]: file },
    { [path]: { ...file, source: "private" } },
    { [path]: { ...file, language: "javascript" } },
  ])
    expect(() => parse(JSON.stringify({ files }))).toThrow(
      "Invalid mutation report",
    );
  expect(() => parse("private")).toThrow(/^Invalid mutation report$/);
  expect(() => parseMutations(report(), "../", source)).toThrow();
  for (const mutants of [null, {}, [null], Array(10001).fill(null)])
    expect(() => parse(report(mutants))).toThrow();
  for (const patch of [
    { id: 4 },
    { id: "" },
    { mutatorName: " " },
    { status: "Pending" },
    { status: "Invalid" },
    { replacement: null },
    { replacement: "a &&\r\n b" },
    { location: null },
  ])
    expect(() => parse(report([{ ...mutant, ...patch }]))).toThrow();
});

test("validates points and rejects empty, reversed or out-of-line spans", () => {
  for (const point of [
    null,
    { line: 0, column: 1 },
    { line: 1.5, column: 1 },
    { line: 1, column: 0 },
    { line: 1, column: 2.5 },
    { line: 1, column: 9 },
    { line: 4, column: 1 },
    end,
    { line: 3, column: 1 },
  ])
    expect(() =>
      parse(report([{ ...mutant, location: { start: point, end } }])),
    ).toThrow();
  const [m] = parse(
    report([
      {
        ...mutant,
        location: { start, end: { line: 1, column: 8 } },
        replacement: "",
      },
    ]),
  ).mutations;
  expect(applyMutation(source, m)).toBe("😀 \r\n b;\n");
  expect(() => applyMutation(source + " ", m)).toThrow();
  expect(() => applyMutation(source, { ...m, replacement: "x" })).toThrow();
  const { id, version, ...fields } = m;
  expect(() =>
    applyMutation(
      source,
      makeMutation({ ...fields, end: { line: 1, column: 9 } }),
    ),
  ).toThrow();
  expect(() =>
    applyMutation(source, makeMutation({ ...fields, replacement: "a &&" })),
  ).toThrow();
});
