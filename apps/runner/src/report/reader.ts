import { setImmediate } from "node:timers/promises";
import { fingerprint } from "../../../../packages/contracts/src";
import { Publications } from "../../../../packages/storage/src/shifts/publications";
import type { Queue } from "../../../../packages/storage/src/shifts/queue";
import type { Vault } from "../../../../packages/storage/src/vault";
import { recordedChecks, type Checks } from "../publish/summary";
import { trackActivity } from "./activity";
import {
  beginProjection,
  SettlementIndex,
  type projectReport,
} from "./project";
import type { ProjectInput } from "./schema";

const PAGE_SIZE = 300;
const STUDY_BATCH = 5;
const CACHE_SIZE = 2;

type Projection = ReturnType<typeof projectReport>;
type Status = ProjectInput["status"];

type Entry = {
  activity: ReturnType<typeof trackActivity>;
  index: SettlementIndex;
  activeThrough?: number;
  publicationKey?: string;
  checks?: Checks;
};

// Only the controller appends events and settlements. Pin mutable status and
// publication records in one turn, then read their immutable prefixes in pages.
export function createReportReader(queue: Queue, vault: Vault) {
  const cache = new Map<string, Entry>();
  const pending = new Map<
    string,
    { stamp: string; task: Promise<Projection> }
  >();
  const book = new Publications(queue);

  function capture(status: Status, entry: Entry) {
    const { shiftId, ended, plan } = status;
    const publicationKey =
      plan.output === "draft"
        ? fingerprint([ended, book.entries(shiftId)])
        : "local";
    if (!entry.checks || publicationKey !== entry.publicationKey) {
      entry.checks = recordedChecks(vault, queue, shiftId);
      entry.publicationKey = publicationKey;
    }
    return entry.checks;
  }

  async function build(status: Status): Promise<Projection> {
    const { shiftId, ended, latest } = status;
    if (!latest) throw Error("Missing shift timeline");
    const settled = status.accepted + status.blocked;
    let entry = cache.get(shiftId);
    cache.delete(shiftId);
    // A clock correction can clamp the terminal event behind an already
    // observed cursor. Replay once so that activity after ended is excluded.
    if (!entry || (ended !== null && (entry.activeThrough ?? 0) > ended)) {
      entry = { activity: trackActivity(status), index: new SettlementIndex() };
    }
    const checks = capture(status, entry);
    const { activity, index } = entry;
    if (activity.cursor > latest.seq || index.count > settled)
      throw Error("Shift cursor moved backwards");

    while (activity.cursor < latest.seq) {
      const limit = Math.min(PAGE_SIZE, latest.seq - activity.cursor);
      const events = queue.events(shiftId, activity.cursor, limit);
      if (events.length !== limit) throw Error("Incomplete timeline page");
      for (const event of events) activity.append(event, ended);
      await setImmediate();
    }

    const projection = beginProjection(
      { status, checks, read: (ref) => vault.read(ref) },
      activity.finish(status),
      index,
    );
    while (index.count < settled) {
      const limit = Math.min(PAGE_SIZE, settled - index.count);
      const results = queue.results(shiftId, index.count, limit);
      if (results.length !== limit) throw Error("Incomplete results page");
      for (const result of results) {
        if (
          result.ref &&
          queue.ledger.ref(shiftId, result.slot + ".publish") !== result.ref
        )
          throw Error("Uncommitted study");
        projection.add(result);
        if (index.count % STUDY_BATCH === 0) await setImmediate();
      }
    }
    const result = projection.finish();
    entry.activeThrough = ended === null ? Date.parse(latest.at) : undefined;
    cache.set(shiftId, entry);
    if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
    return result;
  }

  return async function read(shiftId: string): Promise<Projection> {
    try {
      const status = queue.status(shiftId);
      if (!status) throw Error("Unknown shift");
      const stamp = fingerprint(status);
      const existing = pending.get(shiftId);
      if (existing?.stamp === stamp) return await existing.task;
      if (existing || pending.size >= CACHE_SIZE) {
        await (
          existing?.task ??
          Promise.race(Array.from(pending.values(), (work) => work.task))
        ).catch(() => {});
        return read(shiftId);
      }
      const task = build(status).finally(() => pending.delete(shiftId));
      pending.set(shiftId, { stamp, task });
      return await task;
    } catch {
      throw Error("Invalid report data");
    }
  };
}
