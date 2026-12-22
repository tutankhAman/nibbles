import { z } from "zod";
import { checksSchema, type Checks } from "../publish/summary";
import {
  findingSchema,
  fingerprint,
  moduleName,
  mutationSchema,
  planSchema,
  proofSchema as contractProofSchema,
  timeZone,
  workCount,
} from "../../../../packages/contracts/src";
import { hash } from "../../../../packages/contracts/src/identity";
import {
  timeline,
  type TimelineEvent,
} from "../../../../packages/contracts/src/timeline";
import type { Totals } from "../../../../packages/storage/src/ledger";
import type {
  Block,
  Queue,
} from "../../../../packages/storage/src/shifts/queue";
import { sampleSchema } from "../../../../packages/workflows/src/bundle";
import {
  confirmsScan,
  localObservation,
} from "../../../../packages/workflows/src/bundle/study";

const count = z.int().nonnegative();
const percentage = z.number().min(0).max(100).nullable();

export const envelopeSchema = z.strictObject({
  version: z.literal(1),
  shiftId: z.uuid(),
  revision: count,
  cursor: count,
});

export const outcomeSchema = z.enum([
  "Killed",
  "Survived",
  "NoCoverage",
  "Timeout",
  "Invalid",
  "Ignored",
  "Mixed",
]);

export const reviewSchema = z.enum([
  "local",
  "ready",
  "pending",
  "attention",
  "none",
]);

export const blockSchema = z.enum([
  "baseline",
  "worker",
  "model",
  "signals",
  "verification",
  "uncertain",
  "offline",
  "attempts",
  "unsupported",
]) satisfies z.ZodType<Block>;

export const totalsSchema = z.strictObject({
  requests: count,
  tokens: count,
  prs: count,
  reservedRequests: count,
  reservedTokens: count,
  reservedPrs: count,
  unknown: count,
  estimatedUsdMicros: count,
  coveredUsdMicros: count,
}) satisfies z.ZodType<Totals>;

export const pricingSchema = z.strictObject({
  pricedRequests: count,
  coveredRequests: count,
  unpricedRequests: count,
});

export const breakSchema = z.strictObject({
  seq: count,
  at: timeline.shape.at,
  kind: z.enum(["command", "interruption", "recovery", "state"]),
  message: timeline.shape.message,
  gapMs: count.optional(),
});

export const runtimeSchema = z.strictObject({
  elapsedMs: count,
  longestMs: count,
  gapMs: count,
  interruptions: count,
  interventions: count,
  recoveries: count,
  breaks: z.array(breakSchema).max(10),
});

export const summarySchema = z
  .strictObject({
    total: count,
    killed: count,
    survived: count,
    uncovered: count,
    timeout: count,
    invalid: count,
    ignored: count,
    detected: count,
    testsAdded: count,
    remaining: count,
    before: percentage,
    after: percentage,
    mixed: count,
    eligible: count,
    needsReview: count,
  })
  .refine(
    (s) =>
      s.eligible === s.killed + s.survived + s.uncovered &&
      s.total === s.eligible + s.timeout + s.invalid + s.ignored + s.mixed &&
      s.remaining === s.survived - s.detected &&
      s.needsReview <= s.total,
  )
  .refine(
    (s) =>
      s.before === percent(s.killed, s.eligible) &&
      s.after === percent(s.killed + s.detected, s.eligible),
  );

