import type { ProjectInput, Report } from "../../../runner/src/report";
import type { TimelineEvent } from "../../../../packages/contracts/src/timeline";

type Status = NonNullable<ProjectInput["status"]>;

export type Feed = {
  status(
    id: string | undefined,
    signal: AbortSignal,
  ): Promise<ProjectInput["status"] | null>;
  report(id: string, signal: AbortSignal): Promise<Report>;
  events(
    id: string,
    after: number,
    limit: number,
    signal: AbortSignal,
  ): Promise<TimelineEvent[]>;
};

export type Snapshot = {
  status: Status;
  report: Report;
  events: TimelineEvent[];
};

function natural(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0)
    throw new RangeError("Invalid range");
  return value;
}

async function request<T>(
  signal: AbortSignal,
  read: () => Promise<T>,
): Promise<T> {
  signal.throwIfAborted();
  try {
    return await read();
  } finally {
    signal.throwIfAborted();
  }
}

export async function readWindow(
  feed: Pick<Feed, "events">,
  id: string,
  upper: number,
  signal: AbortSignal,
  windowSize = 300,
): Promise<TimelineEvent[]> {
  signal.throwIfAborted();
  let after = Math.max(0, natural(upper) - natural(windowSize));
  const events: TimelineEvent[] = [];
  while (after < upper) {
    const limit = Math.min(300, upper - after);
    const page = await request(signal, () =>
      feed.events(id, after, limit, signal),
    );
    if (page.length === 0 || page.length > limit)
      throw new Error("Invalid event page");
    for (const event of page) {
      if (event.shiftId !== id || event.seq !== after + 1)
        throw new Error("Invalid event sequence");
      events.push(event);
      after++;
    }
  }
  signal.throwIfAborted();
  return events;
}

export async function readSnapshot(
  feed: Feed,
  id: string | undefined,
  signal: AbortSignal,
): Promise<Snapshot | null> {
  let lockedId = id;
  for (let attempt = 0; attempt < 3; attempt++) {
    const status = await request(signal, () => feed.status(lockedId, signal));
    signal.throwIfAborted();
    if (status === null && lockedId === undefined) return null;
    if (status == null) throw new Error("Missing shift status");
    lockedId ??= status.shiftId;
    const shiftId = lockedId;
    if (
      status.shiftId !== shiftId ||
      (status.latest !== null && status.latest.shiftId !== shiftId)
    ) {
      throw new Error("Foreign shift status");
    }
    const cursor = natural(status.latest?.seq ?? 0);
    if (status.latest !== null && cursor === 0)
      throw new Error("Invalid latest event");
    const report = await request(signal, () => feed.report(shiftId, signal));
    if (report.shiftId !== shiftId) throw new Error("Foreign shift report");
    if (
      natural(report.cursor) !== cursor ||
      report.revision !== status.revision
    )
      continue;
    const events = await readWindow(feed, shiftId, cursor, signal);
    if (
      JSON.stringify(events.at(-1) ?? null) !== JSON.stringify(status.latest)
    ) {
      throw new Error("Latest event mismatch");
    }
    signal.throwIfAborted();
    return { status, report, events };
  }
  signal.throwIfAborted();
  throw new Error("Snapshot changed during all three attempts");
}
