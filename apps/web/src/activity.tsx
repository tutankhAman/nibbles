import { scaleLinear } from "d3-scale";
import {
  ArrowUpRight,
  BadgeCheck,
  Code2,
  GitPullRequest,
  Search,
  Waypoints,
} from "lucide-react";
import type { TimelineEvent } from "../../../packages/contracts/src/timeline";

const agents = [
  { label: "Planner", icon: Waypoints, role: "planner" },
  { label: "Investigator", icon: Search, role: "investigator" },
  { label: "Tirion", icon: Code2, role: "engineer" },
  { label: "Verifier", icon: BadgeCheck, role: "verifier" },
  { label: "Publisher", icon: GitPullRequest, role: "publisher" },
] as const;

function timestamp(event: TimelineEvent) {
  return Date.parse(event.at);
}

type TimedStep = TimelineEvent & { durationMs: number };

export function timedSteps(events: readonly TimelineEvent[]): TimedStep[] {
  const seen = new Set<string>();
  return events
    .filter((event): event is TimedStep => {
      if (
        event.kind !== "step" ||
        event.role === "controller" ||
        event.outcome === "started" ||
        event.outcome === "skipped" ||
        event.durationMs == null ||
        !Number.isFinite(event.durationMs) ||
        event.durationMs < 0
      )
        return false;
      const key = `${event.shiftId}:${event.seq}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => a.seq - b.seq || a.shiftId.localeCompare(b.shiftId));
}

function duration(ms: number) {
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}

function utc(ms: number) {
  return Number.isFinite(ms)
    ? new Date(ms).toISOString().slice(11, 23)
    : "Unknown";
}

export function Activity({
  events,
  onOpen,
}: {
  events: readonly TimelineEvent[];
  onOpen: () => void;
}) {
  const completed = timedSteps(events);
  const limit = 100;
  const truncated = completed.length > limit;
  const steps = completed.slice(-limit).map((event) => {
    const end = timestamp(event);
    return {
      event,
      end,
      start: end - event.durationMs,
      lane: agents.findIndex((agent) => agent.role === event.role),
    };
  });
  const measured = steps.filter(
    ({ end, lane }) => Number.isFinite(end) && lane >= 0,
  );
  let origin = Infinity;
  let latest = -Infinity;
  if (!truncated) {
    for (const event of events) {
      const time = timestamp(event);
      if (!Number.isFinite(time)) continue;
      origin = Math.min(origin, time);
      latest = Math.max(latest, time);
    }
  }
  for (const { start, end } of measured) {
    origin = Math.min(origin, start);
    latest = Math.max(latest, end);
  }
  const extent = latest - origin;
  const x = scaleLinear()
    .domain([0, extent > 0 ? extent : 1])
    .range([0, 100]);
  const ticks = extent > 0 ? x.ticks(5) : [0];
  const modules = new Set(steps.map(({ event }) => event.module));
  const moduleName =
    modules.size > 1 ? `${modules.size} functions` : steps[0]?.event.module;

  return (
    <section className="activity">
      <header className="activity-head">
        <div>
          <h2>Shift activity</h2>
          <p>
            {truncated
              ? `Latest ${limit} of ${completed.length.toLocaleString("en-US")} timed steps`
              : "Timed steps"}
            {moduleName && ` · ${moduleName}`}
          </p>
        </div>
        <button type="button" onClick={onOpen}>
          View log <ArrowUpRight size={16} aria-hidden="true" />
        </button>
      </header>
      {steps.length === 0 ? (
        <p className="activity-empty">Waiting for a timed step</p>
      ) : (
        <>
          {measured.length > 0 && (
            <div className="activity-chart" aria-hidden="true">
              <div className="activity-guides">
                {ticks.map((tick) => (
                  <span key={tick} style={{ left: `${x(tick)}%` }}>
                    <span>{Number((tick / 1000).toFixed(3))}s</span>
                  </span>
                ))}
              </div>
              {agents.map(({ label, icon: Icon }, index) => {
                const bars = measured.filter(({ lane }) => lane === index);
                if (!bars.length) return null;
                return (
                  <div
                    className={`activity-lane activity-lane-${index}`}
                    key={label}
                  >
                    <div className="activity-agent">
                      <span>
                        <Icon size={15} />
                      </span>
                      {label}
                    </div>
                    <div className="activity-track">
                      {bars.map(({ event, start, end }) => (
                        <span
                          className="activity-bar"
                          key={`${event.shiftId}:${event.seq}`}
                          title={`${label} · ${event.message} · ${duration(event.durationMs)} · ${utc(end)} UTC`}
                          style={{
                            left: `min(${x(start - origin)}%, calc(100% - 2px))`,
                            width: `max(2px, ${x(end - origin) - x(start - origin)}%)`,
                          }}
                        />
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          <details className="activity-details">
            <summary>Show timings</summary>
            <table>
              <thead>
                <tr>
                  <th scope="col">UTC</th>
                  <th scope="col">Role</th>
                  <th scope="col">Job</th>
                  <th scope="col">Duration</th>
                </tr>
              </thead>
              <tbody>
                {steps.map(({ event, end, lane }) => (
                  <tr key={`${event.shiftId}:${event.seq}`}>
                    <td>{utc(end)}</td>
                    <td>{agents[lane]?.label ?? event.role}</td>
                    <td>{event.message}</td>
                    <td>{duration(event.durationMs)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </>
      )}
    </section>
  );
}
