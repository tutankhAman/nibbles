import { headSchema, publication } from "../../adapters/src/fork/identity";
import { gateSchema, type Gate } from "../../adapters/src/gate";
import {
  canonicalJson,
  compareCanonical,
  digest,
  fingerprint,
  parseAppend,
  proofSchema,
  target,
} from "../../contracts/src";
import { parseStudy, responseSchema, type Study } from "./bundle/study";
import { group, type Entry } from "./change/candidate";
import { changeSchema, type Change } from "./change/schema";
import {
  prepareGeneration,
  verifySelection,
  type Ports,
  type Tasks,
} from "./investigate";

function published(entry: Entry, change: Change) {
  const { patch, mutation, study } = entry;
  const [proof] = change.proofs;
  return (
    change.proofs.length === 1 &&
    change.module === study.module &&
    change.timezone === study.timezone &&
    change.path === patch.path &&
    change.beforeDigest === patch.beforeDigest &&
    proof.mutationId === mutation.id &&
    proof.patchId === patch.id &&
    proof.testId === patch.testId &&
    proof.baselinePassed === study.baseline.passed &&
    proof.studyDigest === fingerprint(study) &&
    proof.proofDigest === fingerprint(entry.proof) &&
    fingerprint(proof.proposal) === fingerprint(entry.proposal)
  );
}

function actionable(change: Change, gate: Gate) {
  return (
    gate.status === "failed" &&
    gate.head === change.head &&
    (gate.base ?? target.baseSha) === change.base &&
    headSchema.safeParse(change.head).success &&
    gate.branch === publication(change.mutationIds, change.base).branch &&
    gate.checks.every((c) => c.status === "ready") &&
    gate.sonar.revision === change.head &&
    gate.sonar.status === "failed" &&
    gate.sonar.findings.length > 0
  );
}

function prepare(
  study: Study,
  rawChange: Change,
  rawGate: Gate,
  attempt: number,
) {
  if (attempt !== 1 && attempt !== 2) return;
  try {
    canonicalJson([study, rawChange, rawGate]);
    const [entry] = group([study]);
    const change = changeSchema.parse(rawChange);
    const gate = gateSchema.parse(rawGate);
    if (!published(entry, change) || !actionable(change, gate)) return;
    const original = parseAppend(entry.patch.diff, change.path);
    const addition = parseAppend(change.diff, change.path);
    if (!original || !addition) return;
    // Publication may reformat the appended block while preserving the original file.
    const reformatted = original.block !== addition.block;
    if (reformatted !== (entry.patch.afterDigest !== change.afterDigest))
      return;
    const first = addition.newLine + addition.context.length;
    const last = first + addition.block.split("\n").length - 2;
    if (first !== original.newLine + original.context.length) return;
    const findings = gate.sonar.findings;
    if (
      !findings.every(
        (f) => f.path === change.path && f.line >= first && f.line <= last,
      )
    )
      return;
    const feedback = JSON.stringify({
      instruction:
        "Revise only the previous test to address the SonarQube rules. Keep the same regression and use a different proposal.",
      previous: entry.proposal,
      path: change.path,
      first,
      last,
      findings: findings.sort(
        (a, b) => a.line - b.line || compareCanonical(a.rule, b.rule),
      ),
    });
    if (feedback.length > 4096) return;
    const input = {
      attempt,
      pr: gate.pr,
      branch: gate.branch,
      head: change.head,
      mutationId: entry.mutation.id,
      studyDigest: change.proofs[0].studyDigest,
      changeDigest: fingerprint(change),
      feedbackDigest: digest(feedback),
    };
    return { entry, input, feedback };
  } catch {
    return;
  }
}

export function repairable(
  study: Study,
  change: Change,
  gate: Gate,
  attempt: number,
): boolean {
  return prepare(study, change, gate, attempt) !== undefined;
}

const observation = proofSchema.shape.runs.element.omit({
  stage: true,
  mutationId: true,
});
function freshBaseline(raw: unknown, study: Study) {
  const { data } = observation.safeParse(raw);
  if (
    !data ||
    data.outcome !== "passed" ||
    data.failed !== 0 ||
    data.passed !== study.baseline.passed ||
    data.skipped !== study.baseline.skipped ||
    (data.detail !== "" && data.detail !== "Tests passed")
  )
    throw Error("Original tests changed");
  return data;
}

export async function repair(
  study: Study,
  change: Change,
  gate: Gate,
  attempt: number,
  ports: Ports,
  tasks: Tasks,
): Promise<Study> {
  const plan = prepare(study, change, gate, attempt);
  if (!plan) throw Error("Repair unavailable");
  const { entry, input, feedback } = plan;
  const { module } = entry.study;
  const scoped: Tasks = {
    read: (ref) => tasks.read(ref),
    perform(step, run) {
      return tasks.perform(
        { ...step, key: `repair.${attempt}.${step.key}` },
        run,
        ports.verifyBase,
      );
    },
  };
  const baseline = freshBaseline(
    await scoped.perform(
      {
        key: "baseline",
        role: "verifier",
        summary: "Recheck original tests",
        input,
      },
      async () => freshBaseline(await ports.test(module), entry.study),
    ),
    entry.study,
  );
  const send = await prepareGeneration(ports, entry.mutation, feedback);
  const generated = await scoped.perform(
    {
      key: "engineer",
      charge: "tirion",
      role: "engineer",
      summary: "Revise the reported test",
      input: { ...input, baselineRef: fingerprint(baseline) },
    },
    async () => ({
      proposal: responseSchema.parse(await send()),
    }),
  );
  const proposal = responseSchema.parse(generated.proposal);
  if (fingerprint(proposal.proposal) === fingerprint(entry.proposal))
    throw Error("Unchanged repair");
  const ref = fingerprint(generated);
  const { proposalRef, finding, holdout, property } = await verifySelection(
    ref,
    { module, baseline },
    ports.test,
    ports,
    scoped,
    { scan: entry.study, mutation: entry.mutation, proposal },
  );
  if (
    proposalRef !== ref ||
    finding?.proof.verdict !== "verified" ||
    finding.mutation.id !== entry.mutation.id ||
    finding.patch.beforeDigest !== entry.patch.beforeDigest ||
    finding.patch.testId === entry.patch.testId
  )
    throw Error("Unverified repair");
  return parseStudy({
    ...entry.study,
    baseline,
    proposal,
    finding,
    holdout,
    property,
  });
}
