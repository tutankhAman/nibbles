import { emberEstimate } from "../review/ember";
import { useId, useRef } from "react";
import {
  FileText,
  GitBranch,
  Pause,
  Play,
  RefreshCw,
  Square,
  Download,
  ArrowLeft,
  Timer,
  Wallet,
  ListChecks,
  WifiOff,
  ChevronDown,
} from "lucide-react";
import { elapsed, utc, type ShiftDetailsProps } from "./model";
import { ShiftState } from "./history";
import { Timeline } from "./timeline";

const count = new Intl.NumberFormat("en-US");
const dollars = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 6,
});

type Status = ShiftDetailsProps["status"];

const stopLabels = {
  scope: "Scope finished",
  worker: "Worker stopped",
  clock: "Clock changed",
  user: "Ended by request",
  deadline: "Time limit reached",
  budget: "Budget limit reached",
  storage: "Storage unavailable",
  preflight: "Setup check failed",
};

function units(value: number, label: string, plural = label + "s") {
  return value + " " + (value === 1 ? label : plural);
}

function EndControl({
  onEnd,
  busy,
}: Pick<ShiftDetailsProps, "onEnd" | "busy">) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId(),
    descriptionId = useId();
  function closeDialog() {
    dialog.current?.close();
  }
  return (
    <>
      <button
        type="button"
        className="shift-end"
        disabled={busy}
        aria-haspopup="dialog"
        onClick={() => dialog.current?.showModal()}
      >
        <Square size={15} aria-hidden="true" /> End shift
      </button>
      <dialog
        ref={dialog}
        className="shift-dialog"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
      >
        <h2 id={titleId}>End shift?</h2>
        <p id={descriptionId}>
          Remaining work will stop. Completed work will be retained in a partial
          report. This shift cannot be resumed.
        </p>
        <div className="shift-actions">
          <button type="button" autoFocus onClick={closeDialog}>
            Cancel
          </button>
          <button
            type="button"
            className="shift-confirm"
            disabled={busy}
            onClick={() => {
              if (!dialog.current?.open || busy) return;
              closeDialog();
              onEnd?.();
            }}
          >
            Confirm end shift
          </button>
        </div>
      </dialog>
    </>
  );
}

function Actions({
  status,
  sample,
  busy,
  connection = "connected",
  onReport,
  onPause,
  onEnd,
  onResume,
  onReconnect,
  onExport,
}: ShiftDetailsProps) {
  const { state, shiftId, revision } = status;
  const finished = ["completed", "partial", "failed"].includes(state);
  const writable = connection === "connected" && !sample;
  const active = ["running", "preparing", "recovering"].includes(state);
  const canEnd = writable && !finished && state !== "draining" && !!onEnd;
  return (
    <div className="shift-actions" role="group" aria-label="Shift actions">
      {!sample && connection === "stale" && onReconnect && (
        <button
          type="button"
          disabled={busy}
          className="shift-primary"
          onClick={onReconnect}
        >
          <RefreshCw size={16} aria-hidden="true" />
          Reconnect
        </button>
      )}
      {writable && active && onPause && (
        <button
          type="button"
          className="shift-primary"
          disabled={busy}
          onClick={onPause}
        >
          <Pause size={16} aria-hidden="true" />
          Pause shift
        </button>
      )}
      {writable && state === "paused" && onResume && (
        <button
          type="button"
          className="shift-primary"
          disabled={busy}
          onClick={onResume}
        >
          <Play size={16} aria-hidden="true" />
          Resume shift
        </button>
      )}
      {canEnd && (
        <EndControl key={shiftId + "." + revision} busy={busy} onEnd={onEnd} />
      )}
      {(sample || connection === "connected") && finished && onReport && (
        <button
          type="button"
          className="shift-primary"
          disabled={busy}
          onClick={onReport}
        >
          <FileText size={16} aria-hidden="true" />
          View report
        </button>
      )}
      {writable && onExport && (
        <button type="button" disabled={busy} onClick={onExport}>
          <Download size={16} aria-hidden="true" />
          Export log
        </button>
      )}
    </div>
  );
}

function Budget({
  events,
  status,
  report,
}: Pick<ShiftDetailsProps, "status" | "report" | "events">) {
  const { totals, plan } = status;
  const pricing = report?.pricing;
  const ember = report && emberEstimate(report, events);
  const reserved =
    totals.reservedTokens || totals.reservedRequests || totals.reservedPrs;
  function cost(micros: number, known?: number) {
    if (!micros && !known) return "—";
    const amount = dollars.format(micros / 1_000_000);
    return known === totals.requests ? amount : amount + " (partial)";
  }
  return (
    <section className="shift-budget">
      <h2>
        <Wallet size={18} aria-hidden="true" />
        Usage and budget
      </h2>
      <p aria-live="polite">
        Muse Ember 1.1{" "}
        {ember && (
          <>
            · {count.format(ember.requests)} recorded calls · $
            {ember.usd.toFixed(4)} estimated without cache discounts
          </>
        )}
      </p>
      <p>
        <strong>
          {totals.requests} / {plan.requestLimit} requests
        </strong>{" "}
        · {count.format(totals.tokens)} / {count.format(plan.tokenLimit)} tokens
      </p>
      {plan.output === "draft" && (
        <p>
          {totals.prs} / {plan.prLimit} pull requests
        </p>
      )}
      <p>
        {reserved ? (
          <>
            Reserved · {count.format(totals.reservedTokens)} tokens ·{" "}
            {totals.reservedRequests} requests · {totals.reservedPrs} PRs
          </>
        ) : (
          "No active reservations"
        )}
      </p>
      {plan.onForkUnavailable && report?.localScans && !totals.unknown && (
        <p role="status" className="shift-warning">
          Fork unavailable. Only local checks are allowed.
        </p>
      )}
      {totals.unknown > 0 && (
        <p role="status" className="shift-warning">
          {totals.unknown} held · outcome unknown
          {plan.onUncertainModel &&
            " · Model requests stopped. Only local checks are allowed."}
        </p>
      )}
      <p>
        Receipt estimate{" "}
        {cost(totals.estimatedUsdMicros, pricing?.pricedRequests)} · Covered{" "}
        {cost(totals.coveredUsdMicros, pricing?.coveredRequests)}
      </p>
      <p>
        {pricing ? (
          <>
            {pricing.pricedRequests} priced · {pricing.coveredRequests} covered
            · {pricing.unpricedRequests} unpriced
          </>
        ) : (
          "Price coverage unknown"
        )}
      </p>
    </section>
  );
}

