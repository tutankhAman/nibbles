import { modelReserve } from "../../../contracts/src/model-window";
import type { Snapshot } from "./registry";
import type { Queue } from "./queue";

// Both lookups run before each slot, including long shifts with thousands of receipts.
export const modelHoldSql = `
CREATE INDEX held_by_shift ON ledger_attempts(shift_id) WHERE state='held';
CREATE INDEX uncertain_by_shift ON shift_results(shiftId) WHERE reason='uncertain';
`;

type Hold = { job_id: string; charge: string; max_tokens: number };

// Reconstruct the boundary from durable facts, including an interrupted active
// request that ledger recovery moved to held before the controller restarted.
export function modelRoute(queue: Queue, s: Snapshot) {
  if (s.plan.onUncertainModel !== "scan") return "normal";
  if (!s.schedule || s.plan.output !== "local" || s.plan.mode !== "shift")
    return "stop";
  const held = queue.db
    .query<Hold, [string]>(
      "SELECT job_id,charge,max_tokens FROM ledger_attempts WHERE shift_id=? AND state='held' LIMIT 2",
    )
    .all(s.shiftId);
  const markers = queue.db
    .query<{ slot: number }, [string]>(
      "SELECT slot FROM shift_results WHERE shiftId=? AND reason='uncertain' LIMIT 2",
    )
    .all(s.shiftId);
  if (!held.length && !markers.length) return "normal";
  if (held.length !== 1 || markers.length > 1) return "stop";

  const { job_id, charge, max_tokens } = held[0];
  const job = /^(0|[1-9][0-9]*)\.(planner|investigator|engineer)$/.exec(job_id);
  if (!job) return "stop";
  const expected = job[2] === "engineer" ? "tirion" : "meta";
  if (charge !== expected || max_tokens !== modelReserve[expected])
    return "stop";
  const slot = Number(job[1]);
  if (slot === s.slot && !markers.length) return "block";
  return slot < s.slot && markers[0]?.slot === slot ? "scan" : "stop";
}

export function blockHeldSlot(queue: Queue, lease: Snapshot, now: number) {
  queue.atomic(() => {
    const current = queue.assertWorker(lease, now, true);
    if (modelRoute(queue, current) !== "block")
      throw Error("No matching held request");
    queue.append(current, now, {
      kind: "state",
      jobId: current.slot + ".hold",
      outcome: "inconclusive",
      message: "Model charge uncertain, further requests disabled",
    });
    queue.settle(current, now, { reason: "uncertain" });
  });
}
