import type {
  FindingRow,
  FindingsPage,
  FindingsQuery,
  ProjectInput,
  Proof,
  Report,
} from "../../runner/src/report";
import { filterRows } from "../../runner/src/report/filter";
import type { TimelineEvent } from "../../../packages/contracts/src/timeline";

export type Sample = {
  cleanup?: Pick<TimelineEvent, "at" | "seq">;
  status: ProjectInput["status"];
  report: Report;
  events: TimelineEvent[];
  rows: FindingRow[];
  proofs: Proof[];
};

// Only the archive builder attaches a separately verified cleanup receipt.
export function completedWithWarnings({
  report,
  cleanup,
}: Pick<Sample, "report" | "cleanup">) {
  return (
    !!cleanup &&
    report.state === "failed" &&
    report.reason === "deadline" &&
    report.ended !== null &&
    Date.parse(cleanup.at) > report.ended &&
    cleanup.seq === report.cursor + 1
  );
}

export function sampleReader(samples: readonly Sample[]) {
  function get(id: string): Sample {
    const sample = samples.find(({ status }) => status.shiftId === id);
    if (
      !sample ||
      sample.report.shiftId !== id ||
      sample.status.revision !== sample.report.revision
    )
      throw new Error("Unknown sample shift");
    return sample;
  }

  function findings(id: string, query: FindingsQuery): FindingsPage {
    const { report, rows } = get(id);
    const { version, shiftId, revision, cursor } = report;
    return {
      version,
      shiftId,
      revision,
      cursor,
      ...filterRows(rows, query),
    };
  }

  function proof(id: string, slot: number, mutationId: string): Proof {
    const { proofs, report } = get(id);
    const match = proofs.find(
      (entry) =>
        entry.shiftId === id &&
        entry.revision === report.revision &&
        entry.cursor === report.cursor &&
        entry.slot === slot &&
        entry.mutationId === mutationId,
    );
    if (!match) {
      throw new Error("Missing sample proof");
    }
    return match;
  }

  return { get, findings, proof };
}
