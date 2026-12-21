import { ArrowLeft, ArrowRight, ChevronRight } from "lucide-react";
import type { FindingRow, FindingsQuery } from "../../../runner/src/report";
import type { FindingsProps } from "./types";

const metrics = {
  tested: "Mutations tested",
  gaps: "Gaps found",
  verified: "Tests verified",
  review: "Needs review",
} satisfies Record<NonNullable<FindingsQuery["metric"]>, string>;

const outcomes = {
  Killed: "Caught",
  Survived: "Gap found",
  NoCoverage: "No coverage",
  Timeout: "Timeout",
  Invalid: "Invalid",
  Ignored: "Ignored",
  Mixed: "Mixed across zones",
} satisfies Record<NonNullable<FindingsQuery["outcome"]>, string>;

const reviews = {
  local: "Verified locally",
  ready: "Ready for review",
  pending: "Pending",
  attention: "Needs attention",
  none: "None",
} satisfies Record<NonNullable<FindingsQuery["review"]>, string>;

const outcomeStyle = {
  Killed: "ev-good",
  Survived: "ev-warn",
  NoCoverage: "ev-warn",
  Mixed: "ev-violet",
  Timeout: "ev-warn",
  Invalid: "ev-warn",
  Ignored: "",
} satisfies Record<FindingRow["outcome"], string>;

const reviewStyle = {
  local: "ev-good",
  ready: "ev-good",
  pending: "ev-violet",
  attention: "ev-warn",
  none: "",
} satisfies Record<FindingRow["review"], string>;

type Filter = "metric" | "module" | "outcome" | "review";

export function Findings(props: FindingsProps) {
  const { report, sample, page, query, onQuery, onProof, onReport } = props;

  if (
    page.shiftId !== report.shiftId ||
    page.revision !== report.revision ||
    page.cursor !== report.cursor ||
    page.offset !== query.offset
  ) {
    return (
      <section className="evidence ev-findings" aria-label="Findings">
        <p className="ev-subtle" role="status">
          Loading findings…
        </p>
      </section>
    );
  }

  const { target, modules } = report.plan;
  const { offset, limit } = query;
  const { items, total } = page;
  const end = offset + items.length;
  const range = items.length
    ? `${offset + 1}–${end} of ${total}`
    : `0 of ${total}`;

  function setFilter(field: Filter, value: string) {
    const next = { ...query, offset: 0 };
    if (!value) {
      delete next[field];
      onQuery(next);
      return;
    }
    onQuery({ ...next, [field]: value });
  }

  function filter(field: Filter, label: string, options: [string, string][]) {
    return (
      <label className="ev-filter">
        <span className="ev-subtle">{label}</span>
        <select
          className="ev-select"
          value={query[field] ?? ""}
          onChange={(event) => setFilter(field, event.currentTarget.value)}
        >
          <option value="">All</option>
          {options.map(([value, text]) => (
            <option key={value} value={value}>
              {text}
            </option>
          ))}
        </select>
      </label>
    );
  }

  return (
    <section
      className="evidence ev-findings"
      aria-labelledby="ev-findings-title"
    >
      <header className="ev-header">
        <div>
          <div className="ev-kicker">
            {sample && (
              <span className="ev-tag ev-violet">Read-only sample</span>
            )}
            <span>
              {target.repo} · {target.branch}
            </span>
            <span className="ev-mono" title={report.shiftId}>
              Shift {report.shiftId.slice(0, 8)}
            </span>
          </div>
          <h1 id="ev-findings-title">Findings</h1>
        </div>
        {onReport && (
          <div className="ev-actions">
            <button type="button" className="ev-button" onClick={onReport}>
              <ArrowLeft size={16} aria-hidden="true" />
              Morning report
            </button>
          </div>
        )}
      </header>

      <div className="ev-panel ev-findings-panel">
        <div className="ev-filters" role="group" aria-label="Filter findings">
          {filter("metric", "Metric", Object.entries(metrics))}
          {filter(
            "module",
            "Module",
            modules.map((name) => [name, name]),
          )}
          {filter("outcome", "Outcome", Object.entries(outcomes))}
          {filter(
            "review",
            "Review",
            Object.entries({ ...reviews, ready: "Ready" }),
          )}
          <button
            type="button"
            className="ev-button"
            onClick={() => onQuery({ offset: 0, limit })}
          >
            Clear filters
          </button>
        </div>

        {items.length > 0 ? (
          <ul className="ev-findings-list" aria-label="Findings">
            {items.map((row) => {
              const title = row.title || row.operator;
              const review = row.review === "none" ? null : reviews[row.review];
              const description = [
                "Open proof for " + row.module,
                title,
                "line " + row.line,
                row.timezone,
                outcomes[row.outcome],
                review,
                row.mutationId.slice(0, 12),
              ]
                .filter(Boolean)
                .join(", ");

              return (
                <li key={row.mutationId} className="ev-finding">
                  <button
                    type="button"
                    className="ev-finding-row"
                    data-mutation-id={row.mutationId}
                    aria-label={description}
                    onClick={() => onProof(row.slot, row.mutationId)}
                  >
                    <span className="ev-finding-source">
                      <span className="ev-mono">{row.module}</span>
                      <span className="ev-subtle">Line {row.line}</span>
                    </span>
                    <span className="ev-finding-title">
                      {title}
                      <span className="ev-subtle ev-mono">
                        {row.mutationId.slice(0, 8)}
                      </span>
                    </span>
                    <span className="ev-finding-zone ev-subtle">
                      <span className="ev-mono">{row.timezone}</span>
                      {row.zones > 1 && <span>{row.zones} zones</span>}
                    </span>
                    <span className="ev-finding-outcome">
                      <span className={`ev-tag ${outcomeStyle[row.outcome]}`}>
                        {outcomes[row.outcome]}
                      </span>
                    </span>
                    <span className="ev-finding-review">
                      {review && (
                        <span className={`ev-tag ${reviewStyle[row.review]}`}>
                          {review}
                        </span>
                      )}
                    </span>
                    <ChevronRight
                      className="ev-finding-arrow"
                      size={18}
                      aria-hidden="true"
                    />
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="ev-empty">
            <h2>
              {total === 0
                ? "No matching findings"
                : "No findings on this page"}
            </h2>
            {total > 0 && (
              <button
                type="button"
                className="ev-button"
                onClick={() => onQuery({ ...query, offset: 0 })}
              >
                First page
              </button>
            )}
          </div>
        )}

        <footer className="ev-pagination">
          <span className="ev-subtle" role="status" aria-atomic="true">
            {range}
          </span>
          <div className="ev-actions">
            <button
              type="button"
              className="ev-button"
              disabled={offset === 0}
              onClick={() =>
                onQuery({ ...query, offset: Math.max(0, offset - limit) })
              }
            >
              <ArrowLeft size={16} aria-hidden="true" />
              Previous
            </button>
            <button
              type="button"
              className="ev-button"
              disabled={offset + limit >= total}
              onClick={() => onQuery({ ...query, offset: offset + limit })}
            >
              Next
              <ArrowRight size={16} aria-hidden="true" />
            </button>
          </div>
        </footer>
      </div>
    </section>
  );
}
