import type { Route } from "../routes";
import type { Dashboard } from "./api";
import { sameVersion } from "./download";
import type { Snapshot } from "./snapshot";

type EvidenceRoute = Extract<Route, { view: "findings" | "proof" }>;
export type Refresh = () => Promise<Snapshot | null | undefined>;

export async function readEvidence(
  api: Pick<Dashboard, "findings" | "proof">,
  route: EvidenceRoute,
  snapshot: Snapshot,
  refresh: Refresh,
  signal: AbortSignal,
) {
  async function read() {
    signal.throwIfAborted();
    const { shiftId } = route;
    if (route.view === "findings") {
      const page = await api.findings(shiftId, route.query, signal);
      if (page.shiftId !== shiftId || page.offset !== route.query.offset)
        throw new Error("Unexpected findings page");
      return { page };
    }
    const { slot, mutationId } = route;
    const proof = await api.proof(shiftId, slot, mutationId, signal);
    if (
      proof.shiftId !== shiftId ||
      proof.slot !== slot ||
      proof.mutationId !== mutationId
    )
      throw new Error("Unexpected proof");
    return { proof };
  }

  let result = await read();
  signal.throwIfAborted();
  // A publisher can advance a completed shift after its watcher stops.
  // Refresh once and reuse the evidence if that snapshot already matches.
  if (!sameVersion(snapshot.report, result.page ?? result.proof)) {
    const next = await refresh();
    signal.throwIfAborted();
    if (!next || next.report.shiftId !== route.shiftId)
      throw new Error("Missing evidence snapshot");
    snapshot = next;
    if (!sameVersion(snapshot.report, result.page ?? result.proof))
      result = await read();
  }
  signal.throwIfAborted();
  if (!sameVersion(snapshot.report, result.page ?? result.proof))
    throw new Error("Evidence changed during refresh");
  return { snapshot, ...result };
}
