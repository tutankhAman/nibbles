import { ForkBaseError } from "../../../../packages/adapters/src/fork/access";
import { publication } from "../../../../packages/adapters/src/fork/identity";
import { gateSchema, type Gate } from "../../../../packages/adapters/src/gate";
import { fingerprint } from "../../../../packages/contracts/src";
import {
  Publications,
  type Entry,
} from "../../../../packages/storage/src/shifts/publications";
import {
  parseStudy,
  type Study,
} from "../../../../packages/workflows/src/bundle";
import {
  changeSchema,
  type Change,
} from "../../../../packages/workflows/src/change";
import { repairable } from "../../../../packages/workflows/src/repair";
import type { Work } from "../work";
import { deliver, type Destination } from "./delivery";
import { review } from "./review";

export type Publisher = Destination &
  Parameters<typeof review>[3] & {
    prepare: (study: Study, parent: string, at: number) => Promise<Change>;
    revise: (
      study: Study,
      change: Change,
      gate: Gate,
      attempt: number,
    ) => Promise<Study>;
  };

function linked(work: Work, study: Study, change: Change, key: string) {
  const { finding } = study;
  const [proof] = change.proofs;
  if (
    !finding ||
    finding.proof.verdict !== "verified" ||
    study.shiftId !== work.scope.shiftId ||
    study.module !== work.scope.module ||
    study.timezone !== work.scope.timezone ||
    change.base !== work.lease.plan.target.baseSha ||
    change.module !== study.module ||
    change.timezone !== study.timezone ||
    change.proofs.length !== 1 ||
    proof.mutationId !== finding.mutation.id ||
    proof.studyDigest !== fingerprint(study) ||
    proof.proofDigest !== fingerprint(finding.proof) ||
    proof.patchId !== finding.patch.id ||
    proof.testId !== finding.patch.testId ||
    publication(change.mutationIds, change.base).key !== key
  )
    throw Error("Mismatched publication evidence");
}

async function stage(
  work: Work,
  ports: Publisher,
  study: Study,
  key: string,
  previous?: Entry,
) {
  const { lease, vault, queue, options } = work;
  const parent = previous?.head ?? lease.plan.target.baseSha;
  const round = previous ? previous.round + 1 : 0;
  const studyRef = vault.write(parseStudy(study));
  const input = { key, parent, studyRef };
  const change = changeSchema.parse(
    await work.perform(
      {
        key: "commit." + round,
        role: "publisher",
        summary: "Reverify formatted tests and prepare commit",
        input,
      },
      async () => ports.prepare(study, parent, options.now()),
    ),
  );
  linked(work, study, change, key);
  if (change.parent !== parent) throw Error("Publication parent changed");
  const entry = new Publications(queue).pin(
    lease,
    {
      ...input,
      changeRef: fingerprint(change),
      round,
      head: change.head,
    },
    options.now(),
  );
  return { change, entry, study };
}
function restore(work: Work, entry: Entry) {
  const change = changeSchema.parse(work.read(entry.changeRef));
  const study = parseStudy(work.read(entry.studyRef));
  linked(work, study, change, entry.key);
  return { change, entry, study };
}

function note(work: Work, message: string) {
  work.queue.atomic(() => {
    work.assertActive(false);
    work.queue.append(work.lease, work.options.now(), {
      kind: "publication",
      role: "publisher",
      message,
      outcome: "skipped",
    });
  });
}
const observable = new Set<Entry["state"]>([
  "draft",
  "missing",
  "pending",
  "unavailable",
  "failed",
  "stale",
]);

export async function publishStudy(
  work: Work,
  initial: Study,
  ports: Publisher,
  drain: AbortSignal,
): Promise<Entry | undefined> {
  const { lease, queue } = work;
  if (
    lease.plan.output !== "draft" ||
    initial.finding?.proof.verdict !== "verified"
  )
    return;
  if (work.ref("publish") !== fingerprint(initial))
    throw Error("Uncommitted study");
  drain.throwIfAborted();
  work.assertActive(false);
  const { key } = publication(
    [initial.finding.mutation.id],
    lease.plan.target.baseSha,
  );
  const book = new Publications(queue);
  if (!book.available(lease, key)) {
    note(work, "Local proof retained, draft limit or prior publication");
    return;
  }
  const existing = book.current(lease);
  let active = existing
    ? restore(work, existing)
    : await stage(work, ports, initial, key);
  for (;;) {
    const { change, study } = active;
    drain.throwIfAborted();
    const entry = await deliver(work, change, ports);
    if (!observable.has(entry.state)) return entry;
    const checked = await review(work, entry, change, ports, drain);
    if (checked.state !== "failed" || !checked.gateRef) return checked;
    const gate = gateSchema.parse(work.read(checked.gateRef));
    const attempt = checked.round + 1;
    if (!repairable(study, change, gate, attempt)) return checked;
    drain.throwIfAborted();
    work.assertActive(false);
    let fixed: Study;
    try {
      await ports.verify(change);
      await ports.authorize();
      drain.throwIfAborted();
      work.assertActive(false);
      fixed = await ports.revise(study, change, gate, attempt);
    } catch (error) {
      if (error instanceof ForkBaseError) throw error;
      if (
        work.failure &&
        work.failure !== "rejected" &&
        work.failure !== "exhausted"
      )
        throw error;
      drain.throwIfAborted();
      note(work, "Repair unverified, original draft retained");
      return checked;
    }
    drain.throwIfAborted();
    active = await stage(work, ports, fixed, key, checked);
  }
}
