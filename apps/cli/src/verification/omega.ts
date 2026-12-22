import type { TimelineEvent as Event } from "../../../../packages/contracts/src/timeline";
import { order } from "../../../../packages/workflows/src/durable/state";
import { check } from "./archive";

// Checkpoint numbers count writes. A new generation can restore one of the
// last three snapshots, so the graph index can repeat without a new charge.
export function ordinaryCheckpoints(receipts: ReadonlyMap<string, Event>) {
  const recent: (number | null)[] = [];
  let generation: Event["generation"];

  return (e: Event, idle: boolean) => {
    const { seq, slot, message, outcome } = e;
    if (e.checkpoint === 1) recent.length = 0;
    const done = (key: string) =>
      receipts.get(slot + "." + key)?.outcome === "succeeded";
    const prior =
      recent.length === 0
        ? [-1]
        : generation === e.generation
          ? recent.slice(-1)
          : recent;
    const finished = message === "Omega finished";
    let index: number | null = null;
    if (message === "Omega failed") {
      check(
        outcome === "failed" &&
          prior.some((n) => n !== null && n < order.length - 1),
        "failed_checkpoint",
        seq,
      );
    } else {
      index = finished
        ? order.length
        : order.findIndex((_, i) => message === "Omega step " + i);
      check(
        outcome === "succeeded" && index >= 0 && prior.includes(index - 1),
        "checkpoint_order",
        seq,
      );
    }
    // The input wraps the two original observations. Final and finished
    // both refer to the committed publish result.
    const receipt =
      index === 0 || index === null
        ? done("baseline") && done("signals")
        : done(finished || order[index] === "final" ? "publish" : order[index]);
    check(idle && receipt, "checkpoint_receipt", seq);
    generation = e.generation;
    recent.push(index);
    if (recent.length > 3) recent.shift();
    return finished;
  };
}
