import type { ProjectInput, Report } from "../../../runner/src/report";
import type { TimelineEvent } from "../../../../packages/contracts/src/timeline";

type Status = NonNullable<ProjectInput["status"]>;
const liveWindow = 300;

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
  windowSize = liveWindow,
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

// The runner appends to a shift's log. Retain a contiguous prefix only while
// the same lease is live, and re-read its last row before joining new events.
function overlap(status: Status, cursor: number, previous?: Snapshot | null) {
  const prior = previous?.status;
  const last = prior?.latest;
  if (
    !previous ||
    !prior ||
    !last ||
    prior.ended !== null ||
    prior.shiftId !== status.shiftId ||
    prior.digest !== status.digest ||
    prior.epoch !== status.epoch ||
    prior.revision !== status.revision ||
    last.seq >= cursor
  )
    return [];

  const first = Math.max(1, cursor - liveWindow + 1);
  if (last.seq <= first) return [];
  const count = last.seq - first + 1;
  const prefix = previous.events.slice(-count);
  if (
    prefix.length !== count ||
    !prefix.every(
      (row, i) => row.seq === first + i && row.shiftId === status.shiftId,
    ) ||
    JSON.stringify(prefix.at(-1)) !== JSON.stringify(last)
  )
    return [];
  return prefix;
}

export async function readSnapshot(
  feed: Feed,
  id: string | undefined,
  signal: AbortSignal,
  previous?: Snapshot | null,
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
    const events = overlap(status, cursor, previous);
    const boundary = events.pop();
    const tail = await readWindow(
      feed,
      shiftId,
      cursor,
      signal,
      boundary ? cursor - boundary.seq + 1 : liveWindow,
    );
    if (boundary && JSON.stringify(tail[0]) !== JSON.stringify(boundary)) {
      previous = undefined;
      continue;
    }
    events.push(...tail);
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
