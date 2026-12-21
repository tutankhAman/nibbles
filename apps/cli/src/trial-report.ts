import { relative } from "node:path";
import type { Study } from "../../../packages/workflows/src/bundle";
import {
  summarize,
  type TrialTest,
} from "../../../packages/workflows/src/proof";

export type TrialOutput = {
  dataRoot: string;
  out: (line: string) => void;
  progress: (line: string) => void;
};
type Summary = ReturnType<typeof summarize>;

export function withReplayProgress(
  test: TrialTest,
  progress: (line: string) => void,
): TrialTest {
  let cleanRuns = 0;
  return (module, options) => {
    if (options?.quality) progress("Regression · New test and quality checks");
    else if (options?.mutation && options.testSource)
      progress("Changed    · New test on mutation");
    else if (options?.mutation)
      progress("Survivor   · Original tests on exact mutation");
    else if (options?.testSource)
      progress(`Clean      · New test on original ${++cleanRuns}/2`);
    else progress("Baseline   · Original tests");
    return test(module, options);
  };
}

const checks = {
  baseline: "Original tests",
  survivor: "Original tests on mutation",
  clean: "New test on original",
  repeat: "Repeat on original",
  changed: "New test on mutation",
  regression: "Regression and quality",
};

function describe(study: Study, totals: Summary) {
  const { finding } = study;
  if (finding?.proof.verdict === "verified") return "Verified locally";
  if (finding) return `${finding.proof.verdict} · ${finding.proof.reason}`;
  if (!totals.total) return "No mutations found";
  if (!totals.killed)
    return totals.uncovered ? "No covered mutations" : "No measured mutations";
  if (totals.uncovered) return "No survivors among covered mutations";
  return "No surviving mutations";
}

function detections(io: TrialOutput, summary: Summary) {
  const { killed, survived, uncovered, detected, timeout, ignored, invalid } =
    summary;
  const total = killed + survived + uncovered;
  if (total)
    io.out(
      `Caught · ${killed}/${total} original · ${detected} newly verified · ${killed + detected}/${total} total`,
    );
  if (uncovered || timeout || ignored || invalid)
    io.out(
      `${uncovered} uncovered · Excluded ${timeout} ${timeout === 1 ? "timeout" : "timeouts"}, ${invalid} invalid, ${ignored} ignored`,
    );
}

// Only display a short, module-local assertion. Replay results come from
// fresh workers, so the saved study's validation cannot cover this text.
function safeAssertion(module: string, detail: string) {
  if (detail.length > 100 || !detail.startsWith(`src/${module}/test.ts:`))
    return false;
  const match =
    /^src\/\w+\/test\.ts:[1-9]\d*:[1-9]\d* · expected (\S+) to be (\S+)$/.exec(
      detail,
    );
  const scalar = /^(?:true|false|[+-]?\d{1,16}(?:\.\d{1,12})?)$/;
  return match && scalar.test(match[1]) && scalar.test(match[2]);
}

function counts({ passed, failed, skipped }: Study["baseline"]) {
  return `${passed} passed, ${failed} failed, ${skipped} skipped`;
}

function matrix(io: TrialOutput, study: Study) {
  if (!study.finding) {
    io.out(`Original tests · ${counts(study.baseline)}`);
    return;
  }
  const { mutation, patch, proof } = study.finding;
  io.out(
    `Mutation ${mutation.id.slice(0, 12)} · index.ts line ${mutation.start.line}`,
  );
  io.out(`Test · ${patch.title}`);
  for (const run of proof.runs) {
    const intended =
      run.stage === "changed" &&
      run.outcome === "assertion" &&
      (proof.verdict === "verified" || proof.runs.length === 6);
    const status = intended ? "intended failure" : run.outcome;
    io.out(
      `${checks[run.stage].padEnd(27)} ${status.padEnd(17)} ${counts(run)}`,
    );
    if (
      intended &&
      proof.verdict === "verified" &&
      safeAssertion(study.module, run.detail)
    )
      io.out(run.detail);
  }
}

function extraChecks(io: TrialOutput, { property, holdout }: Study) {
  if (holdout)
    io.out(`Holdout ${holdout.mutationId.slice(0, 12)} · ${holdout.outcome}`);
  if (property) {
    const sample = (s: typeof property.original) =>
      `${s.failed ? "failed" : "passed"} (${s.numRuns} ${s.numRuns === 1 ? "run" : "runs"})`;
    io.out(
      `Property · original ${sample(property.original)} · mutation ${sample(property.mutant)}`,
    );
  }
}

function proofPath(io: TrialOutput, runId: string, studyPath: string) {
  const path = relative(io.dataRoot, studyPath);
  const prefix = `runs/${runId}/`;
  const bundle = path.startsWith(prefix) ? path.slice(prefix.length) : path;
  if (!/^[a-f0-9]{64}\/study\.json$/.test(bundle)) {
    io.out("Proof · supplied study.json");
    return;
  }
  if (path !== bundle) io.out(`Proof (data) · ${prefix}`);
  io.out(`${path === bundle ? "Proof (data) · " : "               "}${bundle}`);
}

export function report(
  io: TrialOutput,
  json: boolean,
  study: Study,
  studyPath: string,
) {
  const { finding, shiftId: runId } = study;
  const summary = summarize(study.mutations, finding ? [finding] : []);
  const verdict = finding?.proof.verdict ?? "no-survivors";
  const ok = verdict === "verified" || !finding;
  if (json) {
    io.out(
      JSON.stringify({
        runId,
        studyPath,
        verdict,
        summary,
        module: study.module,
        timezone: study.timezone,
        ...(!ok && { step: "proof", error: finding?.proof.reason }),
      }),
    );
    return ok ? 0 : 1;
  }
  io.out(`Nibbles · ${describe(study, summary)} · ${runId.slice(0, 8)}`);
  io.out(`${study.module} · ${study.timezone}`);
  detections(io, summary);
  matrix(io, study);
  extraChecks(io, study);
  proofPath(io, runId, studyPath);
  return ok ? 0 : 1;
}
