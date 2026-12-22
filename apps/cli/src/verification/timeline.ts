import { Database } from "bun:sqlite";
import {
  fingerprint,
  forkBase,
  workAt,
} from "../../../../packages/contracts/src";
import { validForkRetryDelay } from "../../../../packages/contracts/src/fork-retry";
import { modelSkipReason } from "../../../../packages/contracts/src/model-window";
import {
  timeline,
  type TimelineEvent as Event,
} from "../../../../packages/contracts/src/timeline";
import {
  advance,
  initial,
  isFinal,
  type State,
  type Transition,
} from "../../../../packages/storage/src/shifts/lifecycle";
import { scheduledWork } from "../../../../packages/storage/src/shifts/schedule";
import { trackActivity } from "../../../runner/src/report/activity";
import type { ProjectInput } from "../../../runner/src/report/schema";
import { check } from "./archive";
import { attempts } from "./attempts";
import { sessionInput } from "./receipts";
import { timing } from "./timing";

type Status = ProjectInput["status"] & {
  ended: number;
  reason: NonNullable<ProjectInput["status"]["reason"]>;
};
type Stamp = Pick<Event, "seq" | "at">;
type Cleanup = {
  pending: Stamp;
  reclaimed?: Stamp & { count: number };
  verified?: Stamp;
};

function reclaimed(message: string) {
  const match = /^Reclaimed ([1-9]\d*) worker containers?$/.exec(message);
  if (!match) return;
  const count = Number(match[1]);
  if (Number.isSafeInteger(count) && message.endsWith("s") === (count !== 1))
    return count;
}
type Guard = {
  seq: number;
  slot: number;
  provider: string;
  remainingMs: number;
  wallClockConfirmed: boolean;
};

type RetryPolicy = "legacy" | "current";
function retryPolicy({ message, attempt }: Event): RetryPolicy | undefined {
  const match = /^Retrying fork read after ([1-9][0-9]*) ms$/.exec(message);
  if (!match) return;
  const delay = Number(match[1]);
  if ((attempt === 2 && delay === 300) || (attempt === 3 && delay === 1000))
    return "legacy";
  if (validForkRetryDelay(attempt, delay)) return "current";
}

