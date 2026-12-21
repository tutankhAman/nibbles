import { renderTest, type Proposal } from "../../../adapters/src/engineer";
import {
  fingerprint,
  mutationSchema,
  patchSchema,
  proofSchema,
  type Finding,
  type Mutation,
  type Patch,
} from "../../../contracts/src";
import { verifyTest, type TrialTest } from "../proof";
import { parseStudy, type Study } from "./study";

type Ports = {
  scan: (
    module: string,
  ) => Promise<{ mutations: Mutation[]; reportDigest: string }>;
  test: TrialTest;
  patch: (
    module: string,
    proposal: Proposal,
  ) => Promise<{ patch: Patch; originalTest: string; testSource: string }>;
};

function selectMutation(
  study: Study,
  target: Mutation,
  scan: Awaited<ReturnType<Ports["scan"]>>,
) {
  proofSchema.shape.runs.element.shape.reportDigest.parse(scan.reportDigest);
  const expected = new Map(study.mutations.map((m) => [m.id, m.status]));
  let selected: Mutation | undefined;
  for (const record of mutationSchema.array().parse(scan.mutations)) {
    if (
      expected.get(record.id) !== record.status ||
      record.module !== study.module ||
      record.sourceDigest !== target.sourceDigest
    )
      throw new Error();
    expected.delete(record.id);
    if (record.id === target.id) selected = record;
  }
  if (expected.size || selected?.status !== "Survived") throw new Error();
  return selected;
}

async function regenerate(
  generate: Ports["patch"],
  proposal: Proposal,
  expected: Patch,
) {
  const { module } = expected;
  const input = structuredClone(proposal);
  const {
    patch: raw,
    originalTest,
    testSource,
  } = await generate(module, input);
  const patch = patchSchema.parse(raw);
  const rendered = renderTest(module, originalTest, proposal);
  if (
    fingerprint(input) !== fingerprint(proposal) ||
    fingerprint(patch) !== fingerprint(expected) ||
    rendered.title !== patch.title ||
    rendered.testSource !== testSource
  )
    throw new Error();
  return { patch, originalTest, testSource: rendered.testSource };
}

export async function replayStudy(
  study: Study,
  ports: Ports,
): Promise<Finding> {
  try {
    const saved = parseStudy(study);
    const { module, proposal, finding } = saved;
    if (!proposal || finding?.proof.verdict !== "verified") throw new Error();
    const mutation = selectMutation(
      saved,
      finding.mutation,
      await ports.scan(module),
    );
    const { patch, originalTest, testSource } = await regenerate(
      ports.patch,
      proposal.proposal,
      finding.patch,
    );
    const fresh = await verifyTest(
      ports.test,
      mutation,
      patch,
      originalTest,
      testSource,
    );
    // A verified proof fixes every stage's counts relative to its baseline.
    const baseline = fresh.proof.runs[0];
    if (
      fresh.proof.verdict !== "verified" ||
      fresh.id !== finding.id ||
      baseline.passed !== saved.baseline.passed ||
      baseline.skipped !== saved.baseline.skipped
    )
      throw new Error();
    return fresh;
  } catch {
    throw new Error("Replay failed");
  }
}
