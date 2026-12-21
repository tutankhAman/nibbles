import { fingerprint } from "../../../../packages/contracts/src";
import {
  timeline,
  type TimelineEvent,
} from "../../../../packages/contracts/src/timeline";
import type { ProjectInput, Report } from "./schema";

type Runtime = Report["runtime"];
type Pricing = Report["pricing"];
export type RecordedEvent = {
  event: TimelineEvent;
  previous: number;
  earliest: number;
};
type Activity = {
  runtime: Runtime;
  pricing: Pricing;
  scopes: Map<number, RecordedEvent>;
  publications: Map<string, RecordedEvent>;
};

const MAX_OBSERVATION_MS = 30_000;
const MAX_BREAKS = 10;

function requireValid(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(`Invalid activity: ${message}`);
}

function eventTime(event: TimelineEvent): number {
  const at = Date.parse(event.at);
  requireValid(Number.isSafeInteger(at), "invalid event timestamp");
  return at;
}

function newCosts() {
  return {
    receipts: 0,
    pricedRequests: 0,
    coveredRequests: 0,
    estimatedUsdMicros: 0,
    coveredUsdMicros: 0,
  };
}

function recordCosts(costs: ReturnType<typeof newCosts>, event: TimelineEvent) {
  if (
    event.kind !== "step" ||
    (event.outcome !== "succeeded" && event.outcome !== "rejected") ||
    !event.usage
  ) {
    return;
  }

  costs.receipts++;
  const { estimatedUsdMicros, coveredUsdMicros } = event.usage;

  if (estimatedUsdMicros != null) {
    costs.pricedRequests++;
    costs.estimatedUsdMicros += estimatedUsdMicros;
  }

  if (coveredUsdMicros != null) {
    costs.coveredRequests++;
    costs.coveredUsdMicros += coveredUsdMicros;
  }
}

function inspectPricing(
  costs: ReturnType<typeof newCosts>,
  totals: ProjectInput["status"]["totals"],
): Pricing {
  requireValid(
    costs.estimatedUsdMicros === totals.estimatedUsdMicros &&
      costs.coveredUsdMicros === totals.coveredUsdMicros,
    "usage costs disagree with ledger totals",
  );
  requireValid(
    costs.receipts <= totals.requests,
    "usage counts exceed settled requests",
  );

  return {
    pricedRequests: costs.pricedRequests,
    coveredRequests: costs.coveredRequests,
    unpricedRequests: totals.requests - costs.pricedRequests,
  };
}

type Break = Runtime["breaks"][number];

function trackTime(created: number) {
  const runtime: Runtime = {
    elapsedMs: 0,
    longestMs: 0,
    gapMs: 0,
    interruptions: 0,
    interventions: 0,
    recoveries: 0,
    breaks: [],
  };

  // Cuts are chronological by end time, even when gaps reach backwards.
  // A zero-width cut splits an interval without adding gap time.
  const cuts: { start: number; end: number; active: boolean }[] = [];
  let active = true;

  function cut(start: number, end: number = start) {
    cuts.push({ start, end, active });
  }

  function record(event: Break) {
    if (runtime.breaks.length < MAX_BREAKS) runtime.breaks.push(event);
  }

  function gap(event: TimelineEvent, at: number, ms: number) {
    requireValid(ms >= 0 && ms <= at - created, "invalid observation gap");

    cut(at - ms, at);
    runtime.interruptions++;
    record({
      seq: event.seq,
      at: event.at,
      kind: "interruption",
      message:
        event.kind === "interruption"
          ? event.message
          : "No events in preceding interval",
      gapMs: ms,
    });
  }

  function observe(event: TimelineEvent, time: number, previous: number) {
    const { seq, kind, at, message } = event;

    if (kind === "interruption") {
      return gap(event, time, event.gapMs ?? -1);
    }

    // Check the preceding interval before applying this event's transition.
    // In particular, a resume must not turn a user pause into silence.
    if (active && time - previous >= MAX_OBSERVATION_MS) {
      gap(event, time, time - previous);
    }

    if (kind === "command" && seq > 1) {
      cut(time);
      active = message === "Resume requested";
      runtime.interventions++;
    } else if (
      kind === "recovery" &&
      message.startsWith("Controller restarted, ")
    ) {
      cut(time);
      active =
        message === "Controller restarted, recovering" ||
        message === "Controller restarted, preparing";
      runtime.recoveries++;
    } else if (kind === "state" && message.endsWith("paused")) {
      if (!active) return;
      cut(time);
      active = false;
    } else {
      return;
    }

    record({ seq, kind, at, message });
  }

  function finish(upper: number): Runtime {
    let right = upper;
    let gapRight = upper;
    let running = active;
    let longestMs = 0;
    let gapMs = 0;
    let interruptions = runtime.interruptions;

    // Sweep backwards so later gaps can cover earlier cuts and activity.
    for (let i = cuts.length - 1; i >= 0; i--) {
      const cut = cuts[i];

      if (running && cut.end < right) {
        longestMs = Math.max(longestMs, right - cut.end);
      }

      if (cut.start < cut.end) {
        // Inferred silence can overlap the subsequent heartbeat gap.
        // Keep both records, but count their shared interval only once.
        if (cut.end > gapRight) interruptions--;
        gapMs += Math.max(0, Math.min(cut.end, gapRight) - cut.start);
        gapRight = Math.min(gapRight, cut.start);
      }

      right = Math.min(right, cut.start);
      running = cut.active;
    }

    if (running) longestMs = Math.max(longestMs, right - created);

    return {
      ...runtime,
      elapsedMs: upper - created,
      gapMs,
      longestMs,
      interruptions,
      breaks: [...runtime.breaks],
    };
  }

  return { observe, finish };
}

