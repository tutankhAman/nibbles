import { fingerprint } from "../../../../packages/contracts/src";
import {
  timeline,
  type TimelineEvent,
} from "../../../../packages/contracts/src/timeline";
import type { ProjectInput, Report } from "./schema";

type Runtime = Report["runtime"];
type Pricing = Report["pricing"];
type Activity = {
  runtime: Runtime;
  pricing: Pricing;
  scopes: Map<number, TimelineEvent>;
  publications: Map<string, TimelineEvent>;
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
    costs.pricedRequests <= totals.requests &&
      costs.coveredRequests <= totals.requests,
    "usage counts exceed settled requests",
  );

  return {
    pricedRequests: costs.pricedRequests,
    coveredRequests: costs.coveredRequests,
    unpricedRequests: totals.requests - costs.pricedRequests,
  };
}

type Break = Runtime["breaks"][number];
function trackTime(created: number, upper: number) {
  const runtime: Runtime = {
    elapsedMs: upper - created,
    longestMs: 0,
    gapMs: 0,
    interruptions: 0,
    interventions: 0,
    recoveries: 0,
    breaks: [],
  };
  let start = created,
    active = true;
  function cut(end: number) {
    if (active) runtime.longestMs = Math.max(runtime.longestMs, end - start);
    start = end;
  }
  function record(event: Break) {
    if (runtime.breaks.length < MAX_BREAKS) runtime.breaks.push(event);
  }
  function gap(event: TimelineEvent, at: number, ms: number) {
    requireValid(ms >= 0 && ms <= at - created, "invalid observation gap");
    // The missed heartbeat may precede the latest completed step.
    cut(at - ms);
    start = at;
    runtime.interruptions++;
    runtime.gapMs += ms;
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
    if (time > upper) return;
    const { seq, kind, at, message } = event;
    if (kind === "interruption") return gap(event, time, event.gapMs ?? -1);
    if (time - previous >= MAX_OBSERVATION_MS)
      gap(event, time, time - previous);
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
    } else return;
    record({ seq, kind, at, message });
  }
  return {
    observe,
    finish() {
      cut(upper);
      return runtime;
    },
  };
}

export function inspectActivity({
  status,
  events,
}: Pick<ProjectInput, "status" | "events">): Activity {
  const { shiftId, created, updated, ended, totals } = status;
  const latest = timeline.parse(status.latest);
  const upper = ended ?? Math.max(updated, eventTime(latest));
  requireValid(
    Number.isSafeInteger(upper) && upper >= created,
    "invalid runtime bounds",
  );
  const clock = trackTime(created, upper);
  const costs = newCosts();
  const scopes = new Map<number, TimelineEvent>();
  const publications = new Map<string, TimelineEvent>();
  let previous = created;
  let last: TimelineEvent | undefined;
  for (const raw of events) {
    const event = timeline.parse(raw);
    const at = eventTime(event);
    requireValid(
      event.shiftId === shiftId &&
        event.seq === (last?.seq ?? 0) + 1 &&
        event.seq <= latest.seq,
      "invalid timeline sequence",
    );
    requireValid(at >= previous, "timestamps moved backwards");
    if (!last)
      requireValid(
        at === created &&
          event.kind === "command" &&
          event.message === "Shift requested",
        "missing launch",
      );
    if (event.kind === "scope") {
      requireValid(
        at <= upper && !scopes.has(event.slot),
        "invalid scope settlement",
      );
      scopes.set(event.slot, event);
    }
    if (
      event.kind === "publication" &&
      event.jobId.startsWith(event.slot + ".draft.")
    )
      publications.set(event.jobId, event);
    recordCosts(costs, event);
    clock.observe(event, at, previous);
    previous = at;
    last = event;
  }
  requireValid(
    !!last && fingerprint(last) === fingerprint(latest),
    "incomplete timeline",
  );
  return {
    runtime: clock.finish(),
    pricing: inspectPricing(costs, totals),
    scopes,
    publications,
  };
}
