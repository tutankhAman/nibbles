import {
  digest,
  makeMutation,
  moduleName,
  mutationSchema,
  type Mutation,
} from "../../../contracts/src";

function check(valid: unknown): asserts valid {
  if (!valid) throw Error("Invalid mutation");
}
function object(value: unknown): Record<string, unknown> {
  check(value && typeof value === "object" && !Array.isArray(value));
  return value as Record<string, unknown>;
}
function status(value: unknown): Mutation["status"] {
  switch (value) {
    case "Killed":
    case "Survived":
    case "Timeout":
    case "Ignored":
    case "NoCoverage":
      return value;
    case "CompileError":
    case "RuntimeError":
      return "Invalid";
    default:
      throw Error("Invalid status");
  }
}
function point(value: unknown) {
  const { line, column } = object(value);
  check(typeof line === "number" && typeof column === "number");
  return { line, column: column - 1 };
}

function lineOffsets(source: string) {
  const starts = [0];
  const ends: number[] = [];
  for (const match of source.matchAll(/\r\n|[\r\n\u2028\u2029]/g)) {
    ends.push(match.index);
    starts.push(match.index + match[0].length);
  }
  ends.push(source.length);
  return ({ line, column }: Mutation["start"]) => {
    check(Number.isSafeInteger(line) && line > 0 && line <= starts.length);
    const offset = starts[line - 1] + column;
    check(
      Number.isSafeInteger(column) && column >= 0 && offset <= ends[line - 1],
    );
    return offset;
  };
}
function span(
  source: string,
  offset: ReturnType<typeof lineOffsets>,
  m: Mutation,
) {
  const start = offset(m.start);
  const end = offset(m.end);
  check(
    start < end &&
      typeof m.replacement === "string" &&
      source.slice(start, end) !== m.replacement,
  );
  return { start, end };
}
function readMutants(raw: string, module: string, source: string): unknown[] {
  const files = object(object(JSON.parse(raw)).files);
  check(Object.keys(files).length === 1);
  const file = object(files[`src/${moduleName.parse(module)}/index.ts`]);
  check(file.language === "typescript" && file.source === source);
  check(Array.isArray(file.mutants) && file.mutants.length <= 10000);
  return file.mutants;
}
function decode(value: unknown, module: string, sourceDigest: string) {
  const {
    id,
    mutatorName,
    location,
    replacement,
    status: outcome,
  } = object(value);
  check(typeof id === "string" && id.trim());
  check(typeof mutatorName === "string" && mutatorName.trim());
  check(typeof replacement === "string");
  const { start, end } = object(location);
  return makeMutation({
    module,
    sourceDigest,
    operator: mutatorName,
    reportId: id,
    status: status(outcome),
    replacement,
    start: point(start),
    end: point(end),
  });
}
export function parseMutations(
  raw: string,
  module: string,
  source: string,
): { mutations: Mutation[]; reportDigest: string } {
  try {
    const mutants = readMutants(raw, module, source);
    const offset = lineOffsets(source);
    const sourceDigest = digest(source);
    const unique = new Map<string, Mutation>();
    const ids = new Set<string>();
    for (const value of mutants) {
      const m = decode(value, module, sourceDigest);
      span(source, offset, m);
      check(!ids.has(m.reportId));
      ids.add(m.reportId);
      const previous = unique.get(m.id);
      check(!previous || previous.status === m.status);
      if (!previous) unique.set(m.id, m);
    }
    return { mutations: [...unique.values()], reportDigest: digest(raw) };
  } catch {
    throw Error("Invalid mutation report");
  }
}
export function applyMutation(source: string, m: Mutation): string {
  try {
    const mutation = mutationSchema.parse(m);
    check(mutation.sourceDigest === digest(source));
    const { start, end } = span(source, lineOffsets(source), mutation);
    return source.slice(0, start) + mutation.replacement + source.slice(end);
  } catch {
    throw Error("Invalid mutation");
  }
}
