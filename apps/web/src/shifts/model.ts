import type { TimelineEvent } from "../../../../packages/contracts/src/timeline";
import type { ProjectInput, Report, Proof } from "../../../runner/src/report";

export type ShiftRow = Pick<
  ProjectInput["status"],
  | "shiftId"
  | "revision"
  | "state"
  | "plan"
  | "created"
  | "updated"
  | "ended"
  | "planned"
  | "accepted"
  | "blocked"
> & { warning?: boolean };

export interface ShiftHistoryProps {
  shifts: readonly ShiftRow[];
  archives?: readonly ShiftRow[];
  onArchive?: (shiftId: string) => void;
  sample: boolean;
  onOpen(shiftId: string): void;
  onMore?: () => void;
  loading?: boolean;
}

export interface ShiftDetailsProps {
  warning?: boolean;
  status: ProjectInput["status"];
  events: readonly TimelineEvent[];
  sample: boolean;
  report?: Report;
  proof?: Proof;
  connection?: "connected" | "connecting" | "stale";
  busy?: boolean;
  onHistory?: () => void;
  onReport?: () => void;
  onProof?: (slot: number, mutationId: string) => void;
  onPause?: () => void;
  onResume?: () => void;
  onEnd?: () => void;
  onReconnect?: () => void;
  onExport?: () => void;
}

export function orderedEvents(
  shiftId: string,
  events: readonly TimelineEvent[],
): TimelineEvent[] {
  const unique = new Map<number, TimelineEvent>();
  for (const event of events) {
    if (event.shiftId === shiftId) unique.set(event.seq, event);
  }
  return [...unique.values()].sort((a, b) => a.seq - b.seq);
}

export type JobGroup = Pick<TimelineEvent, "role" | "jobId" | "attempt"> & {
  events: TimelineEvent[];
};

export type ScopeGroup = Pick<TimelineEvent, "slot" | "timezone" | "module"> & {
  jobs: JobGroup[];
};

export function groupEvents(events: readonly TimelineEvent[]): ScopeGroup[] {
  const groups: ScopeGroup[] = [];

  for (const event of events) {
    const { slot, timezone, module, role, jobId, attempt } = event;
    let scope = groups.at(-1);

    if (
      !scope ||
      scope.slot !== slot ||
      scope.timezone !== timezone ||
      scope.module !== module
    ) {
      scope = { slot, timezone, module, jobs: [] };
      groups.push(scope);
    }

    let job = scope.jobs.at(-1);
    if (
      !job ||
      job.events[0].kind !== event.kind ||
      job.role !== role ||
      job.jobId !== jobId ||
      job.attempt !== attempt
    ) {
      job = { role, jobId, attempt, events: [] };
      scope.jobs.push(job);
    }
    job.events.push(event);
  }

  return groups;
}

export function elapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  if (hours) return `${hours}h ${minutes % 60}m`;
  if (minutes) return `${minutes}m ${seconds % 60}s`;
  return `${seconds}s`;
}

export function utc(timestamp: number): string {
  return `${new Date(timestamp).toISOString().slice(0, 19).replace("T", " ")} UTC`;
}

export function historyRows(shifts: readonly ShiftRow[]): ShiftRow[] {
  const latest = new Map<string, ShiftRow>();
  for (const row of shifts) {
    const previous = latest.get(row.shiftId);
    if (
      !previous ||
      row.revision > previous.revision ||
      (row.revision === previous.revision && row.updated > previous.updated)
    ) {
      latest.set(row.shiftId, row);
    }
  }
  return [...latest.values()].sort(
    (a, b) =>
      Number(a.ended !== null) - Number(b.ended !== null) ||
      b.created - a.created ||
      b.updated - a.updated,
  );
}
