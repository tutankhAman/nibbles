import { z } from "zod";

import {
  fingerprint,
  planSchema,
  workCount,
} from "../../../../packages/contracts/src";
import { hash } from "../../../../packages/contracts/src/identity";
import {
  scheduledWork,
  scheduleSchema,
  validSchedule,
} from "../../../../packages/storage/src/shifts/schedule";
import {
  parseStudy,
  type Study,
} from "../../../../packages/workflows/src/bundle";
import { checksSchema, type Checks } from "../publish/summary";

import { inspectActivity, type RecordedEvent } from "./activity";
import { Population, page, recheckFor } from "./population";
import {
  blockSchema,
  envelopeSchema,
  findingsPageSchema,
  proofSchema,
  reportSchema,
  type FindingRow,
  type FindingsPage,
  type FindingsQuery,
  type ProjectInput,
  type Proof,
  type Report,
} from "./schema";

type Review = Exclude<FindingRow["review"], "none">;
type Publication = Checks["publications"][number];

type Reference = Readonly<{
  ref: string;
  module: string;
  timezone: string;
}>;

const resultSchema = z.strictObject({
  slot: z.int().nonnegative(),
  at: z.int().nonnegative(),
  ref: hash.nullable(),
  reason: blockSchema.nullable(),
});

function requireValid(value: unknown): asserts value {
  if (!value) throw new Error("Invalid report data");
}

function guarded<T>(operation: () => T): T {
  try {
    return operation();
  } catch {
    // Never propagate parser diagnostics, vault errors or input values.
    throw new Error("Invalid report data");
  }
}

function readStudy(
  read: ProjectInput["read"],
  shiftId: string,
  expected: Reference,
): Study {
  const study = parseStudy(read(expected.ref));

  requireValid(
    fingerprint(study) === expected.ref &&
      study.shiftId === shiftId &&
      study.module === expected.module &&
      study.timezone === expected.timezone,
  );

  return study;
}

type Status = ProjectInput["status"];
type Activity = ReturnType<typeof inspectActivity>;

function linkedEvent(
  record: RecordedEvent | undefined,
  raw: number,
  status: Status,
) {
  // Queue.assertWorker checks the raw clock against the shift update.
  // Registry.append also clamps the event to the preceding log timestamp.
  requireValid(
    record &&
      raw >= record.earliest &&
      raw < status.deadline &&
      Date.parse(record.event.at) === Math.max(raw, record.previous),
  );
  return record.event;
}

type ProjectionInput = Pick<ProjectInput, "status" | "checks" | "read">;

function recorded(input: ProjectionInput, { publications }: Activity) {
  const { status } = input;
  const checks = checksSchema.parse(input.checks);
  requireValid(
    checks.shiftId === status.shiftId &&
      checks.output === status.plan.output &&
      checks.publications.length === publications.size &&
      checks.publications.filter((row) => !row.round).length <=
        status.plan.prLimit,
  );
  for (const row of checks.publications) {
    const { slot, round, changeRef, gateRef } = row;
    const event = linkedEvent(
      publications.get(slot + ".draft." + round),
      row.updated,
      status,
    );
    const work = scheduledWork(status, slot);
    requireValid(
      slot <= status.slot &&
        row.module === work.module &&
        row.timezone === work.timezone &&
        event.inputDigest === row.key &&
        event.message === "Publication " + row.state &&
        event.resultRef === (gateRef ?? changeRef) &&
        (round !== 0 || row.parent === status.plan.target.baseSha),
    );
  }
  return checks;
}

function reviewFor(
  study: Study,
  ref: string,
  entries: readonly Publication[],
): Review {
  const first = entries[0];
  // Reaching the draft limit or an existing branch can leave only local proof.
  if (!first) return "local";

  const { finding } = study;
  requireValid(
    finding?.proof.verdict === "verified" &&
      first.studyRef === ref &&
      first.mutationIds.includes(finding.mutation.id),
  );

  // A repair has its own study. Never attribute its gate to this patch.
  if (entries.length > 1) return "attention";
  if (first.gate?.status === "ready") return "ready";
  return ["prepared", "pushed", "draft", "pending"].includes(first.state)
    ? "pending"
    : "attention";
}

