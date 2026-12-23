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
export function ShiftState({
  state,
  warning,
}: Pick<ShiftRow, "state" | "warning">) {
  if (warning && state === "failed")
    return (
      <span className="shift-state shift-state-partial">
        <CircleAlert size={16} aria-hidden="true" />
        Completed with warnings
      </span>
    );
  const Icon = stateIcons[state];
  return (
    <span className={`shift-state shift-state-${state}`}>
      <Icon size={16} aria-hidden="true" />
      {state.charAt(0).toUpperCase() + state.slice(1)}
    </span>
  );
}

function ShiftSummary({ row, archived }: { row: ShiftRow; archived: boolean }) {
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
        {archived ? (
          <span className="shift-sample">Archived</span>
        ) : row.ended === null ? (
          <span className="shift-state shift-state-running">Live</span>
        ) : null}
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
      <ShiftState state={row.state} warning={archived && row.warning} />
      <ChevronRight size={18} aria-hidden="true" />
    </>
  );
}

export function ShiftHistory({
  shifts,
  archives = [],
  onArchive,
  sample,
  onOpen,
  onMore,
  loading = false,
}: ShiftHistoryProps) {
  const local = new Set(shifts.map((row) => row.shiftId));
  const rows = historyRows([
    ...shifts,
    ...archives.filter((row) => !local.has(row.shiftId)),
  ]);

  return (
    <section
      className="shift-history"
      aria-label="Shift history"
      aria-busy={loading}
    >
      <header className="shift-header">
        <h1>Shift history</h1>
        {sample && <span className="shift-sample">Archived · Read-only</span>}
      </header>

      {rows.length > 0 && (
        <ol className="shift-list">
          {rows.map((row) => (
            <li key={row.shiftId}>
              <button
                type="button"
                className="shift-row"
                onClick={() =>
                  (!local.has(row.shiftId) ? onArchive : onOpen)?.(row.shiftId)
                }
              >
                <ShiftSummary
                  row={row}
                  archived={sample || !local.has(row.shiftId)}
                />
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
