import type { Study } from "../../../../packages/workflows/src/bundle";
import { confirmsScan } from "../../../../packages/workflows/src/bundle/study";
import { filterRows } from "./filter";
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

// A mutation can have one draft and several local proofs across zones.
// Keep its draft as the linked proof without changing the display order.
function evidencePriority(row: FindingRow) {
  if (row.verdict !== "verified") return priority(row);
  if (row.review === "ready") return 0;
  if (row.review === "pending") return 1;
  return row.review === "attention" ? 2 : 3;
}

function unverifiedReview(outcome: FindingRow["outcome"]): Review {
  return outcome === "Killed" || outcome === "Ignored" ? "none" : "attention";
}

export function recheckFor(study: Study, id: string) {
  if (!study.localScan) return;
  for (const kind of ["control", "survivor"] as const) {
    const check = study.localScan[kind];
    if (check?.mutationId === id)
      return {
        run: check.run,
        confirmed: confirmsScan(kind, study.baseline, check.run),
      };
  }
}

export class Population {
  private readonly entries = new Map<string, Entry>();
  private readonly tests = new Set<string>();
  readonly localScans = {
    studies: 0,
    controls: 0,
    survivors: 0,
    unconfirmed: 0,
  };

  add(slot: number, study: Study, reviewForVerified: Review): void {
    const { timezone, finding } = study;
    if (study.localScan) {
      this.localScans.studies++;
      if (study.localScan.control) this.localScans.controls++;
      if (study.localScan.survivor) this.localScans.survivors++;
    }

    for (const [position, mutation] of study.mutations.entries()) {
      const { id, status } = mutation;

      const match = finding?.mutation.id === id ? finding : null;
      const verdict = match?.proof.verdict ?? null;
      const testId = match?.patch.testId ?? null;
      const review =
        verdict === "verified" ? reviewForVerified : unverifiedReview(status);

      if (verdict === "verified" && testId !== null) this.tests.add(testId);

      const recheck = recheckFor(study, id);
      if (recheck && !recheck.confirmed) this.localScans.unconfirmed++;
      const observation: Observations[number] = {
        slot,
        timezone,
        outcome: status,
        verdict,
        testId,
        ...(recheck && { confirmed: recheck.confirmed }),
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
      if (evidencePriority(row) < evidencePriority(entry.row)) {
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
      if (entry.observations.some((o) => o.confirmed === false))
        row.review = "attention";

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
  return filterRows(rows, findingsQuerySchema.parse(query));
}
