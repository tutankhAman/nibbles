import { z } from "zod";
import {
  branchSchema,
  headSchema,
  identitySchema,
  publication,
} from "../../../../packages/adapters/src/fork/identity";
import type { ForkApi } from "../../../../packages/adapters/src/fork/transport";
import {
  gateSchema,
  readGate,
  type Gate,
} from "../../../../packages/adapters/src/gate";
import {
  fork,
  path,
  positive,
  state,
} from "../../../../packages/adapters/src/gate/models";
import {
  baseSchema,
  forkBase,
  fingerprint,
  moduleName,
  target,
  timeZone,
} from "../../../../packages/contracts/src";
import { hash } from "../../../../packages/contracts/src/identity";
import {
  Publications,
  type Entry,
} from "../../../../packages/storage/src/shifts/publications";
import type { Queue } from "../../../../packages/storage/src/shifts/queue";
import type { Snapshot } from "../../../../packages/storage/src/shifts/registry";
import { scheduledWork } from "../../../../packages/storage/src/shifts/schedule";
import type { Vault } from "../../../../packages/storage/src/vault";
import { parseStudy } from "../../../../packages/workflows/src/bundle";
import {
  changeSchema,
  type Change,
} from "../../../../packages/workflows/src/change";

import { job } from "./delivery";

const status = z.enum([
  "prepared",
  "pushed",
  "draft",
  "closed",
  "merged",
  "human",
  "conflict",
  "uncertain",
  "blocked",
  ...state.options,
]) satisfies z.ZodType<Entry["state"]>;
const link = (pr: number | null) => (pr === null ? null : fork + "/pull/" + pr);
const item = z
  .strictObject({
    slot: z.int().nonnegative(),
    round: z.int().min(0).max(2),
    state: status,
    updated: z.int().nonnegative(),
    key: hash,
    mutationIds: identitySchema.shape.mutationIds,
    branch: branchSchema,
    marker: z.string(),
    module: moduleName,
    timezone: timeZone,
    path,
    base: z.literal(forkBase).optional(),
    parent: headSchema.or(baseSchema),
    head: headSchema,
    pr: positive.nullable(),
    url: z.string().nullable(),
    changeRef: hash,
    studyRef: hash,
    gateRef: hash.nullable(),
    gate: gateSchema.nullable(),
    preWrite: z.literal(true).optional(),
    evidenceDigest: hash,
  })
  .refine((row) => {
    const { key, mutationIds, branch, marker, pr, gate, gateRef } = row;
    if (
      !identitySchema.safeParse({
        key,
        mutationIds,
        branch,
        marker,
        repoId: target.repoId,
        base: row.base ?? target.baseSha,
      }).success ||
      row.path !== "pkgs/core/src/" + row.module + "/test.ts" ||
      row.url !== link(pr)
    )
      return false;
    if (
      row.preWrite &&
      (!row.round || (row.state !== "prepared" && row.state !== "blocked"))
    )
      return false;
    if (gate)
      return (
        (gate.base ?? target.baseSha) === (row.base ?? target.baseSha) &&
        gateRef === fingerprint(gate) &&
        row.state === gate.status &&
        pr === gate.pr &&
        row.head === gate.head &&
        branch === gate.branch &&
        gate.sonar.findings.every((issue) => issue.path === row.path)
      );
    if (gateRef || state.safeParse(row.state).success) return false;
    return !!pr || !["draft", "closed", "merged", "human"].includes(row.state);
  });
type Item = z.infer<typeof item>;

function ordered(rows: Item[]) {
  const initial = rows.filter((row) => row.round === 0);
  const prs = initial.flatMap((row) => (row.pr ? [row.pr] : []));
  if (
    initial.length > 5 ||
    new Set(prs).size !== prs.length ||
    new Set(initial.map((row) => row.key)).size !== initial.length ||
    new Set(rows.map((row) => row.head)).size !== rows.length
  )
    return false;
  return rows.every((row, index) => {
    const previous = rows[index - 1];
    if (row.base !== rows[0].base) return false;
    if (row.round === 0)
      return (
        row.parent === (row.base ?? target.baseSha) &&
        (!previous || row.slot > previous.slot)
      );
    return (
      previous?.state === "failed" &&
      previous.slot === row.slot &&
      previous.round + 1 === row.round &&
      previous.head === row.parent &&
      previous.pr === row.pr &&
      previous.key === row.key &&
      previous.module === row.module &&
      previous.timezone === row.timezone &&
      row.updated >= previous.updated
    );
  });
}

