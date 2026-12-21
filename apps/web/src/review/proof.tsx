import { ArrowLeft, Download, FileText } from "lucide-react";
import { count, label, ProofChecks, sameSnapshot, ShiftMeta } from "./context";
import type { ProofProps } from "./types";

type ProofData = ProofProps["proof"];
type Run = NonNullable<ProofData["finding"]>["proof"]["runs"][number];

function outcomeLabel(outcome: ProofData["mutation"]["status"]) {
  if (outcome === "Killed") return "Caught";
  if (outcome === "NoCoverage") return "No coverage";
  return outcome;
}

function replaySummary(
  baseline: ProofData["baseline"],
  survivor: Run | undefined,
  verified: boolean,
): string {
  if (!survivor) return "No replay was recorded.";
  if (survivor.outcome === "failed" || survivor.outcome === "assertion")
    return "Existing tests failed on replay.";
  if (
    survivor.outcome === "passed" &&
    survivor.passed > 0 &&
    survivor.passed === baseline.passed &&
    survivor.failed === 0 &&
    survivor.skipped === baseline.skipped
  )
    return verified
      ? "Existing tests missed the temporary change."
      : "Existing tests passed on replay.";
  return "Replay was inconclusive.";
}

function RunResult({
  title,
  run,
}: {
  title: string;
  run: Run | ProofData["baseline"];
}) {
  const passed = run.outcome === "passed";
  const assertion = run.outcome === "assertion";

  return (
    <div className="ev-run">
      <div className="ev-run-header">
        <h3>{title}</h3>
        <span
          className={`ev-tag ${passed ? "ev-good" : assertion ? "ev-violet" : "ev-warn"}`}
        >
          {passed ? "Passed" : assertion ? "Assertion failed" : run.outcome}
        </span>
      </div>
      <p className="ev-run-counts">
        {count(run.passed)} passed · {count(run.failed)} failed ·{" "}
        {count(run.skipped)} skipped
      </p>
      {run.detail && !passed && (
        <pre className="ev-mono ev-run-detail">{run.detail}</pre>
      )}
    </div>
  );
}

function UnifiedDiff({ diff }: { diff: string }) {
  const lines = Array.from(diff.matchAll(/[^\n]*\n|[^\n]+$/g));

  return (
    <pre
      className="ev-diff ev-mono"
      tabIndex={0}
      aria-label="Unified test diff"
    >
      <code>
        {lines.map((match) => {
          const line = match[0];
          const className =
            line.startsWith("+") && !line.startsWith("+++ ")
              ? "ev-diff-add"
              : line.startsWith("-") && !line.startsWith("--- ")
                ? "ev-diff-remove"
                : line.startsWith("@@")
                  ? "ev-diff-hunk"
                  : undefined;

          return (
            <span key={match.index} className={className}>
              {line}
            </span>
          );
        })}
      </code>
    </pre>
  );
}