function notices(s: Status, tasks: ReturnType<typeof attempts>) {
  let guard: Guard | null = null;
  let marker: { at: number; kind: "hold" | "offline" } | undefined;
  let forkRetries = 0,
    earlyDrainMs = 0;
  const retries = new Map<string, { attempt: number; policy: RetryPolicy }>();
  const group = (e: Event, key: string) =>
    [e.generation, e.slot, key].join(".");
  function record(e: Event, at: number, state: State) {
    const { slot, seq, jobId, attempt, outcome, message } = e;
    const drain =
      e.kind === "state" &&
      message === "Shift draining (deadline)" &&
      jobId === "shift";
    if (guard && seq === guard.seq + 1)
      check(drain && slot === guard.slot, "guard_drain", seq);
    if (drain && !guard) earlyDrainMs = Math.max(0, s.deadline - at);
    // A switch and its blocked scope are a single transaction.
    if (marker && tasks.scanSeq === seq - 1) {
      const reason = marker.kind === "offline" ? "offline" : "uncertain";
      check(
        at === marker.at &&
          e.kind === "scope" &&
          outcome === "inconclusive" &&
          !e.resultRef &&
          message === "Study blocked (" + reason + ")",
        marker.kind + "_settlement",
        seq,
      );
    }
    if (e.kind !== "state" || jobId === "shift") return false;
    const key = tasks.pending(slot);
    const offline = jobId === slot + ".offline";
    if (offline || jobId === slot + ".hold") {
      const { plan } = s;
      const kind = offline ? "offline" : "hold";
      check(
        (state === "running" || state === "pausing") &&
          at < s.deadline &&
          plan.mode === "shift" &&
          plan.output === "local" &&
          plan.target.baseSha === forkBase &&
          s.schedule &&
          outcome === "inconclusive" &&
          attempt === 1,
        kind + "_marker",
        seq,
      );
      if (offline) {
        const last = key && retries.get(group(e, key));
        check(
          plan.onForkUnavailable === "scan" &&
            key &&
            last?.policy === "current" &&
            last.attempt === 3 &&
            message === "Fork read unavailable, further requests disabled",
          "offline_marker",
          seq,
        );
        tasks.enterOffline(e, key);
      } else {
        check(
          plan.onUncertainModel === "scan" &&
            message === "Model charge uncertain, further requests disabled",
          "hold_marker",
          seq,
        );
        tasks.enterScan(e);
      }
      marker = { at, kind };
      return true;
    }
    check(state === "running" && key && at < s.deadline, "notice_context", seq);
    if (outcome === "skipped") {
      const provider = key === "engineer" ? "tirion" : "meta";
      const wall = {
        wallDeadlineMs: s.deadline,
        wallNowMs: at,
        monotonicNowMs: 0,
      };
      const remainingMs = s.deadline - at;
      // The exported wall clock can confirm the cutoff, but the runner also
      // uses an independent monotonic deadline that is absent from the log.
      check(
        !guard &&
          s.reason === "deadline" &&
          attempt === 1 &&
          jobId === slot + ".deadline." + provider &&
          message ===
            modelSkipReason(provider, { ...wall, monotonicDeadlineMs: 0 }),
        "model_guard",
        seq,
      );
      guard = {
        seq,
        slot,
        provider,
        remainingMs,
        wallClockConfirmed: !!modelSkipReason(provider, {
          ...wall,
          monotonicDeadlineMs: remainingMs,
        }),
      };
    } else {
      const attemptGroup = group(e, key);
      const previous = retries.get(attemptGroup);
      const policy = retryPolicy(e);
      check(
        outcome === "started" &&
          attempt === (previous?.attempt ?? 1) + 1 &&
          jobId === slot + ".fork." + key + "." + attempt &&
          policy &&
          (!previous || policy === previous.policy),
        "fork_retry",
        seq,
      );
      retries.set(attemptGroup, { attempt, policy });
      forkRetries++;
    }
    return true;
  }
  return { record, finish: () => ({ guard, forkRetries, earlyDrainMs }) };
}