function clockEnd(status: Status) {
  return (
    status.ended ??
    Math.max(
      status.updated,
      status.latest ? Date.parse(status.latest.at) : status.created,
    )
  );
}

export function ShiftDetails(props: ShiftDetailsProps) {
  const {
    status,
    events,
    sample,
    report,
    proof,
    connection = "connected",
    busy,
    onHistory,
    onProof,
  } = props;
  const { shiftId, revision, plan, state } = status;
  const { owner, repo, baseSha } = plan.target;
  const connected = connection === "connected" || sample;
  const titleId = useId();
  const cursor = status.latest?.seq;

  const currentReport =
    report?.shiftId === shiftId &&
    report.revision === revision &&
    report.cursor === cursor
      ? report
      : undefined;
  const currentProof =
    proof?.shiftId === shiftId &&
    proof.revision === revision &&
    proof.cursor === cursor
      ? proof
      : undefined;

  const lastStep = events.reduce<
    ShiftDetailsProps["events"][number] | undefined
  >(
    (last, event) =>
      event.shiftId === shiftId &&
      event.kind === "step" &&
      event.outcome === "succeeded" &&
      event.seq > (last?.seq ?? 0)
        ? event
        : last,
    undefined,
  );
  const runtime = currentReport?.runtime;
  const through = clockEnd(status);
  const heartbeat = new Date(status.heartbeat).toISOString();
  return (
    <section className="shift-details" aria-labelledby={titleId}>
      <header className="shift-header">
        <div className="shift-title">
          {onHistory && (
            <button type="button" className="shift-back" onClick={onHistory}>
              <ArrowLeft size={16} aria-hidden="true" />
              Shift history
            </button>
          )}
          <div className="shift-heading">
            <h1 id={titleId}>
              {plan.mode === "trial" ? "Trial" : "Night shift"}
            </h1>
            <span role="status">
              <ShiftState state={state} warning={sample && props.warning} />
            </span>
            {sample && (
              <span className="shift-sample">Archived · Read-only</span>
            )}
          </div>
          <p className="shift-meta">
            <GitBranch size={16} aria-hidden="true" />
            <span>
              {owner}/{repo} ·{" "}
              {plan.output === "local" ? "Local patches" : "Draft PRs"}
            </span>
            <time dateTime={new Date(status.created).toISOString()}>
              {utc(status.created)}
            </time>
          </p>
        </div>
        <Actions {...props} />
      </header>
      {sample && props.warning && (
        <p className="shift-meta">
          The controller recorded a failure at the deadline. Worker cleanup was
          verified after restart.
        </p>
      )}
      {!connected && (
        <p role="status" className="shift-connection">
          <WifiOff size={18} aria-hidden="true" />
          {connection === "connecting" ? "Connecting" : "Connection lost"} ·
          Last update {utc(through)}
        </p>
      )}
      <div className="shift-facts">
        <section className="shift-progress">
          <h2>
            <ListChecks size={18} aria-hidden="true" />
            Progress
          </h2>
          <p>
            <strong>
              {status.accepted} of {status.planned} saved
            </strong>{" "}
            · {status.blocked} blocked
          </p>
          <p>
            Scope {status.slot + 1} ·{" "}
            {status.checkpoint
              ? "Saved checkpoint " + status.checkpoint
              : "No checkpoint yet"}
          </p>
          <p>Last completed · {lastStep?.message ?? "No step recorded"}</p>
          {status.activeJob && (
            <p>
              In progress · <code>{status.activeJob}</code>
            </p>
          )}
          {status.reason && <p>{stopLabels[status.reason]}</p>}
        </section>
        <section className="shift-timing">
          <h2>
            <Timer size={18} aria-hidden="true" />
            Time
          </h2>
          <p>
            <strong>{elapsed(through - status.created)} elapsed</strong> ·{" "}
            {elapsed(plan.durationSec * 1000)} limit
          </p>
          <p>
            Last heartbeat{" "}
            <time dateTime={heartbeat}>{utc(status.heartbeat)}</time>
          </p>
          {runtime && (
            <>
              <p>
                {units(runtime.interruptions, "interruption")} ·{" "}
                {runtime.gapMs / 1000}s in gaps
              </p>
              <p>
                {units(runtime.recoveries, "recovery", "recoveries")} ·{" "}
                {units(runtime.interventions, "intervention")}
              </p>
            </>
          )}
        </section>
        <Budget events={events} status={status} report={currentReport} />
      </div>
      <details className="shift-identity">
        <summary>
          Shift details
          <ChevronDown className="shift-expand" size={17} aria-hidden="true" />
        </summary>
        <p>
          Shift <code>{shiftId}</code> · Revision {revision}
        </p>
        <p>
          Base <code>{baseSha}</code>
        </p>
      </details>
      <Timeline
        shiftId={shiftId}
        events={events}
        report={currentReport}
        proof={currentProof}
        onProof={connected && !busy ? onProof : undefined}
      />
    </section>
  );
}
