import { z } from "zod";
import { digest, fingerprint, hash, moduleName, target } from "./identity";

const version = z.literal(1);
const position = z.strictObject({
  line: z.int().positive(),
  column: z.int().nonnegative(),
});
const mutationRecord = z.strictObject({
  version,
  id: hash,
  module: moduleName,
  sourceDigest: hash,
  operator: z.string().min(1),
  start: position,
  end: position,
  replacement: z.string(),
  status: z.enum([
    "Killed",
    "Survived",
    "Timeout",
    "NoCoverage",
    "Invalid",
    "Ignored",
  ]),
  reportId: z.string(),
});
type MutationFields = Omit<z.infer<typeof mutationRecord>, "id" | "version">;
function mutationId({
  module,
  sourceDigest,
  operator,
  start,
  end,
  replacement,
}: MutationFields) {
  return fingerprint({
    baseSha: target.baseSha,
    module,
    sourceDigest,
    operator,
    start,
    end,
    replacement,
  });
}
export const mutationSchema = mutationRecord
  .refine(
    ({ start, end }) =>
      start.line < end.line ||
      (start.line === end.line && start.column < end.column),
    "Invalid source range",
  )
  .refine((m) => m.id === mutationId(m), "Mutation ID mismatch");
export type Mutation = z.infer<typeof mutationSchema>;
export function makeMutation(fields: MutationFields): Mutation {
  return mutationSchema.parse({
    ...fields,
    version: 1,
    id: mutationId(fields),
  });
}

export function parseAppend(diff: string, path: string) {
  const lines = diff.split("\n");
  if (lines.shift() !== `diff --git a/${path} b/${path}`) return;
  if (/^index [\da-f]+\.\.[\da-f]+(?: 100644)?$/.test(lines[0])) lines.shift();
  if (lines.shift() !== `--- a/${path}` || lines.shift() !== `+++ b/${path}`)
    return;
  if (lines.pop() !== "") return;
  const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(
    lines.shift() ?? "",
  );
  if (!header) return;
  const context = Number(header[2] ?? 1);
  const oldLine = Number(header[1]);
  const newLine = Number(header[3]);
  if (
    !Number.isSafeInteger(newLine) ||
    newLine !== oldLine + Number(context === 0)
  )
    return;
  if (lines.length !== Number(header[4] ?? 1) || context >= lines.length)
    return;
  if (!lines.every((line, i) => line.startsWith(i < context ? " " : "+")))
    return;
  return {
    oldLine,
    newLine,
    context: lines.slice(0, context).map((line) => line.slice(1)),
    block:
      lines
        .slice(context)
        .map((line) => line.slice(1))
        .join("\n") + "\n",
  };
}

export const patchSchema = z
  .strictObject({
    version,
    id: hash,
    testId: hash,
    module: moduleName,
    path: z.string(),
    beforeDigest: hash,
    afterDigest: hash,
    title: z.string(),
    diff: z.string().refine((text) => Buffer.byteLength(text) < 32768, {
      error: "Patch must be under 32 KiB",
      abort: true,
    }),
  })
  .refine(
    (p) => p.path === `pkgs/core/src/${p.module}/test.ts`,
    "Unexpected test path",
  )
  .refine((p) => p.id === digest(p.diff), "Patch ID mismatch")
  .refine((p) => {
    const block = parseAppend(p.diff, p.path)?.block;
    return block !== undefined && p.testId === digest(block);
  }, "Invalid unified patch or test ID");
export type Patch = z.infer<typeof patchSchema>;

const stages = [
  "baseline",
  "survivor",
  "clean",
  "repeat",
  "changed",
  "regression",
] as const;
const count = z.int().nonnegative();
const runSchema = z.strictObject({
  mutationId: hash,
  stage: z.enum(stages),
  outcome: z.enum(["passed", "assertion", "failed", "timeout", "invalid"]),
  passed: count,
  skipped: count,
  failed: count,
  reportDigest: hash,
  detail: z.string(),
});
export type Run = z.infer<typeof runSchema>;
function verified(runs: Run[]): boolean {
  if (runs.length !== stages.length) return false;
  const baseline = runs[0];
  return (
    baseline.passed > 0 &&
    runs.every((run, i) => {
      const changed = run.stage === "changed";
      return (
        run.stage === stages[i] &&
        run.skipped === baseline.skipped &&
        run.outcome === (changed ? "assertion" : "passed") &&
        run.failed === (changed ? 1 : 0) &&
        run.passed === baseline.passed + Number(i >= 2 && !changed)
      );
    })
  );
}
export const proofSchema = z
  .strictObject({
    version,
    mutationId: hash,
    patchId: hash,
    verdict: z.enum(["verified", "rejected", "inconclusive"]),
    reason: z.string(),
    runs: z.array(runSchema),
  })
  .refine(
    (p) => p.runs.every((r) => r.mutationId === p.mutationId),
    "Run mutation mismatch",
  )
  .refine(
    (p) => p.verdict !== "verified" || verified(p.runs),
    "Invalid verification sequence or counts",
  );
export type Proof = z.infer<typeof proofSchema>;
export const findingSchema = z
  .strictObject({
    version,
    id: hash,
    mutation: mutationSchema,
    patch: patchSchema,
    proof: proofSchema,
  })
  .refine(
    ({ mutation, patch, proof, id }) =>
      (proof.verdict !== "verified" || mutation.status === "Survived") &&
      mutation.module === patch.module &&
      mutation.id === proof.mutationId &&
      patch.id === proof.patchId &&
      id === fingerprint({ mutationId: mutation.id, patchId: patch.id }),
    "Finding identity mismatch",
  );
export type Finding = z.infer<typeof findingSchema>;
