import { setTimeout as delay } from "node:timers/promises";
import { publication } from "../../../../packages/adapters/src/fork/identity";
import { gateSchema, type Gate } from "../../../../packages/adapters/src/gate";
import type { Expected } from "../../../../packages/adapters/src/gate/models";
import {
  Publications,
  type Entry,
} from "../../../../packages/storage/src/shifts/publications";
import type { Change } from "../../../../packages/workflows/src/change";
import type { Work } from "../work";

type Observer = {
  read: (expected: Expected) => Promise<Gate>;
  wait?: (ms: number, signal: AbortSignal) => Promise<void>;
};
const intervals = [
  5000, 10000, 15000, 20000, 25000, 30000, 30000, 30000, 30000,
];
const sleep = (ms: number, signal: AbortSignal) =>
  delay(ms, undefined, { signal });

function waiting({ status, sonar, checks }: Gate) {
  if (status === "stale" || status === "unavailable") return false;
  // A failure can arrive before the other checks needed for a repair decision.
  return [sonar, ...checks].some(
    (c) => c.status === "pending" || c.status === "missing",
  );
}

export async function review(
  work: Work,
  start: Entry,
  change: Change,
  { read, wait = sleep }: Observer,
  drain: AbortSignal,
) {
  const book = new Publications(work.queue);
  const { key, branch, marker } = publication(change.mutationIds);
  const { pr, head } = start;
  if (!pr || key !== start.key || head !== change.head)
    throw Error("Mismatched publication");
  const signal = work.options.signal
    ? AbortSignal.any([drain, work.options.signal])
    : drain;
  let current = start;
  for (let i = 0; ; i++) {
    signal.throwIfAborted();
    work.assertActive(false);
    const gate = gateSchema.parse(
      await read({ pr, head, branch, marker, paths: [change.path] }),
    );
    if (gate.pr !== pr || gate.head !== head || gate.branch !== branch)
      throw Error("Mismatched gate");
    work.assertActive();
    const gateRef = work.vault.write(gate);
    const now = work.options.now();
    if (gateRef !== current.gateRef)
      current = book.mark(work.lease, current, now, {
        state: gate.status,
        gateRef,
      });
    const ms = intervals[i];
    if (!waiting(gate) || !ms || now + ms >= work.lease.deadline)
      return current;
    await wait(ms, signal);
  }
}
