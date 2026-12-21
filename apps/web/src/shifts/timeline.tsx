import { useMemo, useState } from "react";
import {
  BadgeCheck,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsRight,
  Code2,
  Cpu,
  GitPullRequest,
  Search,
  Waypoints,
} from "lucide-react";
import type { TimelineEvent } from "../../../../packages/contracts/src/timeline";
import {
  type JobGroup,
  groupEvents,
  orderedEvents,
  type ShiftDetailsProps,
} from "./model";

type TimelineProps = Pick<
  ShiftDetailsProps,
  "events" | "proof" | "report" | "onProof"
> & { shiftId: string };

const PAGE_SIZE = 100;

const agents = {
  investigator: { label: "Investigator", icon: Search },
  engineer: { label: "Tirion", icon: Code2 },
  verifier: { label: "Verifier", icon: BadgeCheck },
  planner: { label: "Planner", icon: Waypoints },
  publisher: { label: "Publisher", icon: GitPullRequest },
  controller: { label: "Controller", icon: Cpu },
} as const;

function duration(ms: number) {
  return ms < 1000 ? `${ms} ms` : `${Number((ms / 1000).toFixed(3))} s`;
}

export function Timeline({
  shiftId,
  events,
  proof,
  report,
  onProof,
}: TimelineProps) {
  return (
    <TimelineReader
      key={shiftId}
      shiftId={shiftId}
      events={events}
      proof={proof}
      report={report}
      onProof={onProof}
    />
  );
}

