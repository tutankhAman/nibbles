import { expect, test } from "bun:test";
import { z } from "zod";
import { renderTest, proposalSchema, type Proposal } from "./render";

const original = `import { tz } from "@date-fns/tz";
import { describe, expect, it } from "vitest";
import type { ContextOptions, DateArg, Interval } from "../types.ts";
import { isWithinInterval } from "./index.ts";

describe("isWithinInterval", () => {
  it("accepts the start", () => {
    expect(isWithinInterval(0, { start: 0, end: 100 })).toBe(true);
  });
});
`;
const interval = {
  title: "returns false one millisecond after the end",
  args: [101, { start: 0, end: 100 }],
  result: "value",
  expected: false,
} satisfies Proposal;

test("appends exactly one top-level interval test without rewriting the suite", () => {
  expect(renderTest("isWithinInterval", original, interval)).toEqual({
    title: interval.title,
    testSource:
      original +
      `
it("returns false one millisecond after the end", () => {
  expect(isWithinInterval(101, { start: 0, end: 100 })).toBe(false);
});
`,
  });
});

function append(name: string, proposal: Proposal) {
  const source = `// Dates\nimport { it,\n expect, } from 'vitest';\nimport { ${name} } from './index.ts';  `;
  const { testSource } = renderTest(name, source, proposal);
  expect(testSource.startsWith(source + "\n\nit(")).toBe(true);
  return testSource.slice(source.length);
}

test("compares unary dates and scalar results using literal inputs", () => {
  expect(
    append("startOfDay", {
      ...interval,
      args: [-1],
      result: "date",
      expected: -86400000,
    }),
  ).toContain("  expect(startOfDay(-1).getTime()).toBe(-86400000);");
  expect(
    append("getWeek", {
      ...interval,
      args: [0, { weekStartsOn: 1 }],
      expected: 1,
    }),
  ).toContain("  expect(getWeek(0, { weekStartsOn: 1 })).toBe(1);");
  expect(
    append("closestIndexTo", {
      ...interval,
      args: [0, [-1, 0, 2]],
      expected: 1,
    }),
  ).toContain("  expect(closestIndexTo(0, [-1, 0, 2])).toBe(1);");
});

test("compares date arrays by timestamp and wraps long expressions", () => {
  const proposal: Proposal = {
    ...interval,
    args: [{ end: 2, start: 0 }, { step: 2 }],
    result: "dates",
    expected: [0, 2],
  };
  expect(append("eachDayOfInterval", proposal)).toContain(`  expect(
    eachDayOfInterval({ start: 0, end: 2 }, { step: 2 }).map((date) =>
      date.getTime(),
    ),
  ).toEqual([0, 2]);`);
  const values = [
    8640000000000000, 0, -8640000000000000, 1234567890123, 1234567890124,
    1234567890125,
  ];
  const long = append("eachDayOfInterval", {
    ...proposal,
    args: [values, { step: 1 }],
    expected: values,
  });
  expect(long.split("\n").every((line) => line.length <= 80)).toBe(true);
  expect(() => new Bun.Transpiler({ loader: "ts" }).scan(long)).not.toThrow();
});

test("accepts only safe local identifiers", () => {
  for (const name of [
    "constructor",
    "toString",
    "hasOwnProperty",
    "__proto__",
    "foo()",
    "IsValid",
    "a".repeat(81),
    "default",
    "await",
    "yield",
    "it",
    "expect",
    null,
  ]) {
    const source = original.replaceAll("isWithinInterval", String(name));
    expect(() => renderTest(name as string, source, interval)).toThrow(
      /^Invalid module$/,
    );
  }
});

test("requires direct value imports, not aliases, lookalikes or commented text", () => {
  for (const source of [
    null,
    "",
    original.replace("./index.ts", "other"),
    original.replace("vitest", "other"),
    original.replace("expect, it", "expect, test as it"),
    original.replace("expect, it", "type expect, it"),
    original.replace("import { is", "import type { is"),
    original.replace(
      "isWithinInterval } from",
      "isWithinInterval as other } from",
    ),
    original.replace("expect, it", "foo /*, expect, it, */"),
    `/*${original}*/`,
    `const sample = \`${original}\`;`,
    original + "/*",
  ])
    expect(() =>
      renderTest("isWithinInterval", source as string, interval),
    ).toThrow(/^Invalid test source$/);
});

