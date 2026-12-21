import { headSchema, publication } from "../../adapters/src/fork/identity";
import { gateSchema, type Gate } from "../../adapters/src/gate";
import {
  canonicalJson,
  compareCanonical,
  digest,
  fingerprint,
  parseAppend,
} from "../../contracts/src";
import type { Study } from "./bundle/study";
import { group, type Entry } from "./change/candidate";
import { changeSchema, type Change } from "./change/schema";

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
    headSchema.safeParse(change.head).success &&
    gate.branch === publication(change.mutationIds).branch &&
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
