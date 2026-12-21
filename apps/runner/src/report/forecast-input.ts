import { modelReserve } from "../../../../packages/contracts/src/model-window";
import {
  fingerprint,
  forkBase,
  workCount,
} from "../../../../packages/contracts/src";
import type { TimelineEvent } from "../../../../packages/contracts/src/timeline";
import { actualTokens } from "../../../../packages/storage/src/ledger/budget";
import { scheduledWork } from "../../../../packages/storage/src/shifts/schedule";
import { reply } from "../rpc/protocol";
import { trackActivity } from "./activity";
import type { ProjectInput } from "./schema";

function requireLoad(ok: unknown): asserts ok {
  if (!ok) throw Error("Incomplete or inconsistent local load rehearsal");
}

export function loadStatus(raw: unknown) {
  const s = reply({ op: "status" }, raw);
  requireLoad(s && "totals" in s && "activeJob" in s);
  const { plan, totals } = s;
  requireLoad(
    s.repo === plan.target.repoId &&
      plan.mode === "shift" &&
      plan.output === "local" &&
      plan.target.baseSha === forkBase &&
      plan.durationSec >= 1800 &&
      plan.durationSec <= 2700 &&
      s.digest === fingerprint(plan) &&
      s.planned === workCount(plan) &&
      s.deadline === s.created + plan.durationSec * 1000 &&
      s.desired === "end" &&
      s.latest?.kind === "state" &&
      s.latest.message === "Shift partial (deadline)" &&
      s.state === "partial" &&
      s.reason === "deadline" &&
      s.ended &&
      s.ended - s.created >= 1800000 &&
      s.ended - s.created <= 2700000 &&
      s.accepted > 0 &&
      s.slot === s.accepted + s.blocked &&
      s.slot < s.planned &&
      !s.activeJob,
  );
  requireLoad(
    !totals.unknown &&
      !totals.reservedRequests &&
      !totals.reservedTokens &&
      !totals.prs &&
      !totals.reservedPrs &&
      totals.requests > 0 &&
      totals.requests <= plan.requestLimit &&
      totals.tokens <= plan.tokenLimit,
  );
  return s;
}

// A stream of job events can hide a long silence from the controller.
// Check the gap at both ends of the rehearsal as well as between beats.
export function verifyWindow(
  status: ProjectInput["status"],
  events: TimelineEvent[],
) {
  const activity = trackActivity(status);
  let beat = status.created;
  for (const event of events) {
    activity.append(event, status.ended);
    if (event.kind === "heartbeat") {
      const at = Date.parse(event.at);
      requireLoad(at - beat < 30000);
      beat = at;
    }
  }
  requireLoad(status.ended !== null && status.ended - beat < 30000);
  const { runtime, scopes, pricing } = activity.finish(status);
  requireLoad(
    !runtime.interventions &&
      !runtime.interruptions &&
      !runtime.recoveries &&
      runtime.longestMs === runtime.elapsedMs &&
      scopes.size === status.slot,
  );
  let next = 0;
  for (const { event } of scopes.values()) {
    const pair = scheduledWork(status, next);
    requireLoad(
      event.slot === next &&
        event.module === pair.module &&
        event.timezone === pair.timezone &&
        event.jobId === next + ".scope" &&
        event.role === "controller" &&
        (event.outcome === "succeeded"
          ? !!event.resultRef
          : event.outcome === "inconclusive" && !event.resultRef),
    );
    next++;
  }
  return pricing;
}

export function tokenCount(e: TimelineEvent, status: ProjectInput["status"]) {
  requireLoad(
    e.kind === "step" &&
      (e.outcome === "succeeded" || e.outcome === "rejected") &&
      e.slot <= status.slot,
  );
  const pair = scheduledWork(status, e.slot);
  requireLoad(e.module === pair.module && e.timezone === pair.timezone);
  const charge = e.role === "engineer" ? "tirion" : "meta";
  requireLoad(
    e.usage &&
      ["engineer", "planner", "investigator"].includes(e.role) &&
      e.jobId === e.slot + "." + e.role,
  );
  return actualTokens(modelReserve[charge], e.usage);
}
