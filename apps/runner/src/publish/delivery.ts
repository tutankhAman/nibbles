import { ForkBaseError } from "../../../../packages/adapters/src/fork/access";
import {
  publication,
  type Identity,
} from "../../../../packages/adapters/src/fork/identity";
import type { Observation } from "../../../../packages/adapters/src/fork/observe";
import type { Draft } from "../../../../packages/adapters/src/fork/transport";
import { fingerprint } from "../../../../packages/contracts/src";
import { TransitionError } from "../../../../packages/storage/src/shifts/lifecycle";
import {
  Publications,
  type Entry,
} from "../../../../packages/storage/src/shifts/publications";
import type { Claim } from "../../../../packages/storage/src/ledger";
import {
  changeSchema,
  type Change,
} from "../../../../packages/workflows/src/change";
import type { Work } from "../work";
import { draftNote } from "./note";

export type Destination = {
  authorize: () => Promise<void>;
  inspect: (identity: Identity) => Promise<Observation>;
  verify: (change: Change) => Promise<void>;
  push: (change: Change, identity: Identity) => Promise<void>;
  create: (draft: Draft) => Promise<unknown>;
};
type Method = "push" | "pr";
type Update = Parameters<Publications["mark"]>[3];
function allowed(entry: Entry, method: Method, seen: Observation) {
  if (method === "pr")
    return seen.state === "branch" && seen.head === entry.head;
  if (!entry.round) return seen.state === "absent";
  return (
    seen.state === "draft" && seen.head === entry.parent && seen.pr === entry.pr
  );
}
export function confirmed(
  entry: Entry,
  method: Method,
  seen?: Observation,
): Update | undefined {
  if (!seen || !("head" in seen) || seen.head !== entry.head) return;
  if (method === "push" && !entry.round)
    return seen.state === "branch" ? { state: "pushed" } : undefined;
  if (!("pr" in seen) || (entry.pr && seen.pr !== entry.pr)) return;
  return { state: seen.state, pr: seen.pr };
}
function blocked(entry: Entry, seen: Observation): Update {
  if (
    (seen.state === "closed" ||
      seen.state === "merged" ||
      seen.state === "human") &&
    seen.head === entry.head &&
    (!entry.pr || entry.pr === seen.pr)
  )
    return { state: seen.state, pr: seen.pr };
  return { state: "conflict" };
}

export function job(entry: Entry, method: Method) {
  const { shiftId, slot, round, key, head, parent, changeRef } = entry;
  const jobId = slot + ".fork." + round + "." + method;
  return {
    shiftId,
    jobId,
    charge: method,
    digest: fingerprint({ shiftId, jobId, key, head, parent, changeRef }),
  };
}

