import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import {
  proposalSchema,
  renderTest,
  type propose,
} from "../../../adapters/src/engineer";
import {
  hasRankingMetrics,
  rankSurvivors,
  signalsSchema,
  type Signals,
} from "../../../adapters/src/signals";
import {
  digest,
  findingSchema,
  forkBase,
  moduleName,
  mutationSchema,
  proofSchema,
  shiftSchema,
  timeZone,
  type Finding,
  type Mutation,
} from "../../../contracts/src";
import type { holdout, Observation } from "../proof";
import type { Focus } from "../trial-graph";

export type Study = {
  version: 1;
  shiftId: string;
  module: string;
  timezone: string;
  focus: Focus;
  signals: Signals;
  baseline: Observation;
  reportDigest: string;
  mutations: Mutation[];
  localScan?: z.infer<typeof localScan>;
  proposal: Awaited<ReturnType<typeof propose>> | null;
  finding: Finding | null;
  property: { seed: number; original: Sample; mutant: Sample } | null;
  holdout: {
    mutationId: string;
    outcome: Awaited<ReturnType<typeof holdout>>;
  } | null;
};

const run = proofSchema.shape.runs.element;
const hash = run.shape.reportDigest;
const messages = new Set([
  "",
  "Tests passed",
  "Added assertion failed",
  "Tests timed out",
  "Expected test result not observed",
  "Quality checks failed",
  "Invalid test report",
]);
function safeDetail(module: string, detail: string) {
  if (messages.has(detail)) return true;
  if (detail.length > 256 || !detail.startsWith(`src/${module}/test.ts:`))
    return false;
  const frame = /^src\/\w+\/test\.ts:[1-9]\d*:[1-9]\d* · (.+)$/.exec(detail);
  if (!frame) return false;
  if (frame[1] === "Added assertion failed") return true;
  const comparison = /^expected (\S+) to be (\S+)$/.exec(frame[1]);
  const scalar = /^(?:true|false|[+-]?\d{1,16}(?:\.\d{1,12})?)$/;
  return Boolean(
    comparison && scalar.test(comparison[1]) && scalar.test(comparison[2]),
  );
}
function safeReason(reason: string) {
  if (reason === "Detected by the new test") return true;
  const parts = reason.split(": ");
  return (
    parts.length === 2 &&
    run.shape.stage.safeParse(parts[0]).success &&
    (parts[1] === "invalid evidence" ||
      run.shape.outcome.safeParse(parts[1]).success)
  );
}
const observation = run.omit({ stage: true, mutationId: true });
export const baselineSchema = observation
  .extend({ detail: z.enum(["", "Tests passed"]) })
  .refine((r) => r.outcome === "passed" && r.passed > 0 && r.failed === 0);

export const localSignals = signalsSchema.refine((s) =>
  hasRankingMetrics(s, forkBase),
);
const rerun = z.strictObject({ mutationId: hash, run: observation });
const localScan = z.strictObject({
  control: rerun.nullable(),
  survivor: rerun.nullable(),
});

export function confirmsScan(
  kind: keyof z.infer<typeof localScan>,
  baseline: Observation,
  run: Observation,
) {
  if (run.skipped !== baseline.skipped) return false;
  if (kind === "survivor")
    return (
      run.outcome === "passed" && !run.failed && run.passed === baseline.passed
    );
  return (
    run.outcome === "failed" &&
    run.failed > 0 &&
    run.passed + run.failed === baseline.passed
  );
}

export function localCandidates(mutations: Mutation[]) {
  let control: Mutation | undefined;
  for (const m of mutations)
    if (m.status === "Killed" && (!control || m.id < control.id)) control = m;
  const survivor = rankSurvivors(mutations, "calendar").at(0);
  return { control, survivor };
}

export function localRerun(mutation: Mutation) {
  return rerun.extend({
    mutationId: z.literal(mutation.id),
    run: localObservation(mutation.module),
  });
}

export function localObservation(module: string) {
  return observation.refine(
    (r) =>
      safeDetail(module, r.detail) &&
      (r.outcome !== "passed" || (r.passed > 0 && r.failed === 0)),
  );
}

