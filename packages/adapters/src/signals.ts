import { z } from "zod";
import {
  baseSchema,
  forkBase,
  moduleName,
  mutationSchema,
  target,
  type Mutation,
} from "../../contracts/src";

const count = z.int().nonnegative();
const percent = z.number().min(0).max(100);
const sha = z.string().regex(/^[a-f0-9]{40}$/);
export const missing = {
  complexity: null,
  coverage: null,
  issues: null,
  ncloc: null,
};
const unavailableMetrics = {
  complexity: z.null(),
  coverage: z.null(),
  issues: z.null(),
  ncloc: z.null(),
};
export const signalsSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("available"),
    revision: baseSchema,
    complexity: count.nullable(),
    coverage: percent.nullable(),
    issues: count.nullable(),
    ncloc: count.nullable(),
  }),
  z.strictObject({
    status: z.literal("stale"),
    revision: sha,
    ...unavailableMetrics,
  }),
  z.strictObject({
    status: z.literal("unavailable"),
    revision: z.null(),
    ...unavailableMetrics,
  }),
]);
export type Signals = {
  revision: string | null;
  status: "available" | "unavailable" | "stale";
  complexity: number | null;
  coverage: number | null;
  issues: number | null;
  ncloc: number | null;
};
export function hasRankingMetrics(signals: Signals, revision: string): boolean {
  return (
    signals.status === "available" &&
    signals.revision === revision &&
    (signals.issues !== null ||
      signals.coverage !== null ||
      signals.complexity !== null)
  );
}

const analysis = z.object({
  analyses: z.tuple([
    z.object({ key: z.string().regex(/^\S+$/), revision: sha }),
  ]),
});
export const metrics = [
  "complexity",
  "coverage",
  "ncloc",
  "bugs",
  "code_smells",
  "vulnerabilities",
] as const;
const measure = z.object({
  metric: z.enum(metrics),
  value: z
    .string()
    .regex(/^\d+(?:\.\d+)?$/)
    .transform(Number)
    .pipe(z.number()),
});

export type Transport = (url: string, init: RequestInit) => Promise<Response>;
export async function get(
  endpoint: string,
  parent: AbortSignal | undefined,
  transport: Transport,
  maxBytes = 64 * 1024,
): Promise<unknown> {
  const timeout = AbortSignal.timeout(6000);
  const signal = parent ? AbortSignal.any([parent, timeout]) : timeout;
  signal.throwIfAborted();
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const aborted = Promise.withResolvers<never>();
  const cancel = () => aborted.reject(signal.reason);
  signal.addEventListener("abort", cancel);
  try {
    const request = transport(`https://sonarcloud.io/api/${endpoint}`, {
      method: "GET",
      credentials: "omit",
      redirect: "error",
      signal,
    });
    const response = await Promise.race([request, aborted.promise]);
    reader = response.body?.getReader();
    if (!reader || !response.ok || response.redirected)
      throw Error("Invalid response");
    const bytes = new Uint8Array(maxBytes);
    let size = 0;
    while (true) {
      const chunk = await Promise.race([reader.read(), aborted.promise]);
      if (chunk.done) break;
      if (chunk.value.length > maxBytes - size)
        throw Error("Response too large");
      bytes.set(chunk.value, size);
      size += chunk.value.length;
    }
    return JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, size)),
    );
  } finally {
    signal.removeEventListener("abort", cancel);
    void reader?.cancel().catch(() => {});
  }
}

export function parseMeasures(data: unknown, path: string, key: string) {
  const file = z.object({
    key: z.literal(key),
    path: z.literal(path),
    measures: z.array(measure).max(metrics.length),
  });
  const { component } = z.object({ component: file }).parse(data);
  const values = new Map<string, number>();
  for (const { metric, value } of component.measures) {
    if (values.has(metric)) throw Error("Duplicate measure");
    values.set(metric, (metric === "coverage" ? percent : count).parse(value));
  }
  const bugs = values.get("bugs"),
    smells = values.get("code_smells"),
    vulnerabilities = values.get("vulnerabilities");
  return {
    complexity: values.get("complexity") ?? null,
    coverage: values.get("coverage") ?? null,
    ncloc: values.get("ncloc") ?? null,
    issues:
      bugs === undefined ||
      smells === undefined ||
      vulnerabilities === undefined
        ? null
        : count.parse(bugs + smells + vulnerabilities),
  };
}