export const checksSchema = z
  .strictObject({
    shiftId: z.uuid(),
    output: z.enum(["draft", "local"]),
    publications: z.array(item).max(15).refine(ordered),
  })
  .refine((report) => report.output === "draft" || !report.publications.length)
  .refine(({ shiftId, publications }) =>
    publications.every(
      ({ evidenceDigest, ...projection }) =>
        evidenceDigest === fingerprint({ shiftId, ...projection }),
    ),
  );
export type Checks = z.infer<typeof checksSchema>;

function verifyStudy(
  vault: Vault,
  { studyRef, shiftId }: Entry,
  change: Change,
) {
  const study = parseStudy(vault.read(studyRef));
  const proof = change.proofs.find((p) => p.studyDigest === studyRef);
  const { finding } = study;
  if (
    study.shiftId !== shiftId ||
    study.module !== change.module ||
    study.timezone !== change.timezone ||
    studyRef !== fingerprint(study) ||
    !proof ||
    finding?.proof.verdict !== "verified" ||
    finding.mutation.id !== proof.mutationId ||
    fingerprint(finding.proof) !== proof.proofDigest ||
    finding.patch.id !== proof.patchId ||
    finding.patch.testId !== proof.testId ||
    fingerprint(study.proposal?.proposal) !== fingerprint(proof.proposal)
  )
    throw Error("Study mismatch");
}

function stoppedBeforePush(queue: Queue, s: Snapshot, entry: Entry) {
  if (!entry.round) return false;
  if (
    entry.state !== "blocked" &&
    !(entry.state === "prepared" && s.ended !== null)
  )
    return false;
  return !queue.ledger.intent(entry.shiftId, job(entry, "push").jobId);
}

function project(vault: Vault, queue: Queue, s: Snapshot, entry: Entry): Item {
  const { shiftId, ...pin } = entry;
  const { module, timezone } = scheduledWork(s, entry.slot);
  const change = changeSchema.parse(vault.read(pin.changeRef));
  const { key, branch, marker, mutationIds } = publication(
    change.mutationIds,
    change.base,
  );
  if (
    shiftId !== s.shiftId ||
    entry.slot > s.slot ||
    change.base !== s.plan.target.baseSha ||
    pin.key !== key ||
    pin.head !== change.head ||
    pin.parent !== change.parent ||
    change.module !== module ||
    change.timezone !== timezone ||
    pin.changeRef !== fingerprint(change)
  )
    throw Error("Publication mismatch");
  verifyStudy(vault, entry, change);
  const gate = pin.gateRef ? gateSchema.parse(vault.read(pin.gateRef)) : null;
  const projection = {
    ...pin,
    ...(change.base === forkBase ? { base: change.base } : {}),
    ...(stoppedBeforePush(queue, s, entry) ? { preWrite: true as const } : {}),
    module,
    timezone,
    path: change.path,
    branch,
    marker,
    mutationIds,
    url: link(pin.pr),
    gate,
  };
  return {
    ...projection,
    evidenceDigest: fingerprint({ shiftId, ...projection }),
  };
}

export function recordedChecks(
  vault: Vault,
  queue: Queue,
  shiftId: string,
): Checks {
  try {
    const s = queue.get(shiftId);
    const { output, prLimit } = s.plan;
    const entries =
      output === "local" ? [] : new Publications(queue).entries(shiftId);
    if (entries.filter((entry) => !entry.round).length > prLimit) throw Error();
    return checksSchema.parse({
      shiftId,
      output,
      publications: entries.map((entry) => project(vault, queue, s, entry)),
    });
  } catch {
    throw Error("Invalid publication records");
  }
}

export type RefreshedChecks = Omit<Checks, "publications"> & {
  publications: (Item & { current?: Gate })[];
};
export async function refreshChecks(
  recorded: Checks,
  api: Pick<ForkApi, "github" | "sonar">,
  signal?: AbortSignal,
): Promise<RefreshedChecks> {
  signal?.throwIfAborted();
  const parsed = checksSchema.safeParse(recorded);
  if (!parsed.success) throw Error("Invalid publication records");
  const report: RefreshedChecks = parsed.data;
  // Each gate already fans out to individual workflows. Process drafts serially.
  for (const [i, row] of report.publications.entries()) {
    if (!row.pr || (!row.gate && row.state !== "draft")) continue;
    // A prepared repair may already have a push in flight. Only a stopped
    // pre-write repair can leave its parent eligible for a fresh check.
    const next = report.publications[i + 1];
    if (next?.slot === row.slot && !next.preWrite) continue;
    const { pr, branch, marker, head, path } = row;
    row.current = await readGate(
      {
        pr,
        branch,
        marker,
        head,
        base: row.base ?? target.baseSha,
        paths: [path],
      },
      api,
    );
    signal?.throwIfAborted();
  }
  return report;
}