function localEvidence(study: Study, checks: NonNullable<Study["localScan"]>) {
  const candidates = localCandidates(study.mutations);
  return (
    study.focus === "calendar" &&
    localSignals.safeParse(study.signals).success &&
    (["control", "survivor"] as const).every((key) => {
      const mutation = candidates[key];
      return mutation
        ? localRerun(mutation).safeParse(checks[key]).success
        : checks[key] === null;
    })
  );
}
const count = z.int().nonnegative();
export const responseSchema = z.strictObject({
  proposal: proposalSchema,
  model: z.literal("gpt-6.3-astra"),
  usage: z.strictObject({
    inputTokens: count,
    outputTokens: count,
    estimatedUsdMicros: count.nullable(),
    coveredUsdMicros: count.nullable(),
  }),
});

const timestamp = z
  .int()
  .min(-8_640_000_000_000_000)
  .max(8_639_999_999_999_999);
const interval = z
  .strictObject({ start: timestamp, end: timestamp })
  .refine(({ start, end }) => start <= end);
export const sampleSchema = z
  .strictObject({
    failed: z.boolean(),
    numRuns: z.int().min(1).max(100),
    counterexample: interval.nullable(),
    reportDigest: hash,
  })
  .refine(({ failed, numRuns, counterexample }) =>
    failed
      ? counterexample !== null
      : counterexample === null && numRuns === 100,
  );
export type Sample = z.infer<typeof sampleSchema>;

function matchesTest(
  { patch }: Finding,
  { proposal }: NonNullable<Study["proposal"]>,
) {
  const preamble = `import { expect, it } from "vitest";\nimport { ${patch.module} } from "./index.ts";\n`;
  const { testSource, title } = renderTest(patch.module, preamble, proposal);
  return (
    patch.title === title &&
    patch.testId === digest(testSource.slice(preamble.length))
  );
}

function matchesProof({ proof, mutation }: Finding, base: Observation) {
  const stages = run.shape.stage.options;
  return (
    isDeepStrictEqual(proof.runs[0], {
      ...base,
      stage: "baseline",
      mutationId: mutation.id,
    }) &&
    safeReason(proof.reason) &&
    proof.runs.every(
      (r, i) => r.stage === stages[i] && safeDetail(mutation.module, r.detail),
    )
  );
}

function validExtras(
  finding: Finding,
  property: Study["property"],
  holdout: Study["holdout"],
  population: Map<string, Mutation>,
) {
  if (finding.proof.verdict !== "verified") return !property && !holdout;
  if (property && finding.mutation.module !== "isWithinInterval") return false;
  if (!holdout) return true;
  if (holdout.mutationId === finding.mutation.id) return false;
  const status = population.get(holdout.mutationId)?.status;
  return status === "Killed" || status === "Survived";
}

export function scanPopulation(module: string, mutations: Mutation[]) {
  const population = new Map(mutations.map((m) => [m.id, m]));
  if (
    population.size !== mutations.length ||
    mutations.some(
      (m) =>
        m.module !== module || m.sourceDigest !== mutations[0].sourceDigest,
    )
  )
    return;
  return population;
}

function linked(study: Study) {
  const { module, mutations, proposal, finding, baseline, property, holdout } =
    study;
  const population = scanPopulation(module, mutations);
  if (!population) return false;
  if (study.localScan && (finding || !localEvidence(study, study.localScan)))
    return false;
  if (!finding) return !proposal && !property && !holdout;
  const { mutation } = finding;
  return (
    proposal !== null &&
    mutation.status === "Survived" &&
    isDeepStrictEqual(population.get(mutation.id), mutation) &&
    validExtras(finding, property, holdout, population) &&
    matchesProof(finding, baseline) &&
    matchesTest(finding, proposal)
  );
}

const schema = z
  .strictObject({
    version: shiftSchema.shape.version,
    shiftId: shiftSchema.shape.shiftId,
    module: moduleName,
    timezone: timeZone,
    focus: z.enum(["boundary", "calendar", "comparison", "conversion"]),
    signals: signalsSchema,
    baseline: baselineSchema,
    reportDigest: hash,
    mutations: z.array(mutationSchema),
    localScan: localScan.optional(),
    proposal: responseSchema.nullable(),
    finding: findingSchema.nullable(),
    property: z
      .strictObject({
        seed: z.literal(1729),
        original: sampleSchema,
        mutant: sampleSchema,
      })
      .nullable(),
    holdout: z
      .strictObject({
        mutationId: hash,
        outcome: z.enum([
          "already-detected",
          "generalized",
          "missed",
          "inconclusive",
        ]),
      })
      .nullable(),
  })
  .refine(linked);

export function parseStudy(value: unknown): Study {
  try {
    return schema.parse(value);
  } catch {
    throw new Error("Invalid study");
  }
}