export async function readAnalysis<T>(
  signal: AbortSignal | undefined,
  transport: Transport,
  measure: (revision: typeof forkBase) => Promise<T>,
) {
  const latest = async () => {
    const data = await get(
      `project_analyses/search?project=${target.sonarProject}&ps=1`,
      signal,
      transport,
    );
    return analysis.parse(data).analyses[0];
  };
  const before = await latest();
  if (before.revision !== forkBase)
    return { status: "stale", revision: before.revision } as const;
  const values = await measure(before.revision);
  const after = await latest();
  signal?.throwIfAborted();
  if (before.key !== after.key || before.revision !== after.revision)
    return { status: "stale", revision: after.revision } as const;
  return { status: "available", revision: before.revision, values } as const;
}

export async function readSignals(
  module: string,
  signal?: AbortSignal,
  transport: Transport = fetch,
): Promise<Signals> {
  try {
    const path = `pkgs/core/src/${moduleName.parse(module)}/index.ts`;
    const key = `${target.sonarProject}:${path}`;
    const endpoint = `measures/component?component=${encodeURIComponent(key)}&metricKeys=${metrics.join(",")}`;
    const result = await readAnalysis(signal, transport, async () =>
      parseMeasures(await get(endpoint, signal, transport), path, key),
    );
    const { status, revision } = result;
    if (status === "stale") return { ...missing, status, revision };
    return { ...result.values, status, revision };
  } catch {
    return { ...missing, status: "unavailable", revision: null };
  }
}

function priority(s: Signals) {
  if (s.coverage !== null && s.coverage < 100)
    return "Test uncovered paths first";
  if (s.issues) return "Check reported issues for missing assertions";
  if (s.complexity !== null && s.complexity > 1)
    return "Exercise alternate branches and boundaries";
  return "Probe boundary behavior with mutation tests";
}
export function plannerInput(
  module: string,
  timezone: string,
  signals: Signals,
): string {
  const s = signalsSchema.parse(signals);
  const tz = /^[A-Za-z0-9_+./:-]{1,64}$/.test(timezone) ? timezone : "unknown";
  return [
    moduleName.parse(module),
    `TZ=${tz}`,
    `Sonar=${s.status}`,
    `coverage=${s.coverage === null ? "unknown" : `${s.coverage}%`}`,
    `issues=${s.issues ?? "unknown"}`,
    `complexity=${s.complexity ?? "unknown"}`,
    `ncloc=${s.ncloc ?? "unknown"}`,
    `Priority: ${priority(s)}`,
  ].join("; ");
}

const operators = {
  boundary: ["EqualityOperator", "ConditionalExpression", "LogicalOperator"],
  calendar: ["ArithmeticOperator", "UpdateOperator", "MethodExpression"],
  comparison: ["EqualityOperator", "LogicalOperator", "ConditionalExpression"],
  conversion: ["MethodExpression", "UnaryOperator", "StringLiteral"],
};
type Focus = keyof typeof operators;
const edits: Record<Focus, RegExp> = {
  boundary: /[<>]=?/,
  comparison: /[!=]==?/,
  calendar: /\b(?:get|set)(?:UTC)?(?:Date|Day|Month|FullYear|Hours)\b|[+-]/,
  conversion: /\b(?:Number|String|Date|toDate|parseInt|valueOf|getTime)\b/,
};
function score(m: Mutation, focus: Focus) {
  const index = operators[focus].indexOf(m.operator);
  return (index < 0 ? 0 : 3 - index) + Number(edits[focus].test(m.replacement));
}
export function rankSurvivors(mutations: Mutation[], focus: Focus): Mutation[] {
  const unique = new Map<string, Mutation>();
  for (const item of mutations) {
    const { data: m } = mutationSchema.safeParse(item);
    if (!m || m.status !== "Survived") continue;
    const previous = unique.get(m.id);
    if (!previous || m.reportId < previous.reportId) unique.set(m.id, m);
  }
  return [...unique.values()]
    .map((m) => ({ m, score: score(m, focus) }))
    .sort(
      (a, b) =>
        b.score - a.score ||
        a.m.start.line - b.m.start.line ||
        a.m.start.column - b.m.start.column ||
        a.m.id.localeCompare(b.m.id),
    )
    .slice(0, 12)
    .map(({ m }) => m);
}
export function candidateLabel(m: Mutation): string {
  const { operator, start, id, replacement } = mutationSchema.parse(m);
  const name = /^[A-Za-z][A-Za-z0-9]{0,39}$/.test(operator)
    ? operator
    : "UnknownOperator";
  const edit =
    replacement === "true" || replacement === "false"
      ? `constant ${replacement}`
      : "expression edit";
  return `${name} ${start.line}:${start.column} #${id.slice(0, 12)} (${edit})`;
}
