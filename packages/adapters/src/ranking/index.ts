import { z } from "zod";
import { canonicalJson, moduleName, planSchema } from "../../../contracts/src";
import { signalsSchema, type Signals } from "../signals";
import { readChanges } from "./changes";
import { readTree } from "./tree";

const count = z.int().nonnegative();
const position = z.int().min(1).max(300);
const factors = [
  "coverage",
  "issues",
  "complexity",
  "changes",
  "survivors",
  "sonar",
] as const;
const input = z.strictObject({
  module: moduleName,
  signals: signalsSchema,
  changes: count.max(99).nullable(),
  survivors: count.nullable(),
});
const row = input.extend({
  inputRank: position,
  rank: position,
  score: count.max(100),
  reason: z.string().min(1).max(256),
  without: z.record(z.enum(factors), position),
});
type Input = z.infer<typeof input>;

function describe(
  label: string,
  value: number | null,
  points: number,
  suffix = "",
) {
  if (value === null) return label + " unknown";
  return label + " " + value + suffix + (points ? " (+" + points + ")" : "");
}

function assess({ module, signals, changes, survivors }: Input, index: number) {
  // Award points for positive evidence only. A missing measure stays unknown.
  const coverage =
    signals.coverage === null ? 0 : Math.ceil((100 - signals.coverage) / 5);
  const issues = 5 * Math.min(4, signals.issues ?? 0);
  const complexity = Math.min(20, Math.max(0, (signals.complexity ?? 0) - 1));
  const sonar = coverage + issues + complexity;
  const points = {
    coverage,
    issues,
    complexity,
    sonar,
    changes: 3 * Math.min(5, changes ?? 0),
    survivors: 5 * Math.min(5, survivors ?? 0),
  };
  const measured =
    signals.status === "available"
      ? [
          describe("Coverage", signals.coverage, coverage, "%"),
          describe("Issues", signals.issues, issues),
          describe("Complexity", signals.complexity, complexity),
        ]
      : ["SonarQube " + signals.status];
  return {
    module,
    signals,
    changes,
    survivors,
    inputRank: index + 1,
    score: sonar + points.changes + points.survivors,
    reason: [
      ...measured,
      describe("Recent edits", changes, points.changes),
      describe("Prior survivors", survivors, points.survivors),
    ].join(" · "),
    without: {
      coverage: 0,
      issues: 0,
      complexity: 0,
      changes: 0,
      survivors: 0,
      sonar: 0,
    },
    points,
  };
}

function order(entries: Input[]) {
  const weighted = entries.map((entry, index) => assess(entry, index));
  for (const factor of factors) {
    weighted.sort(
      (a, b) =>
        b.score - b.points[factor] - (a.score - a.points[factor]) ||
        a.inputRank - b.inputRank,
    );
    weighted.forEach((entry, index) => {
      entry.without[factor] = index + 1;
    });
  }
  return weighted
    .sort((a, b) => b.score - a.score || a.inputRank - b.inputRank)
    .map(({ points: _, ...entry }, index) => ({ ...entry, rank: index + 1 }));
}

export const rankingSchema = z
  .strictObject({
    version: z.literal(1),
    rows: z.array(row).min(1).max(300),
  })
  .refine(({ rows }) => {
    if (new Set(rows.map((entry) => entry.module)).size !== rows.length)
      return false;
    const original = rows.toSorted((a, b) => a.inputRank - b.inputRank);
    return canonicalJson(rows) === canonicalJson(order(original));
  }, "Inconsistent module ranking");
export type Ranking = z.infer<typeof rankingSchema>;

export function orderModules(
  entries: {
    module: string;
    signals: Signals;
    changes: number | null;
    survivors: number | null;
  }[],
): Ranking {
  planSchema.shape.modules.parse(entries.map((entry) => entry.module));
  return { version: 1, rows: order(z.array(input).parse(entries)) };
}

const rankingReaders = { tree: readTree, changes: readChanges };

export async function rankModules(
  modules: string[],
  history: Record<string, number>,
  { root, signal }: { root: string; signal?: AbortSignal },
  readers = rankingReaders,
): Promise<Ranking> {
  signal?.throwIfAborted();
  const names = planSchema.shape.modules.parse(modules);
  const prior = z.record(moduleName, count).parse(history);
  const [tree, changes] = await Promise.allSettled([
    readers.tree(names, signal),
    readers.changes(names, root, signal),
  ]);
  signal?.throwIfAborted();
  if (tree.status === "rejected" || changes.status === "rejected")
    throw Error("Ranking inputs unavailable");
  return orderModules(
    names.map((module) => {
      const signals = tree.value.get(module);
      if (!signals) throw Error("Ranking inputs unavailable");
      return {
        module,
        signals,
        changes: changes.value?.get(module) ?? null,
        survivors: prior[module] ?? null,
      };
    }),
  );
}
