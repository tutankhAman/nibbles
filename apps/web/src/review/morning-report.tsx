import { ArrowRight, Download, History, MoveRight } from "lucide-react";
import { count, label, RecordedChecks, ShiftMeta } from "./context";
import { latestPublished } from "./link";
import type { MorningReportProps } from "./types";
import { completedWithWarnings } from "../sample";
import { Usage } from "./usage";

function percentage(value: number | null) {
  return value === null
    ? "—"
    : `${value.toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;
}

function duration(ms: number) {
  const hours = Math.floor(ms / 3_600_000);
  const minutes = Math.floor((ms % 3_600_000) / 60_000);
  const seconds = (ms % 60_000) / 1_000;

  return [
    hours > 0 && `${hours}h`,
    (hours > 0 || minutes > 0) && `${minutes}m`,
    `${seconds}s`,
  ]
    .filter(Boolean)
    .join(" ");
}

const reviewLabels = {
  local: "Verified locally",
  ready: "Ready for review",
  pending: "Pending",
  attention: "Needs attention",
  none: "No review required",
} as const;

export function MorningReport(props: MorningReportProps) {
  const { report, sample, onFindings, onProof, onHistory, onExport } = props;
  const { plan, summary, runtime, checks } = report;
  const measured = report.accepted > 0;

  const metrics = [
    { key: "tested", label: "Mutations tested", value: summary.total },
    { key: "gaps", label: "Gaps found", value: summary.survived },
    { key: "verified", label: "Tests verified", value: summary.testsAdded },
    { key: "review", label: "Needs review", value: summary.needsReview },
  ] as const;

  const detection = [
    { label: "Before", value: summary.before, detected: summary.killed },
    {
      label: "After",
      value: summary.after,
      detected: summary.killed + summary.detected,
    },
  ] as const;

  const outcomes = [
    ["Open gaps", summary.remaining],
    ["Uncovered", summary.uncovered],
    ["Mixed", summary.mixed],
    ["Timeout", summary.timeout],
    ["Invalid", summary.invalid],
    ["Ignored", summary.ignored],
  ] as const;

  const scope = [
    ["Accepted", report.accepted],
    ["Planned", report.planned],
    ["Blocked", report.blocked],
    ["Remaining", report.remaining],
  ] as const;

  const timings = [
    ["Actual elapsed", duration(runtime.elapsedMs)],
    ["Longest uninterrupted", duration(runtime.longestMs)],
    ["Observation gap", duration(runtime.gapMs)],
    ["Interventions", count(runtime.interventions)],
    ["Interruptions", count(runtime.interruptions)],
    ["Recoveries", count(runtime.recoveries)],
  ] as const;

  const latest = latestPublished(checks.publications);
  const { highlights } = report;
  const warning =
    sample && completedWithWarnings({ report, cleanup: props.cleanup });
  const incomplete = report.state === "partial" || report.state === "failed";

  return (
    <section className="evidence ev-report" aria-label="Morning report">
      <header className="ev-header">
        <div className="ev-heading">
          <ShiftMeta report={report} sample={sample} />
          <h1>Morning report</h1>
          <div className="ev-run-status">
            <span
              className={
                incomplete
                  ? "ev-tag ev-warn"
                  : report.state === "completed"
                    ? "ev-tag ev-good"
                    : "ev-tag ev-violet"
              }
            >
              {warning ? "Completed with warnings" : label(report.state)}
            </span>
            {warning && props.cleanup && (
              <span className="ev-tag ev-good">
                Cleanup verified after restart
              </span>
            )}
            <span className="ev-subtle">
              {duration(runtime.elapsedMs)} elapsed
              {report.reason &&
                report.reason !== "scope" &&
                " · " + label(report.reason)}
            </span>
          </div>
        </div>

        <div className="ev-actions">
          {onHistory && (
            <button
              type="button"
              className="ev-button"
              onClick={onHistory}
              title="View timestamped log"
            >
              <History size={16} aria-hidden="true" />
              View history
            </button>
          )}
          {sample === false && onExport && (
            <button type="button" className="ev-button" onClick={onExport}>
              <Download size={16} aria-hidden="true" />
              Export report
            </button>
          )}
          {measured && (
            <button
              type="button"
              className="ev-button ev-primary"
              onClick={() => onFindings()}
            >
              View findings
              <ArrowRight size={16} aria-hidden="true" />
            </button>
          )}
        </div>
      </header>
      {warning && props.cleanup && (
        <p className="ev-subtle">
          The controller recorded “Failed” at the deadline because worker
          cleanup was still pending. Cleanup was confirmed on{" "}
          <time dateTime={props.cleanup.at}>
            {props.cleanup.at.slice(0, 19).replace("T", " ")} UTC
          </time>{" "}
          (event {count(props.cleanup.seq)}).
        </p>
      )}

      <div className="ev-metrics" role="group" aria-label="Finding categories">
        {metrics.map((metric) =>
          measured ? (
            <button
              key={metric.key}
              type="button"
              className={`ev-panel ev-metric ev-metric-${metric.key}`}
              onClick={() => onFindings(metric.key)}
            >
              <span className="ev-metric-label">{metric.label}</span>
              <strong className="ev-metric-value">{count(metric.value)}</strong>
              <ArrowRight size={18} aria-hidden="true" />
            </button>
          ) : (
            <div
              key={metric.key}
              className={`ev-panel ev-metric ev-metric-${metric.key}`}
            >
              <span className="ev-metric-label">{metric.label}</span>
              <strong className="ev-metric-value">—</strong>
            </div>
          ),
        )}
      </div>

      <div className="ev-report-layout">
        <div className="ev-report-main">
          <section className="ev-panel ev-review">
            <div className="ev-panel-header">
              <h2>Review highlights</h2>
              <span className="ev-subtle">
                {measured
                  ? `${count(summary.needsReview)} flagged`
                  : "No studies recorded"}
              </span>
            </div>

            {!measured ? null : highlights.length > 0 ? (
              <ul className="ev-review-list">
                {highlights.map((item) => (
                  <li key={`${item.slot}-${item.mutationId}`}>
                    <button
                      type="button"
                      className="ev-review-item"
                      data-mutation-id={item.mutationId}
                      onClick={() => onProof(item.slot, item.mutationId)}
                    >
                      <span className="ev-review-content">
                        <span className="ev-review-title">
                          {item.title ?? item.operator}
                        </span>
                        <span className="ev-subtle">
                          <span className="ev-mono">{item.module}</span> ·{" "}
                          {item.timezone} · Line {item.line}
                          {item.zones > 1 && ` · ${item.zones} zones`}
                          {item.outcome === "Mixed" && " · Mixed results"}
                        </span>
                      </span>
                      <span
                        className={
                          item.review === "local" || item.review === "ready"
                            ? "ev-tag ev-good"
                            : item.review === "attention"
                              ? "ev-tag ev-warn"
                              : "ev-tag ev-violet"
                        }
                      >
                        {reviewLabels[item.review]}
                      </span>
                      <ArrowRight size={16} aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="ev-subtle">No highlights recorded</p>
            )}

            {report.blockers.length > 0 && (
              <div className="ev-blockers">
                <h3>Blockers</h3>
                <ul className="ev-blocker-list">
                  {report.blockers.map((blocker) => (
                    <li key={blocker.slot} className="ev-blocker">
                      <span>
                        <span className="ev-mono">{blocker.module}</span>
                        <span className="ev-subtle"> · {blocker.timezone}</span>
                      </span>
                      <span className="ev-tag ev-warn">
                        {label(blocker.reason)}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>

          {checks.output === "draft" && (
            <section className="ev-panel ev-checks">
              <div className="ev-panel-header">
                <h2>Recorded checks</h2>
                <span className="ev-tag ev-violet">{label(checks.output)}</span>
              </div>

              {latest.size > 0 ? (
                <ul className="ev-check-list">
                  {Array.from(latest.values(), (publication) => (
                    <li key={publication.key}>
                      <RecordedChecks
                        publication={publication}
                        report={report}
                        sample={sample}
                      />
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="ev-subtle">No publication checks recorded</p>
              )}
            </section>
          )}
          <section className="ev-panel ev-detection">
            <div className="ev-panel-header">
              <h2>Mutation detection</h2>
              <span className="ev-subtle">
                {measured
                  ? `${count(summary.eligible)} eligible ${summary.eligible === 1 ? "mutation" : "mutations"}`
                  : "No studies recorded"}
              </span>
            </div>

            {measured && (
              <div className="ev-detection-body">
                <div className="ev-comparison">
                  {detection.map((stage) => (
                    <div className="ev-stage" key={stage.label}>
                      {stage.label === "After" && (
                        <MoveRight
                          className="ev-comparison-arrow"
                          size={24}
                          aria-hidden="true"
                        />
                      )}
                      <div className="ev-stage-content">
                        <h3>{stage.label}</h3>
                        <strong className="ev-percentage">
                          {percentage(stage.value)}
                        </strong>
                        <span className="ev-detection-count">
                          {count(stage.detected)} of {count(summary.eligible)}
                        </span>
                        {stage.value !== null && (
                          <meter
                            className="ev-detection-meter"
                            aria-label={`${stage.label} detection`}
                            min={0}
                            max={100}
                            value={stage.value}
                          />
                        )}
                      </div>
                    </div>
                  ))}
                </div>

                <div className="ev-outcomes">
                  <h3>Detection breakdown</h3>
                  <p className="ev-subtle">
                    {count(summary.detected)} newly detected ·{" "}
                    {count(summary.testsAdded)} verified{" "}
                    {summary.testsAdded === 1 ? "test" : "tests"}
                  </p>
                  <dl className="ev-outcome-grid">
                    {outcomes.map(([name, value]) => (
                      <div key={name} className="ev-outcome">
                        <dt>{name}</dt>
                        <dd>{count(value)}</dd>
                      </div>
                    ))}
                  </dl>
                  <p className="ev-subtle">
                    Detection excludes mixed results, timeouts and invalid or
                    ignored changes.
                  </p>
                </div>
              </div>
            )}
          </section>
        </div>

        <div className="ev-report-side">
          <section className="ev-panel ev-scope">
            <h2>Scope</h2>
            <p className="ev-subtle">
              {count(plan.modules.length)}{" "}
              {plan.modules.length === 1 ? "function" : "functions"} ·{" "}
              {count(plan.timezones.length)}{" "}
              {plan.timezones.length === 1 ? "time zone" : "time zones"}
            </p>
            <dl className="ev-scope-grid">
              {scope.map(([name, value]) => (
                <div key={name}>
                  <dt>{name}</dt>
                  <dd>{count(value)}</dd>
                </div>
              ))}
            </dl>
          </section>

          <section className="ev-panel ev-runtime">
            <h2>Run details</h2>
            <dl className="ev-detail-list">
              {timings.map(([name, value]) => (
                <div key={name}>
                  <dt>{name}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>

            {runtime.breaks.length > 0 && (
              <div className="ev-breaks">
                <h3>Run history</h3>
                <ol className="ev-timeline">
                  {runtime.breaks.map((entry) => (
                    <li key={entry.seq} className="ev-timeline-item">
                      <time className="ev-subtle ev-mono" dateTime={entry.at}>
                        {new Date(entry.at).toISOString()}
                      </time>
                      <p>{entry.message}</p>
                      {entry.gapMs !== undefined && (
                        <span className="ev-tag ev-warn">
                          {duration(entry.gapMs)} gap
                        </span>
                      )}
                    </li>
                  ))}
                </ol>
              </div>
            )}
          </section>

          <Usage report={report} events={props.events} />
        </div>
      </div>
    </section>
  );
}
