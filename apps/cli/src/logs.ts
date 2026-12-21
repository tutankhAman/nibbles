import { setTimeout as sleep } from "node:timers/promises";
import { canonicalJson } from "../../../packages/contracts/src";
import {
  timeline,
  type TimelineEvent,
} from "../../../packages/contracts/src/timeline";
import { reply, RunnerError } from "../../runner/src/rpc/protocol";
import { abortable, failure, parseShiftArgs, type ShiftIo } from "./read-shift";

export type LogRequest =
  | { op: "status"; shiftId: string }
  | { op: "events"; shiftId: string; after: number; limit: number };

const PAGE_SIZE = 300;
const POLL_MS = 500;
const MAX_POLL_MS = 4000;

type EventsRequest = Extract<LogRequest, { op: "events" }>;

function options(args: readonly string[]) {
  const { shiftId, rest, json } = parseShiftArgs(args, "logs");

  let follow = false;
  let after: number | undefined;

  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    if (flag === "--follow" && !follow) {
      follow = true;
    } else if (flag === "--after" && after === undefined) {
      const value = rest[++i];
      if (
        value === undefined ||
        !/^(?:0|[1-9]\d{0,15})$/.test(value) ||
        !Number.isSafeInteger(Number(value))
      )
        throw new RunnerError("invalid");
      after = Number(value);
    } else {
      throw new RunnerError("invalid");
    }
  }

  return { shiftId, json, follow, after: after ?? 0 };
}

function identical(a: TimelineEvent, b: TimelineEvent): boolean {
  return canonicalJson(a) === canonicalJson(b);
}

function checkStatus(
  request: Extract<LogRequest, { op: "status" }>,
  raw: unknown,
  cursor: number,
  previous: TimelineEvent | null,
) {
  const status = reply(request, raw);
  if (!status || !("latest" in status)) throw new RunnerError("failed");
  const latest = status.latest;
  // A restore can leave a saved cursor beyond the new end of the log.
  if (cursor > (latest?.seq ?? 0)) throw new RunnerError("failed");
  if (
    previous &&
    latest &&
    previous.seq === latest.seq &&
    !identical(previous, latest)
  )
    throw new RunnerError("failed");
  return status;
}

function parsePage(
  req: EventsRequest,
  raw: unknown,
  recent: Map<number, TimelineEvent>,
  latest: TimelineEvent,
): TimelineEvent[] {
  if (!Array.isArray(raw) || !raw.length || raw.length > PAGE_SIZE)
    throw new RunnerError("failed");

  const events: TimelineEvent[] = [];
  let prior = 0;
  for (const value of raw) {
    const event = timeline.parse(value);
    if (event.seq < prior) throw new RunnerError("failed");
    prior = event.seq;
    const seen = recent.get(event.seq);
    if (seen) {
      if (!identical(event, seen)) throw new RunnerError("failed");
      continue;
    }
    events.push(event);
    recent.set(event.seq, event);
    recent.delete(event.seq - PAGE_SIZE);
  }
  const last = events.at(-1);
  if (!last || (last.seq === latest.seq && !identical(last, latest)))
    throw new RunnerError("failed");

  // The wire contract still enforces shift ID, contiguous sequence and limit.
  reply(req, events);
  return events;
}

function human(event: TimelineEvent): string {
  const fields = [
    event.at,
    `#${event.seq}`,
    `${event.module} (${event.timezone})`,
    event.role,
    `job ${event.jobId}`,
    `attempt ${event.attempt}`,
    event.outcome,
    event.message,
  ];

  if (event.durationMs !== undefined)
    fields.push(`duration ${event.durationMs}ms`);
  if (event.checkpoint !== undefined)
    fields.push(`checkpoint ${event.checkpoint}`);
  if (event.gapMs !== undefined) fields.push(`gap ${event.gapMs}ms`);

  return fields.join(" · ");
}

export async function logs(
  args: readonly string[],
  io: ShiftIo,
  read: (request: LogRequest, signal: AbortSignal) => Promise<unknown>,
  wait: (ms: number, signal: AbortSignal) => Promise<void> = (ms, signal) =>
    sleep(ms, undefined, { signal }),
): Promise<number> {
  try {
    const { shiftId, json, follow, after } = options(args);
    const signal = io.signal ?? new AbortController().signal;
    const statusRequest: LogRequest = { op: "status", shiftId };
    let cursor = after;
    const recent = new Map<number, TimelineEvent>();
    let delay = POLL_MS;
    let previous: TimelineEvent | null = null;

    async function drain(latest: TimelineEvent) {
      while (cursor < latest.seq) {
        const req: EventsRequest = {
          op: "events",
          shiftId,
          after: cursor,
          limit: Math.min(PAGE_SIZE, latest.seq - cursor),
        };
        const raw = await abortable(signal, () => read(req, signal));
        const page = parsePage(req, raw, recent, latest);

        for (const event of page) {
          signal.throwIfAborted();
          io.out(json ? JSON.stringify(event) : human(event));
          cursor = event.seq;
        }
      }
    }
    for (;;) {
      const raw = await abortable(signal, () => read(statusRequest, signal));
      const status = checkStatus(statusRequest, raw, cursor, previous);
      previous = status.latest;
      if (previous?.seq === cursor) recent.set(cursor, previous);
      const before = cursor;
      if (status.latest) await drain(status.latest);

      if (
        !follow ||
        status.state === "completed" ||
        status.state === "partial" ||
        status.state === "failed"
      )
        return 0;

      const progressed = cursor !== before;
      if (progressed) delay = POLL_MS;

      await abortable(signal, () => wait(delay, signal));

      if (!progressed) delay = Math.min(MAX_POLL_MS, delay * 2);
    }
  } catch (error) {
    return failure(io, error, false);
  }
}
