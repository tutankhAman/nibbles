import { setTimeout as delay } from "node:timers/promises";
import { target } from "../../../../packages/contracts/src";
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
const initial = [5000, 10000, 15000, 20000, 25000, 30000];
const catchUp = [...initial, 30000, 30000, 30000];
// A real time-zone check took 367 seconds. Back off after the first minute.
const workflows = [...initial, 45000, 60000, 60000, 60000, 60000];
const sleep = (ms: number, signal: AbortSignal) =>
  delay(ms, undefined, { signal });

function waiting({ status, sonar, checks }: Gate, entry: Entry) {
  const components = [sonar, ...checks];
  if (components.some((c) => c.status === "unavailable")) return false;
  if (status === "stale") {
    // A changed PR clears every revision. Only retry the previous analysis
    // or workflows that have yet to report a run for the repair.
    if (
      !entry.round ||
      (sonar.status === "stale" && sonar.revision !== entry.parent)
    )
      return false;
    return checks.every((c) => c.status !== "stale" || c.runId === null);
  }
  // A failure can arrive before the other checks needed for a repair decision.
  return components.some(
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
  const { key, branch, marker } = publication(change.mutationIds, change.base);
  const { pr, head } = start;
  if (
    !pr ||
    change.base !== work.lease.plan.target.baseSha ||
    key !== start.key ||
    head !== change.head ||
    start.parent !== change.parent
  )
    throw Error("Mismatched publication");
  const signal = work.options.signal
    ? AbortSignal.any([drain, work.options.signal])
    : drain;
  let current = start;
  for (let i = 0; ; i++) {
    signal.throwIfAborted();
    work.assertActive(false);
    const gate = gateSchema.parse(
      await read({
        pr,
        head,
        branch,
        marker,
        base: change.base,
        paths: [change.path],
      }),
    );
    if (
      (gate.base ?? target.baseSha) !== change.base ||
      gate.pr !== pr ||
      gate.head !== head ||
      gate.branch !== branch
    )
      throw Error("Mismatched gate");
    work.assertActive();
    const gateRef = work.vault.write(gate);
    const now = work.options.now();
    if (gateRef !== current.gateRef)
      current = book.mark(work.lease, current, now, {
        state: gate.status,
        gateRef,
      });
    const ms = (gate.status === "stale" ? catchUp : workflows)[i];
    if (!waiting(gate, start) || !ms || now + ms >= work.lease.deadline)
      return current;
    await wait(ms, signal);
  }
}
