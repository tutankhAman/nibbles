import { z } from "zod";
import {
  headSchema,
  publication,
  type Identity,
} from "../../../../packages/adapters/src/fork/identity";
import type { Observation } from "../../../../packages/adapters/src/fork/observe";
import { fingerprint, target } from "../../../../packages/contracts/src";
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

function journaled(
  queue: Queue,
  entry: Entry,
  intent: Hold,
  resultRef?: string,
) {
  return queue.db
    .query(
      `
    SELECT 1 FROM shift_events WHERE shiftId=? AND json_extract(event,'$.role')='publisher'
    AND json_extract(event,'$.kind')=? AND json_extract(event,'$.outcome')=?
    AND json_extract(event,'$.slot')=? AND json_extract(event,'$.jobId')=?
    AND json_extract(event,'$.generation')=? AND json_extract(event,'$.inputDigest')=?
    AND json_extract(event,'$.resultRef') IS ? LIMIT 1`,
    )
    .get(
      entry.shiftId,
      resultRef ? "recovery" : "publication",
      resultRef ? "succeeded" : "started",
      entry.slot,
      intent.jobId,
      intent.generation,
      intent.digest,
      resultRef ?? null,
    );
}

function priorPush(vault: Vault, queue: Queue, entry: Entry) {
  const push = job(entry, "push");
  const intent = queue.ledger.intent(entry.shiftId, push.jobId);
  const ref = queue.ledger.ref(entry.shiftId, push.jobId);
  const expected = { key: entry.key, head: entry.head, state: "pushed" };
  requireMatch(
    intent?.state === "done" &&
      intent.charge === "push" &&
      intent.digest === push.digest &&
      ref === fingerprint(expected) &&
      fingerprint(vault.read(ref)) === ref,
  );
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
        deadline === shift.deadline &&
        journaled(queue, entry, intent),
    );
    if (charge === "pr") priorPush(vault, queue, entry);
    return { intent, entry };
  });
  return { shift, operations, pin: fingerprint({ shift, publications }) };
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
  const identity = publication(entry.mutationIds, entry.base ?? target.baseSha);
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
    const { shift, operations, pin } = pending(vault, queue, shiftId);
    requireMatch(batch.pin === pin);
    // Another operator can settle the same reservation while inspection is in flight.
    for (const { intent, entry } of batch.operations) {
      if (operations.some((op) => op.intent.generation === intent.generation))
        continue;
      const actual = queue.ledger.intent(shiftId, intent.jobId);
      const ref = queue.ledger.ref(shiftId, intent.jobId);
      requireMatch(
        actual?.state === "done" &&
          actual.charge === intent.charge &&
          actual.digest === intent.digest &&
          ref &&
          journaled(queue, entry, intent, ref),
      );
    }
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
