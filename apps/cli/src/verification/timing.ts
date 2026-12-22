import type { TimelineEvent as Event } from "../../../../packages/contracts/src/timeline";
import type { Job } from "./attempts";
import { check } from "./archive";

// Same observation interval as Control.pulse. Keep handoffs separate from timed work.
const observationMs = 30_000;
export function timing(created: number, until: number) {
  const cuts: { start: number; end: number }[] = [];
  let pulse = created,
    heartbeats = 0,
    firstHeartbeat = 0,
    lastHeartbeat = 0,
    maxHeartbeatGapMs = 0,
    uncertainMs = 0,
    maxControllerGapMs = 0;
  let paused: number | undefined;
  let gap: Event | undefined;
  function observe(e: Event, at: number) {
    const { kind, jobId, message } = e;
    const restart =
      kind === "recovery" && message.startsWith("Controller restarted, ");
    // Control.restart writes a gap and the restart atomically. A clock
    // or deadline drain can be committed between them at the same instant.
    const followsGap = gap?.seq === e.seq - 1 && gap.at === e.at;
    if (restart) check(followsGap, "restart_gap", e.seq);
    if (
      kind === "interruption" ||
      (followsGap &&
        gap?.kind === "interruption" &&
        kind === "state" &&
        (message === "Shift draining (deadline)" ||
          message === "Shift draining (clock)"))
    )
      gap = e;
    if (kind === "interruption") {
      check(e.gapMs === at - pulse, "interruption_duration", e.seq);
      cuts.push({ start: pulse, end: at });
    }
    // Elapsed time until the local error is known. A missing provider
    // receipt cannot turn that interval into either work or a handoff.
    if (kind === "step" && e.outcome === "inconclusive" && e.durationMs) {
      uncertainMs += e.durationMs;
      cuts.push({ start: at - e.durationMs, end: at });
    }
    // Preserve the raw spacing even across pauses or unresolved requests.
    if (kind === "heartbeat") {
      if (!heartbeats) firstHeartbeat = at;
      else maxHeartbeatGapMs = Math.max(maxHeartbeatGapMs, at - lastHeartbeat);
      lastHeartbeat = at;
      heartbeats++;
    }
    if (
      restart ||
      kind === "heartbeat" ||
      kind === "command" ||
      kind === "scope" ||
      (kind === "state" && jobId === "shift")
    ) {
      if (paused === undefined) {
        maxControllerGapMs = Math.max(maxControllerGapMs, at - pulse);
        if (at - pulse >= observationMs) cuts.push({ start: pulse, end: at });
      }
      pulse = at;
    }
    if (
      restart ||
      (kind === "command" && e.seq > 1) ||
      (kind === "state" && message.endsWith("paused"))
    ) {
      cuts.push({ start: paused ?? at, end: at });
      paused =
        message === "Resume requested" ||
        message === "Controller restarted, recovering" ||
        message === "Controller restarted, preparing"
          ? undefined
          : at;
    }
  }
  function finish(jobs: Job[]) {
    let first: number | undefined, last: number | undefined;
    let lastSlot = -1;
    let busyMs = 0,
      failedMs = 0,
      rejectedMs = 0,
      handoffMs = 0,
      longestWorkMs = 0,
      busyInLongestMs = 0;
    let index = 0;
    // Sorted jobs never overlap. Sweep the uncovered regions once, clipping
    // work to the recorded deadline and splitting even at zero-width restarts.
    function region(left: number, right: number) {
      if (left >= right) return;
      let start: number | undefined,
        busy = 0;
      while (index < jobs.length && jobs[index].start < right) {
        const job = jobs[index];
        const a = Math.max(left, job.start),
          b = Math.min(right, job.end);
        if (b > a) {
          first ??= a;
          if (
            start === undefined ||
            last === undefined ||
            job.slot > lastSlot + 1 ||
            a - last >= observationMs
          ) {
            start = a;
            busy = 0;
          } else handoffMs += a - last;
          busy += b - a;
          busyMs += b - a;
          if (job.outcome === "failed") failedMs += b - a;
          if (job.outcome === "rejected") rejectedMs += b - a;
          if (
            b - start > longestWorkMs ||
            (b - start === longestWorkMs && busy > busyInLongestMs)
          ) {
            longestWorkMs = b - start;
            busyInLongestMs = busy;
          }
          last = b;
          lastSlot = job.slot;
        }
        if (job.end > right) break;
        index++;
      }
    }
    let cursor = created;
    if (paused !== undefined) cuts.push({ start: paused, end: until });
    for (const cut of cuts.sort((a, b) => a.start - b.start)) {
      region(cursor, Math.min(cut.start, until));
      cursor = Math.max(cursor, cut.end);
    }
    region(cursor, until);
    const spanMs = first === undefined || last === undefined ? 0 : last - first;
    return {
      first: first === undefined ? null : new Date(first).toISOString(),
      last: last === undefined ? null : new Date(last).toISOString(),
      heartbeats,
      heartbeatSpanMs: heartbeats < 2 ? null : lastHeartbeat - firstHeartbeat,
      maxHeartbeatGapMs: heartbeats < 2 ? null : maxHeartbeatGapMs,
      maxControllerGapMs,
      observationMs,
      spanMs,
      busyMs,
      uncertainMs,
      failedMs,
      rejectedMs,
      handoffMs,
      internalGapMs: spanMs - busyMs - handoffMs,
      longestWorkMs,
      busyInLongestMs,
    };
  }
  return { observe, finish };
}
