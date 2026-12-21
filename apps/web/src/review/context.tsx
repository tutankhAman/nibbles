import type { FindingsPage, Proof, Report } from "../../../runner/src/report";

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
      {sample && <span className="ev-tag ev-violet">Read-only sample</span>}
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

type Publication = Report["checks"]["publications"][number];

export function RecordedChecks({ publication }: { publication: Publication }) {
  const { module, timezone, gate, head, state, round } = publication;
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
    </div>
  );
}
