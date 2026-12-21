import {
  digest,
  findingSchema,
  fingerprint,
  mutationSchema,
  patchSchema,
  parseAppend,
  proofSchema,
  type Finding,
  type Mutation,
  type Patch,
  type Proof,
  type Run,
} from "../../contracts/src";

export type Observation = Omit<Run, "stage" | "mutationId">;
export type TrialTest = (
  module: string,
  options?: {
    mutation?: Mutation;
    testSource?: string;
    title?: string;
    quality?: boolean;
  },
) => Promise<Observation>;

const observationSchema = proofSchema.shape.runs.element.omit({
  stage: true,
  mutationId: true,
});

function appendBlock(patch: Patch) {
  const change = parseAppend(patch.diff, patch.path);
  if (!change) throw new Error("Expected an append-only test patch");
  return change;
}

function checkPatch(
  mutation: Mutation,
  patch: Patch,
  source: string,
  original?: string,
) {
  if (patch.module !== mutation.module || !patch.title.trim())
    throw new Error("Invalid test target");
  const { oldLine, newLine, context, block } = appendBlock(patch);
  const before = original ?? source.slice(0, -block.length);
  const lines = before.split("\n");
  const first = lines.length - context.length;
  if (
    lines.at(-1) !== "" ||
    first < 1 ||
    oldLine !== first - Number(!context.length) ||
    newLine !== first ||
    context.some((line, i) => line !== lines[first - 1 + i])
  )
    throw new Error("Patch does not match test context");
  if (
    !block.trim() ||
    source !== before + block ||
    digest(before) !== patch.beforeDigest ||
    digest(source) !== patch.afterDigest
  )
    throw new Error("Test content mismatch");
}

function clean(run: Observation) {
  return run.outcome === "passed" && run.passed > 0 && run.failed === 0;
}
function detected(run: Observation, base: Observation) {
  // The runner classifies an assertion only for the requested title.
  return (
    run.outcome === "assertion" &&
    run.failed === 1 &&
    run.passed === base.passed &&
    run.skipped === base.skipped
  );
}
function failure(
  stage: Run["stage"],
  run: Observation,
  base: Observation,
): Proof["verdict"] | undefined {
  if (run.outcome === "invalid" || run.outcome === "timeout")
    return "inconclusive";
  if (stage === "changed") {
    if (detected(run, base)) return;
    return run.skipped !== base.skipped ? "inconclusive" : "rejected";
  }
  if (
    stage === "survivor" &&
    (run.outcome === "assertion" || run.outcome === "failed")
  )
    return "rejected";
  const expected =
    base.passed + Number(stage !== "baseline" && stage !== "survivor");
  if (!clean(run) || run.passed !== expected || run.skipped !== base.skipped)
    return "inconclusive";
}

export async function verifyTest(
  test: TrialTest,
  mutation: Mutation,
  patch: Patch,
  originalTest: string,
  testSource: string,
  baseline?: Observation,
): Promise<Finding> {
  mutation = mutationSchema.parse(mutation);
  patch = patchSchema.parse(patch);
  if (mutation.status !== "Survived") throw new Error("Expected a survivor");
  checkPatch(mutation, patch, testSource, originalTest);
  const ids = { mutationId: mutation.id, patchId: patch.id };
  const runs: Run[] = [];
  function finish(verdict: Proof["verdict"], reason: string): Finding {
    const proof = proofSchema.parse({
      version: 1,
      ...ids,
      runs,
      verdict,
      reason,
    });
    return findingSchema.parse({
      version: 1,
      id: fingerprint(ids),
      mutation,
      patch,
      proof,
    });
  }
  const name = mutation.module;
  const options = { testSource, title: patch.title };
  const steps = [
    ["baseline", () => (baseline === undefined ? test(name) : baseline)],
    ["survivor", () => test(name, { mutation })],
    ["clean", () => test(name, { ...options })],
    ["repeat", () => test(name, { ...options })],
    ["changed", () => test(name, { ...options, mutation })],
    ["regression", () => test(name, { ...options, quality: true })],
  ] as const;
  for (const [stage, execute] of steps) {
    const result = observationSchema.safeParse(await execute());
    if (!result.success)
      return finish("inconclusive", `${stage}: invalid evidence`);
    const run = result.data;
    runs.push({ ...run, stage, mutationId: ids.mutationId });
    const verdict = failure(stage, run, runs[0]);
    if (verdict) return finish(verdict, `${stage}: ${run.outcome}`);
  }
  return finish("verified", "Detected by the new test");
}

export async function holdout(
  test: TrialTest,
  hidden: Mutation,
  patch: Patch,
  testSource: string,
): Promise<"already-detected" | "generalized" | "missed" | "inconclusive"> {
  hidden = mutationSchema.parse(hidden);
  patch = patchSchema.parse(patch);
  checkPatch(hidden, patch, testSource);
  const initial = observationSchema.safeParse(
    await test(hidden.module, { mutation: hidden }),
  );
  if (!initial.success) return "inconclusive";
  const base = initial.data;
  if (
    (base.outcome === "assertion" || base.outcome === "failed") &&
    base.failed > 0
  )
    return "already-detected";
  if (!clean(base)) return "inconclusive";
  const result = observationSchema.safeParse(
    await test(hidden.module, {
      mutation: hidden,
      testSource,
      title: patch.title,
    }),
  );
  if (!result.success) return "inconclusive";
  const run = result.data;
  if (detected(run, base)) return "generalized";
  if (
    clean(run) &&
    run.passed === base.passed + 1 &&
    run.skipped === base.skipped
  )
    return "missed";
  return "inconclusive";
}

export function summarize(mutations: Mutation[], findings: Finding[]) {
  const population = new Map<string, Mutation["status"]>();
  const counts = {
    Killed: 0,
    Survived: 0,
    NoCoverage: 0,
    Timeout: 0,
    Invalid: 0,
    Ignored: 0,
  };
  for (const record of mutations) {
    const { id, status } = mutationSchema.parse(record);
    const previous = population.get(id);
    if (previous === status) continue;
    if (previous !== undefined) throw new Error("Conflicting mutation status");
    population.set(id, status);
    counts[status]++;
  }
  const detections = new Set<string>();
  const tests = new Set<string>();
  for (const record of findings) {
    const { mutation, patch, proof } = findingSchema.parse(record);
    if (
      mutation.status !== "Survived" ||
      population.get(mutation.id) !== "Survived"
    )
      throw new Error("Finding not linked to a known survivor");
    if (proof.verdict !== "verified") continue;
    if (
      !proof.runs[0].passed ||
      !patch.title.trim() ||
      !appendBlock(patch).block.trim()
    )
      throw new Error("Missing verification evidence");
    detections.add(mutation.id);
    tests.add(patch.testId);
  }
  const {
    Killed: killed,
    Survived: survived,
    NoCoverage: uncovered,
    Timeout: timeout,
    Invalid: invalid,
    Ignored: ignored,
  } = counts;
  const eligible = killed + survived + uncovered;
  const detected = detections.size;
  const percent = (n: number) => (eligible ? (100 * n) / eligible : null);
  return {
    total: population.size,
    killed,
    survived,
    uncovered,
    timeout,
    invalid,
    ignored,
    detected,
    testsAdded: tests.size,
    remaining: survived - detected,
    before: percent(killed),
    after: percent(killed + detected),
  };
}
