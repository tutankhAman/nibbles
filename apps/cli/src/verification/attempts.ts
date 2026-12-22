import type { Database } from "bun:sqlite";
import { fingerprint } from "../../../../packages/contracts/src";
import {
  type Charge,
  modelReserve,
  modelSkipReason,
} from "../../../../packages/contracts/src/model-window";
import { AccountedRejection } from "../../../../packages/contracts/src/rejection";
import type { TimelineEvent as Event } from "../../../../packages/contracts/src/timeline";
import {
  Ledger,
  ledgerSql,
  type Claim,
} from "../../../../packages/storage/src/ledger";
import type { ProjectInput } from "../../../runner/src/report/schema";
import { check, same } from "./archive";
import { checkInput, sessionInput } from "./receipts";

// The current local workflow.
const transitions: Record<string, [Event["role"], ...string[]]> = {
  baseline: ["verifier", "signals"],
  signals: ["planner", "planner"],
  planner: ["planner", "scan"],
  scan: ["investigator", "investigator"],
  investigator: ["investigator", "engineer"],
  engineer: ["engineer", "patch", "verify"],
  patch: ["engineer", "proof"],
  proof: ["verifier", "holdout", "property", "verify"],
  holdout: ["verifier", "property", "verify"],
  property: ["verifier", "verify"],
  verify: ["verifier", "publish"],
  publish: ["publisher"],
};
// A local checkpoint closes each node. The two mutation checks may have
// no candidate, in which case the node commits without dispatching a task.
const localSteps = [
  ["baseline", "verifier", "Run original tests"],
  ["signals", "planner", "Read module signals"],
  ["scan", "investigator", "Scan local mutations"],
  ["control", "verifier", "Recheck killed mutation"],
  ["survivor", "verifier", "Recheck surviving mutation"],
  ["publish", "publisher", "Publish local scan"],
] as const;
function provider(key: string, { message, seq }: Event) {
  if (key === "planner" || key === "investigator") {
    const prompt =
      key === "planner" ? "Choose ranking focus" : "Select survivor";
    check(message === prompt, "model_task", seq);
    return "meta";
  }
  if (key === "engineer" && message !== "Record no survivor") {
    check(message === "Propose regression test", "model_task", seq);
    return "tirion";
  }
}
type Open = { start: Event; claim: Claim };
type HeldRequest = {
  slot: number;
  provider: Charge;
  startedSeq: number;
  scanSeq?: number;
};
type PendingKey = "planner" | "investigator" | "engineer";
type OfflineRead = { slot: number; key: PendingKey; scanSeq: number };
// With no survivor the engineer records a local result, without checking
// the fork or reserving a call. This receipt is known even for blocked slots.
function noSurvivor(e: Event) {
  return e.resultRef === fingerprint({ content: "NONE", usage: e.usage ?? {} });
}
export type Job = {
  slot: number;
  start: number;
  end: number;
  outcome: Event["outcome"];
};

