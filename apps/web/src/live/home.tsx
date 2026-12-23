import type { Snapshot } from "./snapshot";
import type { Actions } from "../navigation";
import { Hero, type HeroProps } from "../hero";
import { Overview, metricsFor } from "../overview";
import { elapsed, utc } from "../shifts/model";

type LiveHomeProps = {
  data: Snapshot | null;
  recent: Snapshot["report"][];
  actions: Actions;
  stale: boolean;
  draft: "empty" | "setup" | "ready";
  reviewed: boolean;
  onOnboard?: () => void;
  onSetup: () => void;
  onSample: () => void;
  onConfigure: () => void;
  onResume: () => void;
  onRetry: () => void;
};

export function LiveHome({
  data,
  recent,
  actions,
  stale,
  draft,
  reviewed,
  onOnboard,
  onSetup,
  onSample,
  onConfigure,
  onResume,
  onRetry,
}: LiveHomeProps) {
  const report = data?.report;
  let state: HeroProps["state"];
  let onAction: () => void;

  if (stale) {
    state = "stale";
    onAction = onRetry;
  } else if (!data) {
    state = draft === "empty" ? "sample" : draft;
    onAction = draft === "ready" ? onConfigure : onSetup;
  } else if (data.report.ended === null) {
    const paused = data.status.state === "paused";
    state = paused ? "paused" : "running";
    onAction = paused ? onResume : () => actions.onOpen(data.report.shiftId);
  } else if (reviewed) {
    state = "ready";
    onAction = onConfigure;
  } else {
    state = data.report.state === "completed" ? "completed" : "partial";
    onAction = () => actions.onReport();
  }

  const terminal = state === "completed" || state === "partial";
  const showSample = !data && state !== "sample";

  return (
    <>
      <Hero
        state={state}
        repo={
          report ? `${report.plan.target.owner}/${report.plan.target.repo}` : ""
        }
        date={report ? new Date(report.created).toISOString().slice(0, 10) : ""}
        duration={report ? elapsed(report.runtime.elapsedMs) : ""}
        activity={
          stale && data
            ? `Last update ${utc(data.status.updated)}`
            : state === "running"
              ? data?.status.latest?.message
              : undefined
        }
        metrics={
          report
            ? metricsFor(report)
            : { tested: null, gaps: null, verified: null, review: null }
        }
        onAction={onAction}
        onMetric={actions.onFindings}
        onSample={onSample}
      />
      {(terminal || showSample || onOnboard) && (
        <div className="live-tools">
          {onOnboard && (
            <button className="shell-pill" onClick={onOnboard}>
              Set up a run
            </button>
          )}
          {terminal && (
            <button type="button" className="shell-pill" onClick={onConfigure}>
              Configure night shift
            </button>
          )}
          {terminal && draft === "setup" && (
            <button type="button" className="shell-pill" onClick={onSetup}>
              Resume setup
            </button>
          )}
          {showSample && (
            <button type="button" className="shell-pill" onClick={onSample}>
              View archived report
            </button>
          )}
        </div>
      )}
      {data && report && (
        <Overview
          sample={false}
          report={report}
          events={data.events}
          recent={recent}
          onHistory={actions.onHistory}
          onLog={() => actions.onOpen(report.shiftId)}
          onReport={actions.onReport}
          onReview={() => actions.onFindings("review")}
          onProof={(row) => actions.onProof(row.slot, row.mutationId)}
        />
      )}
    </>
  );
}
