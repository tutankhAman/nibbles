import { modelReserve } from "../../../contracts/src/model-window";
import { validForkRetryDelay } from "../../../contracts/src/fork-retry";
import { timeline } from "../../../contracts/src/timeline";
import type { Snapshot } from "./registry";
import type { Queue } from "./queue";

// Both lookups run before each slot, including long shifts with thousands of receipts.
export const modelHoldSql = `
CREATE INDEX held_by_shift ON ledger_attempts(shift_id) WHERE state='held';
CREATE INDEX uncertain_by_shift ON shift_results(shiftId) WHERE reason='uncertain';
`;

export const offlineScanSql = `
DROP INDEX uncertain_by_shift;
CREATE INDEX uncertain_by_shift ON shift_results(shiftId) WHERE reason IN ('uncertain','offline');
`;

type Hold = { job_id: string; charge: string; max_tokens: number };

// Reconstruct the boundary from durable facts, including an interrupted active
// request that ledger recovery moved to held before the controller restarted.
export function modelRoute(queue: Queue, s: Snapshot) {
  if (!s.plan.onUncertainModel && !s.plan.onForkUnavailable) return "normal";
  if (!s.schedule || s.plan.output !== "local" || s.plan.mode !== "shift")
    return "stop";
  const held = queue.db
    .query<Hold, [string]>(
      "SELECT job_id,charge,max_tokens FROM ledger_attempts WHERE shift_id=? AND state='held' LIMIT 2",
    )
    .all(s.shiftId);
  const markers = queue.db
    .query<{ slot: number; reason: string }, [string]>(
      "SELECT slot,reason FROM shift_results WHERE shiftId=? AND reason IN ('uncertain','offline') LIMIT 2",
    )
    .all(s.shiftId);
  if (!held.length && !markers.length) return "normal";
  if (markers.length > 1) return "stop";
  if (markers[0]?.reason === "offline")
    return s.plan.onForkUnavailable && !held.length && markers[0].slot < s.slot
      ? "scan"
      : "stop";
  if (!s.plan.onUncertainModel || held.length !== 1) return "stop";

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

function matchingRetries(queue: Queue, s: Snapshot, key: string) {
  const prefix = s.slot + ".fork.";
  const rows = queue.db
    .query<{ event: string }, [string, string]>(
      `SELECT event FROM shift_events WHERE shiftId=?
      AND json_extract(event,'$.jobId') LIKE ? ORDER BY seq DESC LIMIT 2`,
    )
    .all(s.shiftId, prefix + "%");
  return (
    rows.length === 2 &&
    rows.every(({ event }, i) => {
      const e = timeline.parse(JSON.parse(event));
      const attempt = 3 - i;
      const wait = /^Retrying fork read after ([1-9][0-9]{3,4}) ms$/.exec(
        e.message,
      );
      return (
        e.shiftId === s.shiftId &&
        e.slot === s.slot &&
        e.generation === s.epoch &&
        e.role === "controller" &&
        e.kind === "state" &&
        e.outcome === "started" &&
        e.inputDigest === s.digest &&
        e.attempt === attempt &&
        e.jobId === prefix + key + "." + attempt &&
        !!wait &&
        validForkRetryDelay(attempt, Number(wait[1]))
      );
    })
  );
}

// A failed read before charge has no uncertain provider receipt. Persist the
// switch and its blocked scope together so restart cannot repeat the operation.
export function blockOfflineSlot(
  queue: Queue,
  lease: Snapshot,
  now: number,
  key: string,
) {
  queue.atomic(() => {
    const s = queue.assertWorker(lease, now, true);
    if (
      !s.plan.onForkUnavailable ||
      modelRoute(queue, s) !== "normal" ||
      !["planner", "investigator", "engineer"].includes(key) ||
      queue.ledger.intent(s.shiftId, s.slot + "." + key) ||
      !matchingRetries(queue, s, key)
    )
      throw Error("No matching unpaid fork read");
    queue.append(s, now, {
      kind: "state",
      jobId: s.slot + ".offline",
      outcome: "inconclusive",
      message: "Fork read unavailable, further requests disabled",
    });
    queue.settle(s, now, { reason: "offline" });
  });
}