export function trackActivity({ shiftId, created }: ProjectInput["status"]) {
  const clock = trackTime(created);
  const costs = newCosts();
  const scopes: Activity["scopes"] = new Map();
  const publications: Activity["publications"] = new Map();
  let previous = created;
  let earliest = created;
  let state: { at: number; previous: number } | undefined;
  let last: TimelineEvent | undefined;

  function append(event: TimelineEvent, ended: number | null) {
    const at = eventTime(event);
    requireValid(
      event.shiftId === shiftId && event.seq === (last?.seq ?? 0) + 1,
      "invalid timeline sequence",
    );
    requireValid(at >= previous, "timestamps moved backwards");
    // A final transition records ended and emits a state event atomically.
    // Its timestamp can be clamped by the previous event. Later publisher
    // reconciliations can advance the cursor but cannot extend the shift.
    if (event.kind === "state") state = { at, previous };
    if (!last)
      requireValid(
        at === created &&
          event.kind === "command" &&
          event.message === "Shift requested",
        "missing launch",
      );
    if (event.kind === "scope") {
      requireValid(
        (ended === null || at <= ended || at === previous) &&
          !scopes.has(event.slot),
        "invalid scope settlement",
      );
      scopes.set(event.slot, { event, previous, earliest });
    }
    if (
      event.kind === "publication" &&
      event.jobId.startsWith(event.slot + ".draft.")
    )
      publications.set(event.jobId, { event, previous, earliest });
    // Only a strictly advancing control timestamp reveals its raw clock
    // value. A timestamp tied with the preceding event can itself be clamped.
    if (
      at > previous &&
      ["state", "command", "heartbeat", "recovery", "scope"].includes(
        event.kind,
      )
    )
      earliest = at;
    recordCosts(costs, event);
    if (ended === null || at <= ended) clock.observe(event, at, previous);
    previous = at;
    last = event;
  }

  function finish(status: ProjectInput["status"]): Activity {
    const { updated, ended, totals } = status;
    const latest = timeline.parse(status.latest);
    const upper = ended ?? Math.max(updated, eventTime(latest));
    requireValid(
      status.shiftId === shiftId &&
        status.created === created &&
        Number.isSafeInteger(upper) &&
        upper >= created,
      "invalid runtime bounds",
    );
    requireValid(
      !!last && fingerprint(last) === fingerprint(latest),
      "incomplete timeline",
    );
    requireValid(
      ended === null
        ? previous === upper
        : !!state && state.at === Math.max(upper, state.previous),
      "unobserved runtime bound",
    );
    return {
      runtime: clock.finish(upper),
      pricing: inspectPricing(costs, totals),
      scopes: new Map(scopes),
      publications: new Map(publications),
    };
  }

  return {
    append,
    get cursor() {
      return last?.seq ?? 0;
    },
    finish,
  };
}

export function inspectActivity({
  status,
  events,
}: Pick<ProjectInput, "status" | "events">): Activity {
  const activity = trackActivity(status);
  for (const raw of events) activity.append(timeline.parse(raw), status.ended);
  return activity.finish(status);
}