export function attempts(db: Database, status: ProjectInput["status"]) {
  const { shiftId, plan, totals, deadline, schedule } = status;
  db.exec(ledgerSql);
  const ledger = new Ledger(db);
  ledger.configure(shiftId, {
    requests: plan.requestLimit,
    tokens: plan.tokenLimit,
    prs: 0,
  });
  const receipts = new Map<string, Event>();
  const signals = new Map<string, string>();
  const jobs: Job[] = [];
  let active: Open | undefined;
  let heldRequest: HeldRequest | undefined;
  let offlineRead: OfflineRead | undefined;
  const boundary = () => offlineRead ?? heldRequest;
  let generation = 0,
    retries = 0,
    reused = 0,
    abandoned = 0,
    inconclusive = 0;
  let previous: Event | undefined;
  const outcomes = { succeeded: 0, failed: 0, rejected: 0 };
  const blocks = { baseline: 0, model: 0, worker: 0, uncertain: 0, offline: 0 };

  // The report lists only the first ten blockers. Match every settlement
  // against the last completed attempt, including after a cached rejection.
  function block({ slot, message, seq }: Event) {
    const last = previous?.slot === slot ? previous : undefined;
    const stop = boundary();
    if (stop?.slot === slot) {
      check(stop.scanSeq === seq - 1, "hold_marker", seq);
      blocks[offlineRead ? "offline" : "uncertain"]++;
    } else if (last?.outcome === "rejected") {
      check(message === "Study blocked (model)", "block_reason", seq);
      blocks.model++;
    } else if (message === "Study blocked (baseline)") {
      check(
        last?.jobId === slot + ".baseline" &&
          (last.outcome === "succeeded" ||
            (stop?.scanSeq && last.outcome === "failed" && last.attempt === 3)),
        "block_reason",
        seq,
      );
      blocks.baseline++;
    } else {
      check(message === "Study blocked (worker)", "block_reason", seq);
      blocks.worker++;
    }
  }

  function released(start: Event) {
    const intent = ledger.intent(shiftId, start.jobId);
    if (intent?.state !== "held") return;
    const { charge } = intent;
    check(
      !boundary() && (charge === "meta" || charge === "tirion"),
      "held_request",
      start.seq,
    );
    heldRequest = { slot: start.slot, provider: charge, startedSeq: start.seq };
  }
  function recover(at: number) {
    ledger.recover(shiftId, at);
    if (active) {
      released(active.start);
      abandoned++;
    }
    active = undefined;
  }
  function record(e: Event, now: number, running: boolean, checkpoint = 0) {
    const {
      slot,
      jobId,
      role,
      outcome,
      resultRef,
      message,
      inputDigest,
      attempt,
      usage,
      durationMs,
      seq,
    } = e;
    const [index, key, ...extra] = jobId.split(".");
    check(index === String(slot) && !extra.length, "task", seq);
    if (outcome === "skipped") {
      const saved = receipts.get(jobId);
      check(
        !active &&
          saved &&
          saved.role === role &&
          message === "Reuse completed result" &&
          resultRef === saved.resultRef &&
          inputDigest === saved.inputDigest &&
          durationMs === undefined &&
          !usage,
        "cached_attempt",
        seq,
      );
      reused++;
      return;
    }
    const stop = boundary();
    if (stop) {
      const stage = localSteps[checkpoint];
      check(
        stop.scanSeq &&
          slot > stop.slot &&
          stage &&
          stage[0] === key &&
          stage[1] === role &&
          stage[2] === message,
        "local_task",
        seq,
      );
    } else {
      check(
        Object.hasOwn(transitions, key) && transitions[key][0] === role,
        "task",
        seq,
      );
    }
    const charge = provider(key, e);
    if (outcome === "started") {
      // These inputs are public even when a slot stops before publication.
      if (key === "baseline" || key === "signals" || (stop && key === "scan")) {
        const sessionId = fingerprint({
          shiftId,
          module: e.module,
          timezone: e.timezone,
        });
        const params =
          key === "scan"
            ? { module: e.module, focus: "calendar" }
            : { sessionId };
        checkInput(sessionInput(status, sessionId), key, e, params);
      }
      check(
        !active &&
          !resultRef &&
          !usage &&
          durationMs === undefined &&
          e.generation &&
          e.generation > generation,
        "dispatch",
        seq,
      );
      if (previous?.slot === slot && !stop) {
        const prior = previous.jobId.split(".")[1];
        check(
          previous.outcome === "failed"
            ? key === prior
            : previous.outcome === "succeeded" &&
                transitions[prior].slice(1).includes(key),
          "task_order",
          seq,
        );
      } else if (!stop) check(key === "baseline", "first_task", seq);
      if (key === "engineer") {
        const choice = receipts.get(slot + ".investigator");
        check(choice && noSurvivor(choice) === !charge, "engineer_charge", seq);
      }
      if (charge) {
        check(running && !ledger.heldModel(shiftId), "model_state", seq);
        const late = modelSkipReason(charge, {
          wallDeadlineMs: deadline,
          wallNowMs: now,
          monotonicDeadlineMs: deadline - now,
          monotonicNowMs: 0,
        });
        check(!late, "late_dispatch", seq);
      }
      const entry = ledger.begin({
        shiftId,
        jobId,
        now,
        deadline,
        digest: inputDigest,
        charge,
        maxTokens: charge ? modelReserve[charge] : 0,
      });
      check(
        entry.kind === "claimed" && entry.claim.attempt === attempt,
        "admission",
        seq,
      );
      generation = e.generation;
      if (attempt > 1) retries++;
      active = { start: e, claim: entry.claim };
      return;
    }
    check(active, "unpaired_attempt", seq);
    const { start, claim } = active;
    const time = Date.parse(start.at);
    check(
      start.jobId === jobId &&
        start.generation === e.generation &&
        start.attempt === attempt &&
        start.message === message &&
        start.inputDigest === inputDigest &&
        durationMs === now - time,
      "attempt_receipt",
      seq,
    );
    if (outcome === "failed" || outcome === "inconclusive") {
      check(
        !resultRef && !usage && (outcome === "inconclusive") === !!charge,
        "failed_attempt",
        seq,
      );
      ledger.fail(claim, now);
      released(start);
    } else {
      check(resultRef && (charge || !usage), "task_result", seq);
      // Ranked signals are fixed for each module, even if the slot that
      // first read them later stopped without a committed study.
      if (schedule && key === "signals") {
        check(
          !signals.has(e.module) || signals.get(e.module) === resultRef,
          "regional_signals",
          seq,
        );
        signals.set(e.module, resultRef);
      }
      if (outcome === "rejected") {
        check(charge && usage, "rejected_call", seq);
        const receipt = new AccountedRejection(charge, usage);
        check(
          fingerprint({
            kind: "rejected-model-response",
            provider: charge,
            usage: receipt.usage,
          }) === resultRef,
          "rejection_receipt",
          seq,
        );
      }
      ledger.finish(claim, now, resultRef, usage);
      receipts.set(jobId, e);
    }
    if (outcome === "inconclusive") inconclusive++;
    else {
      outcomes[outcome]++;
      jobs.push({ slot, start: time, end: now, outcome });
    }
    previous = e;
    active = undefined;
  }
  return {
    record,
    recover,
    block,
    receipts,
    enterScan({ seq, slot }: Event) {
      check(
        !active &&
          heldRequest?.slot === slot &&
          !heldRequest.scanSeq &&
          ledger.heldModel(shiftId),
        "hold_marker",
        seq,
      );
      heldRequest.scanSeq = seq;
    },
    enterOffline({ seq, slot }: Event, key: PendingKey) {
      const charge = key === "engineer" ? "tirion" : "meta";
      check(
        !active &&
          !boundary() &&
          !ledger.intent(shiftId, slot + "." + key) &&
          ledger.canReserveModel(shiftId, charge, modelReserve[charge]),
        "offline_marker",
        seq,
      );
      offlineRead = { slot, key, scanSeq: seq };
    },
    get scanSeq() {
      return boundary()?.scanSeq;
    },
    localCheckpoint({ slot, seq }: Event, index: number) {
      const key = localSteps[index - 1]?.[0];
      const jobId = slot + "." + key;
      check(
        !active &&
          key &&
          (receipts.get(jobId)?.outcome === "succeeded" ||
            ((key === "control" || key === "survivor") &&
              !ledger.intent(shiftId, jobId))),
        "local_receipt",
        seq,
      );
      return index === localSteps.length;
    },
    get idle() {
      return !active;
    },
    heartbeat(at: number) {
      if (active && !ledger.heartbeat(active.claim, at)) recover(at);
    },
    pending(slot: number): PendingKey | undefined {
      if (
        boundary() ||
        active ||
        previous?.slot !== slot ||
        previous.outcome !== "succeeded"
      )
        return;
      const key = previous.jobId.split(".")[1];
      if (key === "signals") return "planner";
      if (key === "scan") return "investigator";
      if (key === "investigator" && !noSurvivor(previous)) return "engineer";
    },
    finish(at: number) {
      // Engine.finish releases any outstanding claim. A start without its
      // terminal receipt has no measured duration and contributes no result.
      const start = active?.start;
      recover(at);
      check(same(ledger.totals(shiftId), totals), "ledger");
      return {
        jobs,
        retries,
        ...(start && {
          unfinished: {
            jobId: start.jobId,
            slot: start.slot,
            startedSeq: start.seq,
            startedAt: start.at,
          },
        }),
        reused,
        abandoned,
        inconclusive,
        outcomes,
        blocks,
        heldRequest,
        offlineRead,
      };
    },
  };
}