class Delivery {
  private readonly book: Publications;
  private readonly id: Identity;
  constructor(
    private work: Work,
    private change: Change,
    private remote: Destination,
  ) {
    this.book = new Publications(work.queue);
    this.id = publication(change.mutationIds, change.base);
  }
  async execute() {
    const { lease } = this.work;
    const entry = this.book.current(lease);
    if (
      lease.plan.output !== "draft" ||
      lease.plan.target.baseSha !== this.id.base ||
      !entry ||
      entry.key !== this.id.key ||
      entry.changeRef !== fingerprint(this.change) ||
      entry.head !== this.change.head ||
      entry.parent !== this.change.parent
    )
      throw Error("Unpinned delivery");
    if (entry.state === "uncertain") {
      const pr = job(entry, "pr");
      const held = this.work.queue.ledger.intent(pr.shiftId, pr.jobId);
      if (held) return this.send(entry, "pr");
    }
    let current = entry;
    if (entry.state === "uncertain" || entry.state === "prepared")
      current = await this.send(entry, "push");
    if (current.state === "pushed" && !current.round)
      return this.send(current, "pr");
    return current;
  }
  private async witness() {
    const { remote } = this;
    await remote.verify(this.change);
    await remote.authorize();
    return remote.inspect(this.id);
  }
  private async send(entry: Entry, method: Method): Promise<Entry> {
    const { work, remote } = this;
    const { queue, lease, options } = work;
    const request = job(entry, method);
    const prior = queue.ledger.intent(entry.shiftId, request.jobId);
    work.assertActive(false);
    if (prior) {
      if (
        prior.state !== "held" ||
        prior.digest !== request.digest ||
        prior.charge !== method
      )
        throw Error("Publication intent changed");
      const seen = await remote.inspect(this.id).catch(() => undefined);
      return this.settle(entry, method, seen);
    }
    const seen = await this.witness().catch((error: unknown) =>
      error instanceof ForkBaseError ? error : undefined,
    );
    const claim = queue.atomic(() => {
      const current = this.book.current(work.assertActive(false));
      if (
        !current ||
        fingerprint(current) !== fingerprint(entry) ||
        queue.ledger.intent(entry.shiftId, request.jobId)
      )
        throw Error("Publication changed");
      const now = options.now();
      if (!seen || seen instanceof ForkBaseError) {
        const result = this.book.mark(lease, entry, now, { state: "blocked" });
        if (seen instanceof ForkBaseError) work.stopForFork(now);
        return result;
      }
      if (!allowed(entry, method, seen))
        return this.book.mark(lease, entry, now, blocked(entry, seen));
      // Commit the deadline transition before throwing.
      if (!work.mayDispatch()) return null;
      const admission = queue.ledger.begin({
        ...request,
        now,
        deadline: lease.deadline,
      });
      if (admission.kind !== "claimed") throw Error("Publication unavailable");
      queue.append(lease, now, {
        kind: "publication",
        role: "publisher",
        jobId: request.jobId,
        inputDigest: request.digest,
        attempt: admission.claim.attempt,
        generation: admission.claim.generation,
        outcome: "started",
        message:
          method === "push"
            ? "Push verified test commit"
            : "Open draft pull request",
      });
      return admission.claim;
    });
    if (claim === null) throw new TransitionError();
    if (seen instanceof ForkBaseError) throw seen;
    if ("state" in claim) return claim;
    return work.external(claim, async () => {
      try {
        if (method === "push") await remote.push(this.change, this.id);
        else await remote.create(draftNote(this.change));
      } catch {
        // Only a separate read can settle this request, including on timeout.
      }
      work.assertActive();
      const after = await remote.inspect(this.id).catch(() => undefined);
      return this.settle(entry, method, after, claim);
    });
  }
  private settle(
    entry: Entry,
    method: Method,
    seen?: Observation,
    claim?: Claim,
  ) {
    const { queue, lease, options, vault } = this.work;
    const request = job(entry, method);
    this.work.assertActive();
    const update = confirmed(entry, method, seen);
    const ref = update
      ? vault.write({ key: entry.key, head: entry.head, ...update })
      : undefined;
    return queue.atomic(() => {
      const now = options.now();
      if (claim) {
        if (ref) queue.ledger.finish(claim, now, ref);
        else queue.ledger.fail(claim, now);
      } else if (ref)
        queue.ledger.reconcile(
          entry.shiftId,
          request.jobId,
          request.digest,
          ref,
        );
      if (!claim && !ref && entry.state === "uncertain") return entry;
      queue.append(lease, now, {
        kind: "publication",
        role: "publisher",
        jobId: request.jobId,
        inputDigest: request.digest,
        outcome: ref ? "succeeded" : "inconclusive",
        ...(ref ? { resultRef: ref } : {}),
        message: ref
          ? "Remote operation confirmed"
          : "Remote operation needs reconciliation",
      });
      return this.book.mark(
        lease,
        entry,
        now,
        update ?? { state: "uncertain" },
      );
    });
  }
}
export async function deliver(work: Work, change: Change, remote: Destination) {
  return new Delivery(work, changeSchema.parse(change), remote).execute();
}
