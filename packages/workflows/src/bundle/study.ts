import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import {
  proposalSchema,
  renderTest,
  type propose,
} from "../../../adapters/src/engineer";
import { signalsSchema, type Signals } from "../../../adapters/src/signals";
import {
  digest,
  findingSchema,
  moduleName,
  mutationSchema,
  proofSchema,
  shiftSchema,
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
const baseline = run
  .omit({ stage: true, mutationId: true })
  .extend({ detail: z.enum(["", "Tests passed"]) })
  .refine((r) => r.outcome === "passed" && r.passed > 0 && r.failed === 0);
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

function validZone(timeZone: string) {
  if (timeZone.length > 128 || !/^[A-Za-z]/.test(timeZone)) return false;
  new Intl.DateTimeFormat("en", { timeZone });
  return true;
}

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

function linked({
  module,
  mutations,
  proposal,
  finding,
  baseline,
  property,
  holdout,
}: Study) {
  const population = new Map(mutations.map((m) => [m.id, m]));
  if (
    population.size !== mutations.length ||
    mutations.some(
      (m) =>
        m.module !== module || m.sourceDigest !== mutations[0].sourceDigest,
    )
  )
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
    timezone: z.string().refine(validZone),
    focus: z.enum(["boundary", "calendar", "comparison", "conversion"]),
    signals: signalsSchema,
    baseline,
    reportDigest: hash,
    mutations: z.array(mutationSchema),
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