function makeProof(
  envelope: z.infer<typeof envelopeSchema>,
  slot: number,
  mutationId: string,
  expected: Reference,
  study: Study,
  observations: Proof["observations"],
): Proof {
  const mutation = study.mutations.find((m) => m.id === mutationId);
  const finding =
    study.finding?.mutation.id === mutationId ? study.finding : null;
  const verified = finding?.proof.verdict === "verified";
  const recheck = recheckFor(study, mutationId);
  return proofSchema.parse({
    ...envelope,
    slot,
    mutationId,
    studyRef: expected.ref,
    module: expected.module,
    timezone: expected.timezone,
    mutation,
    baseline: study.baseline,
    reportDigest: study.reportDigest,
    finding,
    property: verified ? study.property : null,
    holdout: verified ? study.holdout : null,
    ...(recheck && { recheck }),
    observations,
  });
}

export class SettlementIndex {
  count = 0;
  readonly refs = new Map<number, Reference>();
  readonly blockers: Report["blockers"] = [];
  readonly population = new Population();
  private localOnly = false;
  private cached?: ReturnType<Population["finish"]>;

  add(
    raw: unknown,
    { status, read, checks }: ProjectionInput,
    scopes: Activity["scopes"],
  ): void {
    const result = resultSchema.parse(raw);
    const slot = this.count;
    requireValid(
      slot < status.planned &&
        slot < status.accepted + status.blocked &&
        result.slot === slot,
    );

    const event = linkedEvent(scopes.get(slot), result.at, status);
    const work = scheduledWork(status, slot);
    const { reason, ref } = result;
    requireValid(
      result.at <= (status.ended ?? status.updated) &&
        event.jobId === slot + ".scope" &&
        event.module === work.module &&
        event.timezone === work.timezone &&
        event.inputDigest === status.digest &&
        (event.resultRef ?? null) === ref &&
        (ref === null) !== (reason === null),
    );

    const entries = checks.publications.filter((row) => row.slot === slot);
    if (ref !== null) {
      requireValid(
        event.message === "Study committed" &&
          event.outcome === "succeeded" &&
          this.refs.size < status.accepted,
      );
      const expected = { ref, ...work };
      const study = readStudy(read, status.shiftId, expected);
      requireValid(!!study.localScan === this.localOnly);
      const review = reviewFor(study, ref, entries);

      this.population.add(slot, study, review);
      this.refs.set(slot, expected);
      this.cached = undefined;
    } else {
      requireValid(
        reason &&
          event.message === `Study blocked (${reason})` &&
          event.outcome === "inconclusive" &&
          entries.length === 0 &&
          this.count - this.refs.size < status.blocked,
      );
      if (
        reason === "offline" ||
        (reason === "uncertain" && status.plan.onUncertainModel)
      ) {
        const expected = reason === "offline" ? 0 : 1;
        requireValid(
          !this.localOnly &&
            !!status.schedule &&
            (reason !== "offline" || status.plan.onForkUnavailable) &&
            status.totals.unknown === expected &&
            status.totals.reservedRequests === expected,
        );
        this.localOnly = true;
      }
      if (this.blockers.length < 10) {
        this.blockers.push({ slot, ...work, reason });
      }
    }
    this.count++;
  }

  finish() {
    return (this.cached ??= this.population.finish());
  }
}

function validatePlan(status: Status) {
  const plan = planSchema.parse(status.plan);
  const schedule = scheduleSchema.optional().parse(status.schedule);
  requireValid(
    validSchedule({ plan, schedule }) &&
      fingerprint(plan) === status.digest &&
      status.repo === plan.target.repoId &&
      status.planned === workCount(plan) &&
      status.deadline === status.created + plan.durationSec * 1000,
  );
}