test("a longer title containing the proposed title is not a duplicate", () => {
  const proposal = { ...interval, title: "accepts the start" };
  const source = original.replace(
    "accepts the start",
    "accepts the start of the day",
  );
  expect(renderTest("isWithinInterval", source, proposal).title).toBe(
    proposal.title,
  );
});

test("sanitizes malformed objects and rejects inherited proposal fields", () => {
  const malformed = {
    ...interval,
    get title(): string {
      throw new Error("private");
    },
  };
  const inherited = [
    Object.create(interval),
    { ...interval, args: [101, Object.create({ start: 0, end: 100 })] },
  ];
  for (const input of inherited) {
    expect(proposalSchema.safeParse(input).success).toBe(false);
  }
  for (const input of [malformed, ...inherited]) {
    expect(() => renderTest("isWithinInterval", original, input)).toThrow(
      /^Invalid proposal$/,
    );
  }
});

test("rejects existing titles including a second application", () => {
  const added = renderTest("isWithinInterval", original, interval);
  for (const source of [
    added.testSource,
    original + `it(\n '${interval.title}', () => {});`,
  ]) {
    expect(() => renderTest("isWithinInterval", source, interval)).toThrow(
      /^Duplicate test title$/,
    );
  }
});

test("requires closed objects and all fields in the model schema", () => {
  const schema = z.toJSONSchema(proposalSchema);
  expect(schema.type).toBe("object");
  JSON.stringify(schema, (_, node) => {
    if (node?.type === "object") {
      expect(node.additionalProperties).toBe(false);
      expect(node.required).toEqual(Object.keys(node.properties));
    }
    return node;
  });
});

test("rejects nonliteral, excessive or mismatched data without echoing it", () => {
  const many = Array(101).fill(1);
  for (const patch of [
    { code: "private" },
    { args: [] },
    { args: many },
    { args: [many] },
    { args: ["private()"] },
    { args: [{ start: 0, end: 1, extra: true }] },
    { args: [{ step: 1, weekStartsOn: 2 }] },
    { args: [{ weekStartsOn: 7 }] },
    { args: [Infinity] },
    { args: [-8640000000000001] },
    { expected: NaN },
    { expected: "private" },
    { expected: [1] },
    { result: "date" },
    { result: "dates" },
    { result: "dates", expected: many },
    { result: "private" },
  ]) {
    const input = { ...interval, ...patch } as Proposal;
    expect(() => renderTest("isWithinInterval", original, input)).toThrow(
      /^Invalid proposal$/,
    );
    expect(proposalSchema.safeParse(input).success).toBe(false);
  }
  expect(() => renderTest("isWithinInterval", original, null as never)).toThrow(
    /^Invalid proposal$/,
  );
});

test("rejects a digit after ten or more consecutive alphanumeric characters", () => {
  const accepted = (title: string) =>
    proposalSchema.safeParse({ ...interval, title }).success;
  for (let length = 9; length <= 17; length++) {
    const word = "v".repeat(length);
    expect(accepted(word)).toBe(true);
    expect(accepted(word + "7")).toBe(length < 10);
  }
});

test("stops at the title length limit before checking its contents", () => {
  const title = "Valid ".repeat(10) + "case";
  expect(proposalSchema.safeParse({ ...interval, title }).success).toBe(true);
  for (const size of [65, 1_000_000]) {
    const result = proposalSchema.safeParse({
      ...interval,
      title: "secret ".padEnd(size, "!"),
    });
    expect(result.error?.issues.map(({ code }) => code)).toEqual(["too_big"]);
  }
});

test("rejects unsafe or non-descriptive titles", () => {
  for (const title of [
    "",
    "   ",
    "123",
    "x".repeat(100),
    "returns\ntrue",
    "runs alert()",
    "<script>",
    "returns javascript",
    "returns sk-live-AbCd1234567",
    "uses AKIAIOSFODNN7EXAMPLE",
    "returns secret token",
    "kills mutant 42",
    "mutation-12",
    "Nibbles test",
    "Tirion checks dates",
    "Stryker case",
    "returns ghp-abcdefgh",
    "returns a1b2c3d4e5f6g7",
    "runs eval",
    "checks M-42",
    "runs alert",
    "returns deadbeef-dead-beef-cafe-123456789abc",
    "returns date 1234567890123456",
    "returns sk-abc",
    "uses a password",
    "checks ghp123456789",
    "returns a bearer value",
  ]) {
    expect(proposalSchema.safeParse({ ...interval, title }).success).toBe(
      false,
    );
  }
});
