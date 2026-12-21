import { z } from "zod";
import { moduleName } from "../../../contracts/src";

function ownObject<T extends z.ZodRawShape>(shape: T) {
  const keys = Object.keys(shape);
  return z.preprocess(
    (input) =>
      input && keys.every((key) => Object.hasOwn(input, key)) ? input : null,
    z.strictObject(shape),
  );
}

const limit = 8_640_000_000_000_000;
const number = z.number().min(-limit).max(limit);
const numbers = z.array(number).max(32);
const argument = z.union([
  number,
  numbers,
  ownObject({ start: number, end: number }),
  ownObject({ weekStartsOn: z.int().min(0).max(6) }),
  ownObject({ step: number }),
]);

const forbiddenTitles = [
  /nibbles?|tirion|stryker|omega|mutant|mutation|\b(?:mut|m)-?\d+/i,
  /script|\b(?:eval|alert|process|require|console|function|import|export)\b/i,
  /password|secret|token|bearer|api[ -]?key|private key|\b(?:sk|pk|ghp|xoxb)-/i,
  /[a-z0-9]{18}|[a-f0-9]{12}|[a-z0-9]{10}\d/i,
];
const titleSchema = z
  .string()
  .min(3)
  .max(64, { abort: true })
  .regex(/^[A-Za-z][A-Za-z0-9 ,.'-]*[A-Za-z0-9.]$/)
  .refine((title) => !forbiddenTitles.some((rule) => rule.test(title)));

export const proposalSchema = ownObject({
  title: titleSchema,
  args: z.array(argument).min(1).max(4),
  result: z.enum(["value", "date", "dates"]),
  expected: z.union([z.boolean(), number, numbers]),
}).refine(({ result, expected }) => {
  if (result === "date") return typeof expected === "number";
  return (result === "dates") === Array.isArray(expected);
});
export type Proposal = z.infer<typeof proposalSchema>;

function literal(arg: Proposal["args"][number] | boolean, indent = "") {
  if (typeof arg !== "object") return String(arg);
  if (Array.isArray(arg)) {
    const inline = `[${arg.join(", ")}]`;
    if (indent.length + inline.length < 80) return inline;
    return `[\n${arg.map((n) => `${indent}  ${n},`).join("\n")}\n${indent}]`;
  }
  if ("start" in arg) return `{ start: ${arg.start}, end: ${arg.end} }`;
  if ("step" in arg) return `{ step: ${arg.step} }`;
  return `{ weekStartsOn: ${arg.weekStartsOn} }`;
}

function assertion(module: string, { args, result, expected }: Proposal) {
  const params = args.map((arg) => literal(arg)).join(", ");
  let call = `${module}(${params})`;
  let suffix = result === "date" ? ".getTime()" : "";
  if (result === "dates") suffix = ".map((date) => date.getTime())";
  const matcher = result === "dates" ? "toEqual" : "toBe";
  const value = literal(expected);
  const inline = `  expect(${call}${suffix}).${matcher}(${value});`;
  if (!inline.includes("\n") && inline.length <= 80) return inline;

  const shortSuffix = result === "dates" ? ".map((date) =>" : suffix;
  if (call.includes("\n") || call.length + shortSuffix.length + 5 > 80) {
    const lines = args.map((arg) => `      ${literal(arg, "      ")},`);
    call = `${module}(\n${lines.join("\n")}\n    )`;
  } else if (result === "dates" && call.length + suffix.length + 5 > 80) {
    suffix = `${shortSuffix}\n      date.getTime(),\n    )`;
  }
  const actual = `  expect(\n    ${call}${suffix},\n  ).${matcher}`;
  if (value.includes("\n") || matcher.length + value.length + 7 > 80) {
    return `${actual}(\n    ${literal(expected, "    ")},\n  );`;
  }
  return `${actual}(${value});`;
}

const parser = new Bun.Transpiler({ loader: "ts" });

function validSource(source: string) {
  try {
    parser.scan(source);
    return true;
  } catch {
    return false;
  }
}

function hasImports(source: string, module: string) {
  const trivia = /(?:\s+|\/\/[^\r\n\u2028\u2029]*|\/\*[\s\S]*?\*\/)+/y;
  const declaration =
    /import\s*(type\s*)?\{([\w$,\s]*)\}\s*from\s*(["'])([^"'\r\n]+)\3\s*;?/y;
  const missing = new Set([module, "it", "expect"]);
  let offset = 0;
  while (missing.size) {
    trivia.lastIndex = offset;
    declaration.lastIndex = trivia.test(source) ? trivia.lastIndex : offset;
    const match = declaration.exec(source);
    if (!match) return false;
    offset = declaration.lastIndex;
    const [, typeOnly, names, , path] = match;
    if (typeOnly) continue;
    for (const name of names.split(",").map((part) => part.trim())) {
      if (path === (name === module ? "./index.ts" : "vitest"))
        missing.delete(name);
    }
  }
  return true;
}

function parseProposal(input: Proposal) {
  try {
    return proposalSchema.parse(input);
  } catch {
    throw new Error("Invalid proposal");
  }
}

export function assertRenderable(module: string, originalTest: string) {
  if (
    !moduleName.safeParse(module).success ||
    ["it", "expect", "await", "yield"].includes(module) ||
    !validSource(`import { ${module} } from "./index.ts";`)
  ) {
    throw new Error("Invalid module");
  }
  if (
    typeof originalTest !== "string" ||
    !hasImports(originalTest, module) ||
    !validSource(originalTest)
  ) {
    throw new Error("Invalid test source");
  }
}

export function renderTest(
  module: string,
  originalTest: string,
  proposal: Proposal,
): { testSource: string; title: string } {
  assertRenderable(module, originalTest);
  const parsed = parseProposal(proposal);
  const { title } = parsed;
  if (
    ["'", '"', "`"].some((quote) =>
      originalTest.includes(quote + title + quote),
    )
  ) {
    throw new Error("Duplicate test title");
  }
  const testSource =
    originalTest +
    (originalTest.endsWith("\n") ? "" : "\n") +
    `
it(${JSON.stringify(title)}, () => {
${assertion(module, parsed)}
});
`;
  return { testSource, title };
}
