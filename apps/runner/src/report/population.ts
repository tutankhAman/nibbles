import type { Study } from "../../../../packages/workflows/src/bundle";
import {
  findingsQuerySchema,
  percent,
  type FindingRow,
  type FindingsPage,
  type FindingsQuery,
  type Proof,
  type Report,
} from "./schema";

type Review = FindingRow["review"];
type Observations = Proof["observations"];

type Entry = {
  row: FindingRow;
  position: number;
  observations: Observations;
  mixed: boolean;
};

function priority(row: FindingRow) {
  if (row.review === "ready") return 0;
  if (row.review === "local") return 1;
  if (row.review === "pending") return 2;
  if (row.verdict === "verified") return 3;
  if (row.verdict) return 4;
  return row.review === "attention" ? 5 : 6;
}

function unverifiedReview(outcome: FindingRow["outcome"]): Review {
  return outcome === "Killed" || outcome === "Ignored" ? "none" : "attention";
}

export class Population {
  private readonly entries = new Map<string, Entry>();
  private readonly tests = new Set<string>();

  add(slot: number, study: Study, reviewForVerified: Review): void {
    const { timezone, finding } = study;

    for (const [position, mutation] of study.mutations.entries()) {
      const { id, status } = mutation;

      const match = finding?.mutation.id === id ? finding : null;
      const verdict = match?.proof.verdict ?? null;
      const testId = match?.patch.testId ?? null;
      const review =
        verdict === "verified" ? reviewForVerified : unverifiedReview(status);

      if (verdict === "verified" && testId !== null) this.tests.add(testId);

      const observation: Observations[number] = {
        slot,
        timezone,
        outcome: status,
        verdict,
        testId,
      };

      const row: FindingRow = {
        slot,
        module: study.module,
        timezone,
        mutationId: id,
        outcome: status,
        review,
        verdict,
        testId,
        title: match?.patch.title ?? null,
        operator: mutation.operator,
        line: mutation.start.line,
        zones: 1,
      };

      const entry = this.entries.get(id);
      if (!entry) {
        this.entries.set(id, {
          row,
          position,
          observations: [observation],
          mixed: false,
        });
        continue;
      }

      entry.observations.push(observation);
      entry.mixed ||= entry.row.outcome !== status;

      // Keep the original evidence rank independent of aggregate status.
      if (priority(row) < priority(entry.row)) {
        entry.row = row;
        entry.position = position;
      }
    }
  }

  observations(id: string): Observations {
    return (this.entries.get(id)?.observations ?? [])
      .map((observation) => ({ ...observation }))
      .sort((a, b) => a.slot - b.slot);
  }

  finish(): {
    rows: FindingRow[];
    summary: Report["summary"];
    highlights: FindingRow[];
  } {
    const counts = {
      Killed: 0,
      Survived: 0,
      NoCoverage: 0,
      Timeout: 0,
      Invalid: 0,
      Ignored: 0,
      Mixed: 0,
    } satisfies Record<FindingRow["outcome"], number>;

    let detected = 0;
    let needsReview = 0;
    const ranked: { row: FindingRow; position: number }[] = [];

    for (const entry of this.entries.values()) {
      const row: FindingRow = {
        ...entry.row,
        zones: entry.observations.length,
      };

      if (entry.mixed) {
        row.outcome = "Mixed";
        row.review = "attention";
      }

      counts[row.outcome]++;
      if (row.outcome === "Survived" && row.verdict === "verified") detected++;
      if (row.review === "attention") needsReview++;

      ranked.push({ row, position: entry.position });
    }

    ranked.sort(
      (a, b) =>
        priority(a.row) - priority(b.row) ||
        a.row.slot - b.row.slot ||
        a.position - b.position,
    );

    const rows = ranked.map(({ row }) => row);
    const eligible = counts.Killed + counts.Survived + counts.NoCoverage;

    const summary: Report["summary"] = {
      total: rows.length,
      killed: counts.Killed,
      survived: counts.Survived,
      uncovered: counts.NoCoverage,
      timeout: counts.Timeout,
      invalid: counts.Invalid,
      ignored: counts.Ignored,
      mixed: counts.Mixed,
      eligible,
      detected,
      testsAdded: this.tests.size,
      remaining: counts.Survived - detected,
      before: percent(counts.Killed, eligible),
      after: percent(counts.Killed + detected, eligible),
      needsReview,
    };

    const highlights = rows.slice(0, 10).filter((row) => row.review !== "none");
    const uncertain = (row: FindingRow) => row.review === "attention";
    if (!highlights.some(uncertain)) {
      const example = rows.find(uncertain);
      if (example) highlights.splice(9, 1, example);
    }

    return { rows, summary, highlights };
  }
}

export function page(
  rows: readonly FindingRow[],
  query: FindingsQuery,
): Pick<FindingsPage, "offset" | "total" | "items"> {
  const { offset, limit, module, metric, outcome, review } =
    findingsQuerySchema.parse(query);

  const items: FindingRow[] = [];
  let total = 0;

  for (const row of rows) {
    if (module !== undefined && row.module !== module) continue;
    if (review !== undefined && row.review !== review) continue;
    if (outcome !== undefined && row.outcome !== outcome) continue;
    if (metric === "gaps" && row.outcome !== "Survived") continue;
    if (metric === "verified" && row.verdict !== "verified") continue;
    if (metric === "review" && row.review !== "attention") continue;

    if (total >= offset && items.length < limit) items.push(row);
    total++;
  }

  return { offset, total, items };
}
