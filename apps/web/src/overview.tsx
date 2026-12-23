import {
  ArrowRight,
  ArrowUpRight,
  BadgeCheck,
  ChevronRight,
  CircleCheck,
  CircleDashed,
  CirclePause,
  CircleX,
  Clock3,
  FlaskConical,
  Moon,
  Timer,
  TriangleAlert,
} from "lucide-react";
import type { Report, FindingRow } from "../../runner/src/report";
import type { TimelineEvent } from "../../../packages/contracts/src/timeline";
import { Activity } from "./activity";
import { latestPublished, reviewLink } from "./review/link";

type Props = {
  report: Report;
  events: readonly TimelineEvent[];
  recent: readonly (Report & { warning?: boolean })[];
  sample: boolean;
  onHistory: () => void;
  onLog: () => void;
  onReport: (id: string) => void;
  onReview: () => void;
  onProof: (row: FindingRow) => void;
};

type Publication = Report["checks"]["publications"][number];

export function metricsFor({ accepted, summary }: Report) {
  if (!accepted)
    return { tested: null, gaps: null, verified: null, review: null };
  return {
    tested: summary.total,
    gaps: summary.survived,
    verified: summary.testsAdded,
    review: summary.needsReview,
  };
}

const date = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

function elapsed(ms: number) {
  if (ms < 1000) return `${ms} ms`;
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60
    ? `${minutes}m ${seconds % 60}s`
    : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function repository({ plan }: Report) {
  return `${plan.target.owner}/${plan.target.repo}`;
}

function Shift({
  warning,
  report,
  onReport,
}: {
  report: Report;
  warning?: boolean;
  onReport: Props["onReport"];
}) {
  const { state, created, runtime, shiftId } = report;
  const start = new Date(created);
  const hour = start.getUTCHours();
  const Icon = hour < 6 || hour >= 18 ? Moon : Timer;
  const Status = warning
    ? TriangleAlert
    : state === "completed"
      ? CircleCheck
      : state === "failed"
        ? CircleX
        : state === "partial"
          ? TriangleAlert
          : state === "paused"
            ? CirclePause
            : CircleDashed;
  return (
    <button
      className="ov-shift"
      type="button"
      onClick={() => onReport(shiftId)}
    >
      <span className={`ov-icon ${Icon === Moon ? "ov-night" : ""}`}>
        <Icon size={19} />
      </span>
      <span className="ov-repo">
        <strong>{repository(report)}</strong>
        <time dateTime={start.toISOString()}>
          {date.format(start)} · {start.toISOString().slice(11, 16)} UTC
        </time>
      </span>
      <span className="ov-duration">
        <Clock3 size={14} />
        {elapsed(runtime.elapsedMs)}
      </span>
      <span
        className={warning ? "ov-state ov-warning" : "ov-state"}
        data-state={warning ? "partial" : state}
      >
        <Status size={14} />
        {warning ? "Completed with warnings" : state}
      </span>
      <ChevronRight className="ov-chevron" size={17} />
    </button>
  );
}

function checkLabel(state: Publication["state"]) {
  switch (state) {
    case "unavailable":
      return "Checks unavailable";
    case "pending":
      return "Checks pending";
    case "missing":
      return "Checks missing";
    case "stale":
      return "Checks out of date";
    case "failed":
      return "Checks failed";
    case "blocked":
      return "Checks blocked";
    case "draft":
      return "Draft recorded";
    case "conflict":
      return "Publication conflict";
    case "uncertain":
      return "Publication uncertain";
    case "human":
      return "Human review required";
    default:
      return state.replaceAll("_", " ").replace(/^./, (c) => c.toUpperCase());
  }
}

const waiting = new Set(["pending", "draft", "prepared", "pushed"]);

function unresolved(publications: readonly Publication[]) {
  const items = publications.filter(
    (row) => !["ready", "closed", "merged"].includes(row.state),
  );
  return items.find((row) => !waiting.has(row.state)) ?? items[0];
}

function Attention({
  report,
  publications,
  sample,
  onReview,
  onReport,
}: Pick<Props, "report" | "sample" | "onReview" | "onReport"> & {
  publications: readonly Publication[];
}) {
  const latest = unresolved(publications);
  const pending = latest && waiting.has(latest.state);
  const review = report.summary.needsReview;
  if (!latest && !review && !report.blocked) return null;
  const showReport = pending || !review || (!latest && report.blocked > 0);
  const link = sample === false && latest ? reviewLink(latest, report) : null;
  const draft =
    latest?.pr && !["closed", "merged", "human"].includes(latest.state);
  return (
    <section className="ov-card ov-attention">
      <h2>Needs attention</h2>
      <div className="ov-alert">
        <span className="ov-icon">
          <TriangleAlert size={19} />
        </span>
        <div>
          <strong>
            {latest
              ? checkLabel(latest.state)
              : report.blocked
                ? "Work blocked"
                : "Findings to review"}
          </strong>
          {latest && (
            <p>
              {latest.pr && `${draft ? "Draft" : "PR"} #${latest.pr} · `}
              <code>{latest.head.slice(0, 7)}</code>
            </p>
          )}
        </div>
      </div>
      <p>
        {pending
          ? "The checks were still running when this result was saved."
          : latest
            ? "This run could not confirm that all checks passed. Inspect the recorded result."
            : review
              ? `${review} ${review === 1 ? "finding needs" : "findings need"} review.`
              : `${report.blocked} blocked ${report.blocked === 1 ? "task" : "tasks"}.`}
      </p>
      <div className="ov-actions">
        <button
          type="button"
          onClick={showReport ? () => onReport(report.shiftId) : onReview}
        >
          {showReport ? "View report" : "Review findings"}{" "}
          <ArrowRight size={16} />
        </button>
        {link && (
          <a href={link} target="_blank" rel="noopener noreferrer">
            View PR <ArrowUpRight size={15} />
          </a>
        )}
      </div>
    </section>
  );
}

function ReadyForReview({
  report,
  publications,
}: {
  report: Report;
  publications: readonly Publication[];
}) {
  const ready = publications.flatMap((row) => {
    if (
      row.state !== "ready" ||
      row.gate?.status !== "ready" ||
      row.gate.head !== row.head
    )
      return [];
    const link = reviewLink(row, report);
    return link ? [{ row, link }] : [];
  });
  if (!ready.length) return null;
  return (
    <section className="ov-card">
      <h2>Ready for review</h2>
      {ready.map(({ row, link }) => (
        <div key={row.slot}>
          <p>
            {row.module} · <code>{row.head.slice(0, 7)}</code>
          </p>
          <div className="ov-actions">
            <a href={link} target="_blank" rel="noopener noreferrer">
              Review PR #{row.pr} <ArrowUpRight size={15} />
            </a>
          </div>
        </div>
      ))}
    </section>
  );
}

function Proof({
  row,
  onProof,
}: {
  row: FindingRow;
  onProof: Props["onProof"];
}) {
  return (
    <section className="ov-card ov-proof">
      <FlaskConical
        className="ov-art"
        size={146}
        strokeWidth={1.1}
        aria-hidden="true"
      />
      <div className="ov-verified">
        <BadgeCheck size={18} />
        {row.review === "local" ? "Verified locally" : "Test verified"}
      </div>
      <h2>{row.title}</h2>
      <code>{row.module}</code>
      <button type="button" onClick={() => onProof(row)}>
        Inspect test <ArrowRight size={17} />
      </button>
    </section>
  );
}

function Score({ report }: { report: Report }) {
  const { eligible, killed, detected, before, after } = report.summary;
  const measured =
    report.accepted > 0 && eligible > 0 && before !== null && after !== null;
  const percent = (value: number) => `${Number(value.toFixed(2))}%`;
  return (
    <section className="ov-card ov-score">
      <h2>Mutation score</h2>
      {measured ? (
        <>
          <div className="ov-scores">
            <div>
              <span>Before</span>
              <strong>{percent(before)}</strong>
              <small>
                {killed} / {eligible}
              </small>
            </div>
            <ArrowRight size={20} aria-hidden="true" />
            <div>
              <span>After</span>
              <strong>{percent(after)}</strong>
              <small>
                {killed + detected} / {eligible}
              </small>
            </div>
          </div>
          <div className="ov-meter" aria-hidden="true">
            <span style={{ width: `${after}%` }} />
            <span style={{ width: `${before}%` }} />
          </div>
          <p>
            {eligible} eligible {eligible === 1 ? "mutation" : "mutations"}
          </p>
        </>
      ) : (
        <p>
          {report.accepted && !eligible
            ? "No eligible mutations"
            : "Not measured"}
        </p>
      )}
    </section>
  );
}

export function Overview({
  report,
  events,
  recent,
  sample,
  onHistory,
  onLog,
  onReport,
  onReview,
  onProof,
}: Props) {
  const publications = Array.from(
    latestPublished(report.checks.publications).values(),
  );
  const proof =
    report.accepted > 0 &&
    report.highlights.find((row) => row.verdict === "verified" && row.title);
  return (
    <div className="overview">
      <div className="ov-main">
        <Activity events={events} onOpen={onLog} />
        <section className="ov-card ov-recent">
          <header>
            <h2>Recent shifts</h2>
            <button type="button" onClick={onHistory}>
              View all <ArrowRight size={16} />
            </button>
          </header>
          {recent.slice(0, 5).map((item) => (
            <Shift
              warning={sample && item.warning}
              key={item.shiftId}
              report={item}
              onReport={onReport}
            />
          ))}
          {!recent.length && <p>No shifts recorded</p>}
        </section>
      </div>
      <div className="ov-side">
        <Attention
          report={report}
          publications={publications}
          sample={sample}
          onReview={onReview}
          onReport={onReport}
        />
        {sample === false && (
          <ReadyForReview report={report} publications={publications} />
        )}
        {proof && <Proof row={proof} onProof={onProof} />}
        <Score report={report} />
      </div>
    </div>
  );
}