export function inspect(s: Status, lines: Iterable<unknown>) {
  using db = new Database(":memory:", { strict: true });
  const tasks = attempts(db, s);
  const activity = trackActivity(s);
  const work = timing(s.created, Math.min(s.ended, s.deadline));
  const notes = notices(s, tasks);
  let terminalSeq: number | undefined;
  let cleanup: Cleanup | undefined;
  let phase = initial,
    revision = 1,
    epoch = 1,
    settled = 0,
    checkpoint = 0,
    finished = false,
    ranked = false;
  function move(action: Transition) {
    phase = advance(phase, action, {
      accepted: s.accepted,
      blocked: s.blocked,
    });
    revision++;
    if (action === "resume" || action === "restart") epoch++;
  }
  const commands = new Map<string, Transition>([
    ["Pause requested", "pause"],
    ["Resume requested", "resume"],
    ["End requested", "end"],
  ]);
  const states = new Map<string, Transition>([
    ["Shift running", "prepared"],
    ["Shift paused", "boundary"],
  ]);
  // Control.act records a user stop as a command. Accepting an equivalent
  // state row would remove that intervention from the runtime calculation.
  if (s.reason !== "user")
    states.set("Shift draining (" + s.reason + ")", s.reason);
  // The pending receipt is in the same transaction as the failed verdict.
  // A later boot can reclaim workers before recording its confirmation.
  function afterClose({ kind, message, outcome, seq, at }: Event) {
    check(
      s.state === "failed" && kind === "recovery" && !cleanup?.verified,
      "post_stop",
      seq,
    );
    if (!cleanup) {
      check(
        terminalSeq === seq - 1 &&
          outcome === "failed" &&
          message === "Worker cleanup pending",
        "post_stop",
        seq,
      );
      cleanup = { pending: { seq, at } };
      return;
    }
    check(outcome === "succeeded", "post_stop", seq);
    if (message === "Cleanup verified after restart") {
      cleanup.verified = { seq, at };
      return;
    }
    const count = reclaimed(message);
    check(count && !cleanup.reclaimed, "post_stop", seq);
    cleanup.reclaimed = { seq, at, count };
  }
  function control(e: Event, at: number) {
    const { kind, message, outcome, seq } = e;
    check(e.jobId === "shift", "controller_job", seq);
    if (isFinal(phase.state)) return afterClose(e);
    if (seq === 1)
      return check(
        kind === "command" &&
          message === "Shift requested" &&
          outcome === "started",
        "launch_event",
        seq,
      );
    if (kind === "interruption")
      return check(
        message === "Observation gap" && outcome === "inconclusive",
        "interruption",
        seq,
      );
    if (kind === "state") {
      if (
        message === "Incompatible checkpoint, shift paused" &&
        outcome === "inconclusive"
      )
        return move("incompatible");
      if (message === "Shift " + s.state + " (" + s.reason + ")") {
        check(
          at === s.ended &&
            outcome === (s.state === "failed" ? "failed" : "succeeded"),
          "terminal_event",
          seq,
        );
        terminalSeq = seq;
        return move("finish");
      }
    }
    check(outcome === "succeeded", "control_outcome", seq);
    switch (kind) {
      case "heartbeat":
        check(
          at < s.deadline &&
            phase.desired !== "end" &&
            message === "Controller " + phase.state,
          "heartbeat",
          seq,
        );
        return tasks.heartbeat(at);
      case "recovery":
        // The original recovery fixture still pluralized a count of one.
        if (reclaimed(message) || message === "Reclaimed 1 worker containers")
          return;
        tasks.recover(at);
        move("restart");
        return check(
          message ===
            "Controller restarted, " +
              phase.state +
              (phase.reason ? " (" + phase.reason + ")" : ""),
          "restart",
          seq,
        );
      case "command":
      case "state": {
        const action = (kind === "state" ? states : commands).get(message);
        check(action, "transition", seq);
        return move(action);
      }
      default:
        check(false, "local_events", seq);
    }
  }
  function rank(e: Event, at: number) {
    check(
      !ranked &&
        s.schedule &&
        !e.slot &&
        at < s.deadline &&
        ["preparing", "recovering"].includes(phase.state),
      "schedule",
      e.seq,
    );
    check(
      e.role === "planner" &&
        e.outcome === "succeeded" &&
        e.resultRef === s.schedule.ref &&
        e.message ===
          "Ranked " + s.schedule.order.length + " modules for this shift" &&
        e.generation === epoch &&
        e.attempt === 1 &&
        e.inputDigest === s.digest,
      "schedule_receipt",
      e.seq,
    );
    ranked = true;
  }

  function journal(e: Event) {
    const { slot, module, timezone, message, outcome, seq } = e;
    const session = fingerprint({ shiftId: s.shiftId, module, timezone });
    checkpoint++;
    check(
      !finished &&
        e.generation === epoch &&
        e.jobId === slot + (tasks.scanSeq ? ".local" : ".omega") &&
        e.inputDigest === sessionInput(s, session) &&
        e.checkpoint === checkpoint,
      "checkpoint",
      seq,
    );
    if (tasks.scanSeq) {
      check(
        outcome === "succeeded" &&
          message === "Omega local scan step " + checkpoint,
        "local_checkpoint",
        seq,
      );
      finished = tasks.localCheckpoint(e, checkpoint);
      return;
    }
    if (message === "Omega failed")
      return check(outcome === "failed", "failed_checkpoint", seq);
    finished = message === "Omega finished";
    check(
      outcome === "succeeded" &&
        (finished || /^Omega step [0-9]+$/.test(message)),
      "checkpoint_phase",
      seq,
    );
    if (finished)
      check(
        tasks.receipts.get(slot + ".publish")?.outcome === "succeeded",
        "checkpoint_publish",
        seq,
      );
  }

  function settle(e: Event, at: number) {
    const { slot, resultRef, seq } = e;
    check(
      tasks.idle &&
        at < s.deadline &&
        e.generation === epoch &&
        e.jobId === slot + ".scope",
      "settlement",
      seq,
    );
    if (resultRef) {
      const published = tasks.receipts.get(slot + ".publish");
      check(
        finished &&
          published?.resultRef === resultRef &&
          published.outcome === "succeeded",
        "study_receipt",
        seq,
      );
    } else tasks.block(e);
    settled++;
    revision++;
    epoch++;
    if (slot < s.slot) checkpoint = 0;
    finished = false;
  }

  for (const line of lines) {
    const e = timeline.parse(line);
    const { seq, slot, kind, jobId, attempt, generation } = e;
    const at = Date.parse(e.at);
    activity.append(e, s.ended);
    const schedule = kind === "step" && jobId === "schedule";
    if (schedule) rank(e, at);
    const item = ranked ? scheduledWork(s, slot) : workAt(s.plan, slot);
    check(
      e.at === new Date(at).toISOString() &&
        e.module === item.module &&
        e.timezone === item.timezone &&
        slot === Math.min(settled, s.slot),
      "event_scope",
      seq,
    );
    check(
      (kind === "checkpoint") === (e.checkpoint !== undefined) &&
        (kind === "interruption") === (e.gapMs !== undefined) &&
        ((kind === "step" && !schedule) ||
          (!e.usage && e.durationMs === undefined)),
      "event_fields",
      seq,
    );
    if (!isFinal(phase.state)) {
      check(at <= s.ended, "event_time", seq);
      work.observe(e, at);
    }
    // Inspect every row. A deadline skip and its drain are one transaction.
    const running = phase.state === "running";
    const notice = notes.record(e, at, phase.state);
    if (schedule) continue;
    // The end command commits before aborting the tool. Only its failed
    // receipt can still settle. record() binds it to the existing live claim.
    const cancelled =
      phase.state === "draining" &&
      kind === "step" &&
      (e.outcome === "failed" || e.outcome === "inconclusive");
    if (kind === "step" || kind === "scope" || kind === "checkpoint")
      check(
        (running || phase.state === "pausing" || cancelled) &&
          (s.plan.mode === "trial" || ranked) &&
          slot === settled,
        "workflow_state",
        seq,
      );
    if (kind === "step") {
      if (e.outcome === "skipped")
        check(generation === epoch && attempt === 1, "cache_epoch", seq);
      check(
        at < s.deadline && (!finished || e.outcome === "skipped"),
        "task_window",
        seq,
      );
      tasks.record(e, at, running, checkpoint);
      continue;
    }
    check(
      e.role === "controller" &&
        (!e.resultRef || kind === "scope") &&
        (notice || attempt === 1),
      "controller",
      seq,
    );
    if (kind === "checkpoint") {
      journal(e);
      continue;
    }
    check(e.inputDigest === s.digest, "plan_pin", seq);
    if (kind === "scope") {
      settle(e, at);
      continue;
    }
    if (!notice) control(e, at);
    check(generation === epoch, "controller_epoch", seq);
  }
  check(
    terminalSeq &&
      (cleanup ? "failed" : phase.state) === s.state &&
      phase.reason === s.reason &&
      s.revision === revision &&
      s.epoch === epoch &&
      s.checkpoint === checkpoint &&
      ranked === !!s.schedule &&
      (!settled || s.plan.mode === "trial" || ranked) &&
      (s.reason !== "scope" || settled === s.planned),
    "terminal_status",
  );
  const { jobs, ...attemptCounts } = tasks.finish(s.ended);
  return {
    terminalSeq,
    cleanup,
    activity: activity.finish(s),
    receipts: tasks.receipts,
    work: { ...work.finish(jobs), ...attemptCounts, ...notes.finish() },
  };
}