export function percent(n: number, eligible: number) {
  return eligible ? (100 * n) / eligible : null;
}
export const findingRowSchema = z
  .strictObject({
    slot: count,
    module: moduleName,
    timezone: timeZone,
    mutationId: mutationSchema.shape.id,
    outcome: outcomeSchema,
    review: reviewSchema,
    verdict: z.enum(["verified", "rejected", "inconclusive"]).nullable(),
    testId: hash.nullable(),
    title: z
      .string()
      .min(3)
      .max(64)
      .regex(/^[A-Za-z][A-Za-z0-9 ,.'-]*[A-Za-z0-9.]$/)
      .nullable(),
    operator: z.string().min(1).max(128),
    line: z.int().positive(),
    zones: z.int().min(1).max(64),
  })
  .refine(
    (r) =>
      (r.verdict === null) === (r.title === null) &&
      (r.verdict === null) === (r.testId === null) &&
      (!["local", "ready", "pending"].includes(r.review) ||
        r.verdict === "verified"),
  );

export const blockerSchema = z.strictObject({
  slot: count,
  module: moduleName,
  timezone: timeZone,
  reason: blockSchema,
});

const localScans = z
  .strictObject({
    studies: z.int().positive(),
    controls: count,
    survivors: count,
    unconfirmed: count,
  })
  .refine(
    (s) =>
      s.controls <= s.studies &&
      s.survivors <= s.studies &&
      s.unconfirmed <= s.controls + s.survivors,
  );

export const reportSchema = z
  .strictObject({
    ...envelopeSchema.shape,
    state: z.enum([
      "preparing",
      "running",
      "pausing",
      "paused",
      "recovering",
      "draining",
      "completed",
      "partial",
      "failed",
    ]),
    reason: z
      .enum([
        "user",
        "deadline",
        "budget",
        "storage",
        "preflight",
        "scope",
        "worker",
        "clock",
      ])
      .nullable(),
    plan: planSchema,
    created: count,
    ended: count.nullable(),
    planned: count,
    accepted: count,
    blocked: count,
    remaining: count,
    totals: totalsSchema,
    pricing: pricingSchema,
    runtime: runtimeSchema,
    summary: summarySchema,
    localScans: localScans.optional(),
    checks: checksSchema,
    highlights: z.array(findingRowSchema).max(10),
    blockers: z.array(blockerSchema).max(10),
  })
  .refine(
    (r) =>
      !r.localScans ||
      (r.blocked > 0 &&
        r.localScans.studies <= r.accepted &&
        ((r.plan.onUncertainModel === "scan" &&
          r.totals.unknown === 1 &&
          r.totals.reservedRequests === 1) ||
          (r.plan.onForkUnavailable === "scan" &&
            r.totals.unknown === 0 &&
            r.totals.reservedRequests === 0 &&
            r.totals.reservedTokens === 0))),
  )
  .refine(
    (r) =>
      r.accepted + r.blocked + r.remaining === r.planned &&
      r.planned === workCount(r.plan) &&
      r.highlights.length <= r.summary.total &&
      r.blockers.length <= r.blocked &&
      [...r.highlights, ...r.blockers].every((i) => i.slot < r.planned),
  )
  .refine(
    (r) =>
      r.checks.shiftId === r.shiftId &&
      r.checks.output === r.plan.output &&
      r.pricing.pricedRequests + r.pricing.unpricedRequests ===
        r.totals.requests &&
      r.pricing.coveredRequests <= r.totals.requests,
  )
  .refine(
    (r) =>
      r.runtime.longestMs <= r.runtime.elapsedMs &&
      r.runtime.gapMs <= r.runtime.elapsedMs &&
      (r.ended === null || r.ended - r.created === r.runtime.elapsedMs),
  );
export const findingsQuerySchema = z.strictObject({
  offset: count,
  limit: z.int().min(1).max(100),
  module: moduleName.optional(),
  metric: z.enum(["tested", "gaps", "verified", "review"]).optional(),
  outcome: outcomeSchema.optional(),
  review: reviewSchema.optional(),
});

export const findingsPageSchema = z
  .strictObject({
    ...envelopeSchema.shape,
    offset: count,
    total: count,
    items: z.array(findingRowSchema).max(100),
  })
  .refine(
    (p) =>
      p.items.length <= Math.max(0, p.total - p.offset) &&
      new Set(p.items.map((i) => i.mutationId)).size === p.items.length,
  );

const propertySchema = z.strictObject({
  seed: z.literal(1729),
  original: sampleSchema,
  mutant: sampleSchema,
});
const baselineSchema = contractProofSchema.shape.runs.element
  .omit({ stage: true, mutationId: true })
  .extend({ detail: z.enum(["", "Tests passed"]) })
  .refine((r) => r.outcome === "passed" && r.passed > 0 && !r.failed);
const holdoutSchema = z.strictObject({
  mutationId: hash,
  outcome: z.enum([
    "already-detected",
    "generalized",
    "missed",
    "inconclusive",
  ]),
});
const observation = z
  .strictObject({
    slot: count,
    timezone: timeZone,
    outcome: mutationSchema.shape.status,
    verdict: findingRowSchema.shape.verdict,
    testId: hash.nullable(),
    confirmed: z.boolean().optional(),
  })
  .refine(
    (s) =>
      (s.confirmed === undefined ||
        (!s.verdict && (s.outcome === "Killed" || s.outcome === "Survived"))) &&
      (s.testId === null) === (s.verdict === null) &&
      (!s.verdict || s.outcome === "Survived"),
  );
export const proofSchema = z
  .strictObject({
    ...envelopeSchema.shape,
    slot: count,
    mutationId: mutationSchema.shape.id,
    studyRef: hash,
    module: moduleName,
    timezone: timeZone,
    mutation: mutationSchema,
    baseline: baselineSchema,
    reportDigest: hash,
    finding: findingSchema.nullable(),
    property: propertySchema.nullable(),
    holdout: holdoutSchema.nullable(),
    recheck: z
      .strictObject({
        run: contractProofSchema.shape.runs.element.omit({
          stage: true,
          mutationId: true,
        }),
        confirmed: z.boolean(),
      })
      .optional(),
    observations: z.array(observation).min(1).max(64),
  })
  .refine(
    ({ recheck, finding, module, baseline, mutation }) =>
      !recheck ||
      (!finding &&
        localObservation(module).safeParse(recheck.run).success &&
        confirmsScan(
          mutation.status === "Killed" ? "control" : "survivor",
          baseline,
          recheck.run,
        ) === recheck.confirmed),
  )
  .refine(
    ({ observations, slot, timezone, mutation, finding, recheck }) =>
      new Set(observations.map((o) => o.slot)).size === observations.length &&
      new Set(observations.map((o) => o.timezone)).size ===
        observations.length &&
      observations.some(
        (o) =>
          o.slot === slot &&
          o.confirmed === recheck?.confirmed &&
          o.timezone === timezone &&
          o.outcome === mutation.status &&
          o.verdict === (finding?.proof.verdict ?? null) &&
          o.testId === (finding?.patch.testId ?? null),
      ),
  )
  .refine(
    (p) =>
      p.mutation.id === p.mutationId &&
      p.mutation.module === p.module &&
      (!p.finding ||
        (fingerprint(p.finding.mutation) === fingerprint(p.mutation) &&
          !!p.finding.proof.runs[0] &&
          fingerprint(p.finding.proof.runs[0]) ===
            fingerprint({
              ...p.baseline,
              mutationId: p.mutationId,
              stage: "baseline",
            }))),
  )
  .refine(
    (p) =>
      (!p.holdout && !p.property) ||
      (p.finding?.proof.verdict === "verified" &&
        (!p.property || p.module === "isWithinInterval") &&
        p.holdout?.mutationId !== p.mutationId),
  )
  .refine((p) => Buffer.byteLength(JSON.stringify(p)) <= 512 * 1024);

export type Report = z.infer<typeof reportSchema>;
export type FindingsQuery = z.infer<typeof findingsQuerySchema>;
export type FindingRow = z.infer<typeof findingRowSchema>;
export type FindingsPage = z.infer<typeof findingsPageSchema>;
export type Proof = z.infer<typeof proofSchema>;

export type ProjectInput = Readonly<{
  status: Readonly<NonNullable<ReturnType<Queue["status"]>>>;
  results: Iterable<ReturnType<Queue["results"]>[number]>;
  events: Iterable<TimelineEvent>;
  read(ref: string): unknown;
  checks: Checks;
}>;