function TimelineReader({
  shiftId,
  events,
  proof,
  report,
  onProof,
}: TimelineProps) {
  const [role, setRole] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);

  const ordered = useMemo(
    () => orderedEvents(shiftId, events),
    [shiftId, events],
  );

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return ordered.filter((event) => {
      if (role && event.role !== role) return false;
      if (!needle) return true;

      return [
        event.seq,
        event.at,
        event.module,
        event.timezone,
        `slot ${event.slot}`,
        `scope ${event.slot + 1}`,
        event.role,
        agents[event.role].label,
        event.jobId,
        `attempt ${event.attempt}`,
        event.kind,
        event.outcome,
        event.message,
        event.checkpoint !== undefined ? `checkpoint ${event.checkpoint}` : "",
      ]
        .join(" ")
        .toLowerCase()
        .includes(needle);
    });
  }, [ordered, role, query]);

  const lastPage = Math.max(0, Math.ceil(filtered.length / PAGE_SIZE) - 1);
  const current = Math.min(page, lastPage);
  const start = current * PAGE_SIZE;
  const end = Math.min(start + PAGE_SIZE, filtered.length);

  // Fixed offsets keep earlier pages stationary as new events arrive.
  const groups = useMemo(
    () => groupEvents(filtered.slice(start, end)),
    [filtered, start, end],
  );

  const highlights = report?.shiftId === shiftId ? report.highlights : [];

  const trusted =
    proof &&
    report &&
    proof.shiftId === shiftId &&
    proof.revision === report.revision &&
    proof.cursor === report.cursor &&
    highlights.some(
      (row) =>
        row.slot === proof.slot &&
        row.mutationId === proof.mutationId &&
        row.module === proof.module &&
        row.timezone === proof.timezone &&
        row.testId === (proof.finding?.patch.testId ?? null),
    ) &&
    ordered.some(
      (event) =>
        event.kind === "scope" &&
        event.slot === proof.slot &&
        event.resultRef === proof.studyRef,
    )
      ? proof
      : undefined;
  return (
    <section className="shift-timeline" aria-label="Shift timeline">
      <header className="shift-log-head">
        <h2>Timeline</h2>
        <span>{ordered.length} events · UTC</span>
      </header>

      <div className="shift-filters">
        <label>
          Agent role
          <select
            value={role}
            onChange={(event) => {
              setRole(event.currentTarget.value);
              setPage(0);
            }}
          >
            <option value="">All roles</option>
            {Object.entries(agents).map(([value, agent]) => (
              <option key={value} value={value}>
                {agent.label}
              </option>
            ))}
          </select>
        </label>

        <label>
          <Search aria-hidden="true" size={16} />
          Search timeline
          <input
            type="search"
            value={query}
            placeholder="Function, agent or message"
            onChange={(event) => {
              setQuery(event.currentTarget.value);
              setPage(0);
            }}
          />
        </label>
      </div>

      {!ordered.length ? (
        <p role="status">Waiting for timeline events.</p>
      ) : !filtered.length ? (
        <p role="status">No events match these filters.</p>
      ) : (
        <>
          {lastPage > 0 && (
            <nav className="shift-pagination" aria-label="Timeline pages">
              <button
                type="button"
                disabled={current === 0}
                onClick={() => setPage(current - 1)}
              >
                <ChevronLeft aria-hidden="true" size={16} />
                Previous
              </button>

              <span>
                Events {start + 1}–{end} of {filtered.length}
                {" · "}Page {current + 1} of {lastPage + 1}
              </span>

              <button
                type="button"
                disabled={current === lastPage}
                onClick={() => setPage(current + 1)}
              >
                Next
                <ChevronRight aria-hidden="true" size={16} />
              </button>

              <button
                type="button"
                disabled={current === lastPage}
                onClick={() => setPage(lastPage)}
              >
                Latest
                <ChevronsRight aria-hidden="true" size={16} />
              </button>
            </nav>
          )}

          <ol className="shift-scopes" aria-live="off">
            {groups.map((scope) => (
              <li key={scope.jobs[0].events[0].seq}>
                <h3>
                  {scope.module} · Scope {scope.slot + 1} · {scope.timezone}
                </h3>

                <ol className="shift-jobs">
                  {scope.jobs.map((job) => (
                    <Job key={job.events[0].seq} job={job} />
                  ))}
                </ol>
              </li>
            ))}
          </ol>

          {end < filtered.length && (
            <p className="shift-clipped">
              {filtered.length - end} later events not shown. Select Next or
              Latest to continue.
            </p>
          )}
        </>
      )}

      {highlights.length > 0 && (
        <section className="shift-highlights" aria-label="Report highlights">
          <h3>Report highlights</h3>
          <ul>
            {highlights.map((row) => (
              <li key={`${row.slot}:${row.mutationId}`}>
                <span>
                  {row.module} · {row.timezone} ·{" "}
                  {row.title ?? "Line " + row.line}
                </span>
                {onProof && (
                  <button
                    type="button"
                    aria-label={
                      "View proof for " + (row.title ?? row.mutationId)
                    }
                    onClick={() => onProof(row.slot, row.mutationId)}
                  >
                    View proof
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {trusted && <ProofPreview proof={trusted} />}
    </section>
  );
}

function Job({ job }: { job: JobGroup }) {
  const first = job.events[0],
    last = job.events.at(-1)!;
  const { icon: Icon, label } = agents[job.role];
  return (
    <li>
      <details className="shift-job">
        <summary>
          <span className="shift-agent">
            <Icon aria-hidden="true" size={17} />
            {label}
          </span>
          <span className="shift-job-text">
            {last.message}
            {job.attempt > 1 && <strong> · Attempt {job.attempt}</strong>}
          </span>
          <span className="shift-outcome" data-outcome={last.outcome}>
            {last.outcome}
          </span>
          <time dateTime={first.at}>{first.at.slice(11, 19)}</time>
          <ChevronDown className="shift-expand" aria-hidden="true" size={17} />
        </summary>
        <ol className="shift-logs">
          {job.events.map((event) => (
            <Log key={event.seq} event={event} />
          ))}
        </ol>
      </details>
    </li>
  );
}

function Log({ event }: { event: TimelineEvent }) {
  return (
    <li>
      <span>
        #{event.seq} · <time dateTime={event.at}>{event.at}</time> ·{" "}
        {event.jobId} · Attempt {event.attempt}
      </span>
      <span>
        {event.kind} · {event.message} · {event.outcome}
        {event.durationMs !== undefined &&
          " · Elapsed " + duration(event.durationMs)}
        {event.gapMs !== undefined && " · Gap " + duration(event.gapMs)}
        {event.checkpoint !== undefined && " · Checkpoint " + event.checkpoint}
      </span>
    </li>
  );
}

function ProofPreview({
  proof,
}: {
  proof: NonNullable<TimelineProps["proof"]>;
}) {
  const { finding, mutation } = proof;
  const changed = finding?.proof.runs.find((run) => run.stage === "changed");
  return (
    <section className="shift-proof" aria-label="Proof preview">
      <h3>{finding?.patch.title ?? mutation.operator}</h3>
      <p>
        {proof.module} · {proof.timezone} · Line {mutation.start.line} ·{" "}
        {mutation.status}
      </p>
      <p>
        Mutation <code>{proof.mutationId}</code>
      </p>
      {finding && (
        <>
          <p>
            Verdict {finding.proof.verdict} · {finding.proof.reason}
          </p>
          {changed && <p>Changed copy · {changed.detail || changed.outcome}</p>}
          <h4>Unified test diff</h4>
          <pre
            className="shift-diff"
            tabIndex={0}
            role="region"
            aria-label="Unified test diff"
          >
            <code>{finding.patch.diff}</code>
          </pre>
        </>
      )}
    </section>
  );
}
