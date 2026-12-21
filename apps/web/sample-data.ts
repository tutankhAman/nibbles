import { projectReport } from "../runner/src/report";
import { recording } from "../runner/src/report/recordings";
import type { Sample } from "./src/sample";

export function reviewedSamples(): Sample[] {
  return [recording("draft"), recording("recovery")].map(
    ({ input, status, events }) => {
      const production = projectReport(input);
      const { total, items } = production.findings({ offset: 0, limit: 100 });
      if (total !== items.length) {
        throw new Error(`Incomplete reviewed sample ${status.shiftId}`);
      }
      const proofs = items.map(({ slot, mutationId }) =>
        production.proof(slot, mutationId),
      );
      return { status, report: production.report, events, rows: items, proofs };
    },
  );
}