type Projection = {
  report: Report;
  findings(query: FindingsQuery): FindingsPage;
  proof(slot: number, mutationId: string): Proof;
};

export function beginProjection(
  input: ProjectionInput,
  activity: Activity,
  index: SettlementIndex,
) {
  validatePlan(input.status);
  const frame = {
    status: input.status,
    checks: recorded(input, activity),
    read: input.read.bind(input),
  };
  return {
    add(result: unknown) {
      guarded(() => index.add(result, frame, activity.scopes));
    },
    finish(): Projection {
      return guarded(() => complete(frame, activity, index));
    },
  };
}

function complete(
  { status, checks, read }: ProjectionInput,
  { runtime, pricing, scopes }: Activity,
  index: SettlementIndex,
): Projection {
  const { plan, planned, accepted, blocked } = status;
  const { count, refs, blockers, population } = index;
  // A failed preflight or a draft repair limit can stop on the last saved
  // scope, with later scopes still waiting in the plan.
  const stoppedRepair =
    (status.reason === "deadline" || status.reason === "budget") &&
    plan.output === "draft" &&
    checks.publications.findLast((row) => row.slot === status.slot)?.state ===
      "failed";
  const keptProof =
    status.desired === "end" &&
    (status.reason === "preflight" || stoppedRepair) &&
    status.slot === count - 1 &&
    refs.has(status.slot);
  requireValid(
    count <= planned &&
      (Math.min(count, planned - 1) === status.slot || keptProof) &&
      count === accepted + blocked &&
      count === scopes.size &&
      refs.size === accepted &&
      checks.publications.every(
        (row) => row.slot >= count || refs.has(row.slot),
      ),
  );
  const envelope = envelopeSchema.parse({
    version: 1,
    shiftId: status.shiftId,
    revision: status.revision,
    cursor: status.latest?.seq,
  });
  const { summary, highlights, rows } = index.finish();
  const report = reportSchema.parse({
    ...envelope,
    state: status.state,
    reason: status.reason,
    plan,
    created: status.created,
    ended: status.ended,
    planned,
    accepted,
    blocked,
    remaining: planned - accepted - blocked,
    totals: status.totals,
    pricing,
    runtime,
    summary,
    ...(population.localScans.studies && { localScans: population.localScans }),
    checks,
    highlights,
    blockers,
  });

  return {
    report,

    findings(query: FindingsQuery): FindingsPage {
      return guarded(() =>
        findingsPageSchema.parse({
          ...envelope,
          ...page(rows, query),
        }),
      );
    },

    proof(slot: number, mutationId: string): Proof {
      return guarded(() => {
        const validSlot = proofSchema.shape.slot.parse(slot);
        const validId = proofSchema.shape.mutationId.parse(mutationId);
        requireValid(validSlot < count);
        const expected = refs.get(validSlot);

        requireValid(expected);

        const observations = population
          .observations(validId)
          .filter((o) => o.slot < count);

        // Reject an unrelated mutation before performing any vault read.
        requireValid(
          observations.some(
            (o) => o.slot === validSlot && o.timezone === expected.timezone,
          ),
        );

        // Re-read exactly one original, committed reference. Never use
        // a publication's potentially newer studyRef as proof evidence.
        const study = readStudy(read, envelope.shiftId, expected);

        return makeProof(
          envelope,
          validSlot,
          validId,
          expected,
          study,
          observations,
        );
      });
    },
  };
}

export function projectReport(input: ProjectInput): Projection {
  return guarded(() => {
    const projection = beginProjection(
      input,
      inspectActivity(input),
      new SettlementIndex(),
    );

    const results = Array.from(input.results).sort((a, b) => a.slot - b.slot);

    for (const result of results) projection.add(result);
    return projection.finish();
  });
}
