import { ArrowUpRight } from "lucide-react";
import type { FindingsPage, Proof, Report } from "../../../runner/src/report";
import { latestPublication, reviewLink, type Publication } from "./link";

export function sameSnapshot(report: Report, data: FindingsPage | Proof) {
  return (
    report.shiftId === data.shiftId &&
    report.revision === data.revision &&
    report.cursor === data.cursor
  );
}

export function ShiftMeta({
  report,
  sample,
}: {
  report: Report;
  sample: boolean;
}) {
  const { target } = report.plan;
  const created = new Date(report.created).toISOString();
  return (
    <div className="ev-kicker">
      {sample && <span className="ev-tag ev-violet">Archived · Read-only</span>}
      {report.checks.output === "local" && (
        <span className="ev-tag">Local patches</span>
      )}
      <span>
        {target.repo} · {target.branch}
      </span>
      <time dateTime={created}>{created.slice(0, 10)} UTC</time>
      <span className="ev-mono" title={report.shiftId}>
        Shift {report.shiftId.slice(0, 8)}
      </span>
    </div>
  );
}

export function count(value: number) {
  return value.toLocaleString("en-US");
}

export function label(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

type ChecksProps = {
  report: Report;
  sample: boolean;
  publication: Publication;
};

export function RecordedChecks({ report, sample, publication }: ChecksProps) {
  const { module, timezone, gate, head, state, round } = publication;
  const link = sample === false ? reviewLink(publication, report) : null;
  const stopped = report.checks.publications.find(
    (row) =>
      row.preWrite &&
      row.slot === publication.slot &&
      row.key === publication.key &&
      row.parent === head,
  );
  const counts = new Map<string, number>();
  for (const { status } of gate?.checks ?? []) {
    counts.set(status, (counts.get(status) ?? 0) + 1);
  }
  const ci = Array.from(
    counts,
    ([status, total]) => `${total} ${status === "ready" ? "passed" : status}`,
  ).join(" · ");

  return (
    <div className="ev-check">
      <div className="ev-check-heading">
        <h3 className="ev-mono">{module}</h3>
        <span
          className={`ev-tag ${gate?.status === "ready" ? "ev-good" : "ev-warn"}`}
        >
          {label(state)}
        </span>
      </div>
      <div className="ev-check-meta ev-subtle">
        <span>{timezone}</span>
        <span className="ev-mono" title={head}>
          {head.slice(0, 8)}
        </span>
        {round > 0 && <span>Repair {round}</span>}
      </div>
      <dl className="ev-check-details">
        <div>
          <dt>CI checks</dt>
          <dd>{ci || "Not recorded"}</dd>
        </div>
        <div>
          <dt>SonarQube</dt>
          <dd>{gate ? label(gate.sonar.status) : "Not recorded"}</dd>
        </div>
      </dl>
      {link !== null && (
        <a
          className="ev-button ev-review-link"
          href={link}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`View PR #${publication.pr} (opens in a new tab)`}
        >
          View PR #{publication.pr}
          <ArrowUpRight size={16} aria-hidden="true" />
        </a>
      )}
      {stopped && (
        <section className="ev-blockers">
          <h3>Unpushed repair</h3>
          <p>
            Repair {stopped.round} ·{" "}
            <code className="ev-mono">{stopped.head.slice(0, 8)}</code> ·{" "}
            {stopped.state === "blocked" ? "Blocked" : "Stopped"} before push
          </p>
        </section>
      )}
    </div>
  );
}

export function ProofChecks({ report, sample, publication }: ChecksProps) {
  const latest = latestPublication(publication, report);
  const repair = latest && latest.round > publication.round ? latest : null;

  return (
    <>
      <section className="ev-panel">
        <h2>{repair ? "Original commit checks" : "Commit checks"}</h2>
        <RecordedChecks
          report={report}
          sample={sample}
          publication={publication}
        />
      </section>
      {repair && (
        <section className="ev-panel">
          <h2>Latest repair</h2>
          <RecordedChecks
            report={report}
            sample={sample}
            publication={repair}
          />
        </section>
      )}
    </>
  );
}
