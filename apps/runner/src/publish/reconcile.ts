import { z } from "zod";
import {
  headSchema,
  publication,
  type Identity,
} from "../../../../packages/adapters/src/fork/identity";
import type { Observation } from "../../../../packages/adapters/src/fork/observe";
import { fingerprint } from "../../../../packages/contracts/src";
import { isFinal } from "../../../../packages/storage/src/shifts/lifecycle";
import type { Queue } from "../../../../packages/storage/src/shifts/queue";
import type { Vault } from "../../../../packages/storage/src/vault";
import { confirmed, job } from "./delivery";
import { recordedChecks, type Checks } from "./summary";

type Inspect = (id: Identity) => Promise<Observation>;
type Entry = Checks["publications"][number] & { shiftId: string };
type Hold = {
  jobId: string;
  charge: "push" | "pr";
  generation: number;
  digest: string;
  deadline: number;
};
function requireMatch(ok: unknown): asserts ok {
  if (!ok) throw Error("Invalid fork reconciliation");
}

function eligible(entry: Entry, charge: Hold["charge"]) {
  if (!entry.round && entry.pr) return false;
  if (charge === "pr")
    return (
      !entry.round && (entry.state === "pushed" || entry.state === "uncertain")
    );
  return entry.state === "prepared" || entry.state === "uncertain";
}

function pending(vault: Vault, queue: Queue, shiftId: string) {
  const shift = queue.get(shiftId);
  requireMatch(
    vault.db === queue.db &&
      isFinal(shift.state) &&
      shift.plan.output === "draft",
  );
  const held = queue.db
    .query<Hold, [string]>(
      `SELECT job_id AS jobId,charge,generation,digest,deadline FROM ledger_attempts
     WHERE shift_id=? AND state='held' AND charge IN ('push','pr') ORDER BY generation LIMIT 6`,
    )
    .all(shiftId);
  requireMatch(held.length <= shift.plan.prLimit);
  const { publications } = recordedChecks(vault, queue, shiftId);
  const entries = publications.map((row) => ({ ...row, shiftId }));
  const operations = held.map((intent) => {
    const { charge, jobId, digest, deadline } = intent;
    const entry = entries.find((e) => job(e, charge).jobId === jobId);
    requireMatch(
      entry &&
        eligible(entry, charge) &&
        job(entry, charge).digest === digest &&
        deadline === shift.deadline,
    );
    return { intent, entry };
  });
  return { shift, operations };
}
type Operation = ReturnType<typeof pending>["operations"][number];

const witness = z.union([
  z.strictObject({ state: z.literal("branch"), head: headSchema }),
  z.strictObject({
    state: z.enum(["draft", "human", "merged", "closed"]),
    head: headSchema,
    pr: z.int().positive(),
  }),
]);

async function observe({ entry, intent }: Operation, inspect: Inspect) {
  const identity = publication(entry.mutationIds);
  try {
    const read = witness.safeParse(await inspect(identity));
    if (read.success) return confirmed(entry, intent.charge, read.data);
  } catch {
    // An unavailable observation cannot settle a write.
  }
}

export async function reconcileFork(
  vault: Vault,
  queue: Queue,
  shiftId: string,
  inspect: Inspect,
  now: () => number,
) {
  const batch = queue.atomic(() => pending(vault, queue, shiftId));
  const updates = new Map<number, Awaited<ReturnType<typeof observe>>>();
  for (const op of batch.operations)
    updates.set(op.intent.generation, await observe(op, inspect));
  return queue.atomic(() => {
    const { shift, operations } = pending(vault, queue, shiftId);
    requireMatch(fingerprint(batch.shift) === fingerprint(shift));
    let held = 0;
    for (const { intent, entry } of operations) {
      const { jobId, generation, digest } = intent;
      const prior = batch.operations.find(
        (op) => op.intent.generation === generation,
      );
      requireMatch(
        prior && fingerprint(prior) === fingerprint({ intent, entry }),
      );
      const update = updates.get(generation);
      if (!update) {
        held++;
        continue;
      }
      const resultRef = vault.write({
        key: entry.key,
        head: entry.head,
        ...update,
      });
      queue.ledger.reconcile(shiftId, jobId, digest, resultRef);
      queue.append({ ...shift, slot: entry.slot }, now(), {
        kind: "recovery",
        role: "publisher",
        jobId,
        generation,
        inputDigest: digest,
        resultRef,
        outcome: "succeeded",
        message: "Remote operation confirmed after shift",
      });
    }
    return { confirmed: batch.operations.length - held, held };
  });
}
