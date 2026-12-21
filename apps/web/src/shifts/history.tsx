import {
  Activity,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CirclePause,
  CircleX,
  Clock,
  GitBranch,
  LoaderCircle,
  RotateCcw,
} from "lucide-react";
import {
  elapsed,
  historyRows,
  utc,
  type ShiftHistoryProps,
  type ShiftRow,
} from "./model";

const stateIcons = {
  preparing: Clock,
  running: Activity,
  recovering: RotateCcw,
  pausing: CirclePause,
  paused: CirclePause,
  draining: LoaderCircle,
  completed: CircleCheck,
  partial: CircleAlert,
  failed: CircleX,
};
export function ShiftState({ state }: { state: ShiftRow["state"] }) {
  const Icon = stateIcons[state];
  return (
    <span className={`shift-state shift-state-${state}`}>
      <Icon size={16} aria-hidden="true" />
      {state.charAt(0).toUpperCase() + state.slice(1)}
    </span>
  );
}

function ShiftSummary({ row }: { row: ShiftRow }) {
  const { target, mode, output } = row.plan;

  return (
    <>
      <span className="shift-heading">
        <GitBranch size={16} aria-hidden="true" />
        <strong>
          {target.owner}/{target.repo}
        </strong>
      </span>
      <span className="shift-settings">
        <span>{mode === "trial" ? "Trial" : "Night shift"}</span>
        <span>{output === "draft" ? "Draft PRs" : "Local patches"}</span>
      </span>
      <span className="shift-time">
        <Clock size={14} aria-hidden="true" />
        <time dateTime={new Date(row.created).toISOString()}>
          {utc(row.created)}
        </time>
        <span>{elapsed((row.ended ?? row.updated) - row.created)}</span>
      </span>
      <span className="shift-work">
        <span>
          {row.accepted} of {row.planned} saved
        </span>
        <span>{row.blocked} blocked</span>
      </span>
      <ShiftState state={row.state} />
      <ChevronRight size={18} aria-hidden="true" />
    </>
  );
}

export function ShiftHistory({
  shifts,
  sample,
  onOpen,
  onMore,
  loading = false,
}: ShiftHistoryProps) {
  const rows = historyRows(shifts);

  return (
    <section
      className="shift-history"
      aria-label="Shift history"
      aria-busy={loading}
    >
      <header className="shift-header">
        <h1>Shift history</h1>
        {sample && <span className="shift-sample">Sample · Read-only</span>}
      </header>

      {rows.length > 0 && (
        <ol className="shift-list">
          {rows.map((row) => (
            <li key={row.shiftId}>
              <button
                type="button"
                className="shift-row"
                onClick={() => onOpen(row.shiftId)}
              >
                <ShiftSummary row={row} />
              </button>
            </li>
          ))}
        </ol>
      )}

      {loading ? (
        <p className="shift-loading" role="status">
          Loading shifts…
        </p>
      ) : rows.length === 0 ? (
        <p className="shift-empty">No shifts yet.</p>
      ) : null}

      {onMore && (
        <button
          type="button"
          className="shift-more"
          disabled={loading}
          onClick={onMore}
        >
          Load more shifts
        </button>
      )}
    </section>
  );
}