export function Proof(props: ProofProps) {
  const { report, proof, sample, onBack, onReport, onProof, onDownload } =
    props;

  const back = (
    <button type="button" className="ev-button" onClick={onBack}>
      <ArrowLeft size={16} aria-hidden="true" />
      Back to findings
    </button>
  );

  if (!sameSnapshot(report, proof)) {
    return (
      <section className="evidence ev-proof" aria-labelledby="ev-proof-title">
        <header className="ev-header">
          <h1 id="ev-proof-title">Proof unavailable</h1>
          <div className="ev-actions">{back}</div>
        </header>
        <p className="ev-panel" role="status">
          The shift has changed. Select a finding to view its current proof.
        </p>
      </section>
    );
  }

  const { finding, mutation, observations, property, holdout } = proof;
  const verified = finding?.proof.verdict === "verified";
  const runs = finding?.proof.runs ?? [];
  const survivor = runs.find((run) => run.stage === "survivor");
  const clean = runs.find((run) => run.stage === "clean");
  const changed = runs.find((run) => run.stage === "changed");
  const remaining = runs.filter(
    (run) =>
      run.stage !== "baseline" &&
      run !== survivor &&
      run !== clean &&
      run !== changed,
  );

  const publication = verified
    ? report.checks.publications.find(
        (item) =>
          item.round === 0 &&
          item.studyRef === proof.studyRef &&
          item.slot === proof.slot &&
          item.mutationIds.includes(proof.mutationId),
      )
    : undefined;
  const mixed = observations.some(({ outcome }) => outcome !== mutation.status);

  return (
    <section className="evidence ev-proof" aria-labelledby="ev-proof-title">
      <header className="ev-header">
        <div>
          <ShiftMeta report={report} sample={sample} />
          <h1 id="ev-proof-title">
            {finding?.patch.title ??
              `${proof.module} · Line ${mutation.start.line}`}
          </h1>
          <div className="ev-verdict">
            <span
              className={`ev-tag ${
                verified || mutation.status === "Killed" ? "ev-good" : "ev-warn"
              }`}
            >
              {verified
                ? "Verified locally"
                : finding
                  ? finding.proof.verdict
                  : outcomeLabel(mutation.status)}
            </span>
            {finding && <span>{finding.proof.reason}</span>}
            {!finding && mutation.status === "Killed" && (
              <span>Existing tests caught the temporary change.</span>
            )}
          </div>
        </div>
        <div className="ev-actions">
          {back}
          {onReport && (
            <button type="button" className="ev-button" onClick={onReport}>
              <FileText size={16} aria-hidden="true" />
              Morning report
            </button>
          )}
          {sample === false && verified && onDownload && (
            <button
              type="button"
              className="ev-button ev-primary"
              onClick={() => onDownload(proof)}
            >
              <Download size={16} aria-hidden="true" />
              Download patch
            </button>
          )}
        </div>
      </header>

      <div className="ev-proof-layout">
        <div className="ev-proof-main">
          <section className="ev-panel">
            <h2>Existing tests</h2>
            {mutation.status === "Survived" && (
              <p className="ev-subtle">
                The initial scan reported a survivor.{" "}
                {replaySummary(proof.baseline, survivor, verified)}
              </p>
            )}
            <div className="ev-run-grid">
              <RunResult title="Original code" run={proof.baseline} />
              {survivor && (
                <RunResult title="Temporary change · replay" run={survivor} />
              )}
            </div>
          </section>

          {finding && (
            <>
              <section className="ev-panel">
                <h2>
                  {verified
                    ? "Verification with the new test"
                    : "Candidate test"}
                </h2>
                <div className="ev-run-grid">
                  {clean ? (
                    <RunResult title="Original code" run={clean} />
                  ) : (
                    <div className="ev-run">
                      <h3>Original code</h3>
                      <p className="ev-subtle">No recorded run</p>
                    </div>
                  )}
                  {changed ? (
                    <RunResult title="Temporary change" run={changed} />
                  ) : (
                    <div className="ev-run">
                      <h3>Temporary change</h3>
                      <p className="ev-subtle">No recorded run</p>
                    </div>
                  )}
                </div>
                {remaining.length > 0 && (
                  <details className="ev-run-details">
                    <summary>
                      Additional recorded runs ({remaining.length})
                    </summary>
                    <div className="ev-run-grid">
                      {remaining.map((run) => (
                        <RunResult
                          key={`${run.stage}-${run.reportDigest}`}
                          title={label(run.stage)}
                          run={run}
                        />
                      ))}
                    </div>
                  </details>
                )}
              </section>

              <section className="ev-panel ev-patch">
                <h2>Test patch</h2>
                <p className="ev-mono ev-subtle">{finding.patch.path}</p>
                <UnifiedDiff diff={finding.patch.diff} />
              </section>
            </>
          )}
        </div>

        <aside className="ev-proof-side" aria-label="Proof context">
          <section className="ev-panel">
            <h2>Mutation</h2>
            <dl className="ev-facts">
              <dt>Module</dt>
              <dd className="ev-mono">{proof.module}</dd>
              <dt>Time zone</dt>
              <dd>{proof.timezone}</dd>
              <dt>Source</dt>
              <dd>
                Line {mutation.start.line} · Column {mutation.start.column}
              </dd>
              <dt>Operator</dt>
              <dd className="ev-mono">{mutation.operator}</dd>
              <dt>Replacement</dt>
              <dd>
                <code className="ev-mono">
                  {mutation.replacement === ""
                    ? "Empty replacement"
                    : mutation.replacement}
                </code>
              </dd>
              <dt>Initial scan</dt>
              <dd>{outcomeLabel(mutation.status)}</dd>
            </dl>
          </section>

          {publication && (
            <ProofChecks
              publication={publication}
              report={report}
              sample={sample}
            />
          )}

          <section className="ev-panel">
            <h2>Time zone evidence</h2>
            {observations.length > 1 && (
              <p className="ev-subtle">
                {mixed ? "Mixed outcomes" : "Same outcome across zones"} ·
                Counted as one mutation
              </p>
            )}
            <ul className="ev-observations">
              {observations.map((observation) => (
                <li key={observation.slot}>
                  {observation.slot !== proof.slot && onProof ? (
                    <button
                      type="button"
                      className="ev-button"
                      onClick={() =>
                        onProof(observation.slot, proof.mutationId)
                      }
                    >
                      {observation.timezone}
                    </button>
                  ) : (
                    <span
                      aria-current={
                        observation.slot === proof.slot ? "true" : undefined
                      }
                    >
                      {observation.timezone}
                    </span>
                  )}
                  <span className="ev-subtle">
                    {outcomeLabel(observation.outcome)}
                    {observation.verdict && ` · ${observation.verdict}`}
                  </span>
                </li>
              ))}
            </ul>
          </section>

          {(property || holdout) && (
            <section className="ev-panel">
              <h2>Additional evidence</h2>
              <dl className="ev-facts">
                {property && (
                  <>
                    <dt>Seed</dt>
                    <dd className="ev-mono">{property.seed}</dd>
                    <dt>Original property</dt>
                    <dd>
                      {property.original.failed ? "Failed" : "Passed"} ·{" "}
                      {count(property.original.numRuns)} runs
                    </dd>
                    <dt>Changed property</dt>
                    <dd>
                      {property.mutant.failed ? "Failed" : "Passed"} ·{" "}
                      {count(property.mutant.numRuns)}{" "}
                      {property.mutant.numRuns === 1 ? "run" : "runs"}
                    </dd>
                    {property.mutant.counterexample !== null && (
                      <>
                        <dt>Counterexample</dt>
                        <dd className="ev-mono">
                          {JSON.stringify(property.mutant.counterexample)}
                        </dd>
                      </>
                    )}
                  </>
                )}
                {holdout && (
                  <>
                    <dt>Holdout</dt>
                    <dd>{holdout.outcome.replaceAll("-", " ")}</dd>
                  </>
                )}
              </dl>
            </section>
          )}

          <details className="ev-panel ev-digests">
            <summary>Evidence identifiers</summary>
            <dl className="ev-facts ev-mono">
              <dt>Shift</dt>
              <dd>{report.shiftId}</dd>
              <dt>Mutation</dt>
              <dd>{proof.mutationId}</dd>
              <dt>Study</dt>
              <dd>{proof.studyRef}</dd>
              <dt>Source digest</dt>
              <dd>{mutation.sourceDigest}</dd>
              <dt>Report digest</dt>
              <dd>{proof.reportDigest}</dd>
              <dt>Baseline digest</dt>
              <dd>{proof.baseline.reportDigest}</dd>
              {finding && (
                <>
                  <dt>Test</dt>
                  <dd>{finding.patch.testId}</dd>
                  <dt>Patch</dt>
                  <dd>{finding.patch.id}</dd>
                  <dt>Before digest</dt>
                  <dd>{finding.patch.beforeDigest}</dd>
                  <dt>After digest</dt>
                  <dd>{finding.patch.afterDigest}</dd>
                </>
              )}
              {holdout && (
                <>
                  <dt>Holdout mutation</dt>
                  <dd>{holdout.mutationId}</dd>
                </>
              )}
            </dl>
          </details>
        </aside>
      </div>
    </section>
  );
}
