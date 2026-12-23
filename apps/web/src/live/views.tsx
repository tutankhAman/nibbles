import type { Snapshot } from "./snapshot";
import type { Actions } from "../navigation";
import type { Route } from "../routes";
import type {
  Proof as ProofData,
  FindingsPage,
} from "../../../runner/src/report";
import { sameVersion } from "./download";
import { ShiftDetails } from "../shifts";
import { Findings, Proof, MorningReport } from "../review";

type RecordedViewProps = {
  route: Route;
  data: Snapshot;
  actions: Actions;
  page?: FindingsPage;
  proof?: ProofData;
  stale: boolean;
  busy: boolean;
  onBack: (route: Route) => void;
  onCommand: (op: "end" | "pause" | "resume") => void;
  onRetry: () => void;
  onLog: () => void;
  onMarkdown: () => void;
  onPatch: (proof: ProofData) => void;
  onDone: () => void;
  onOlder?: () => void;
  onLater?: () => void;
  onLatest?: () => void;
};

export function RecordedView(props: RecordedViewProps) {
  const { route, data, actions, page, proof, stale, busy } = props;
  const { report, status, events } = data;
  if (
    route.sample ||
    !("shiftId" in route) ||
    route.shiftId !== report.shiftId
  ) {
    return null;
  }

  switch (route.view) {
    case "report":
      return (
        <>
          <MorningReport
            events={events}
            sample={false}
            report={report}
            onProof={actions.onProof}
            onFindings={actions.onFindings}
            onHistory={actions.onHistory}
            onExport={stale || busy ? undefined : props.onMarkdown}
          />
          <div className="live-tools">
            <button
              type="button"
              className="shell-pill"
              disabled={busy || stale}
              onClick={props.onLog}
            >
              Export log
            </button>
            <button
              type="button"
              className="shell-pill"
              disabled={busy}
              onClick={props.onRetry}
            >
              Refresh report
            </button>
            {report.ended !== null && (
              <button
                type="button"
                className="shell-pill"
                onClick={props.onDone}
              >
                Done reviewing
              </button>
            )}
          </div>
        </>
      );
    case "shift":
      return (
        <>
          <ShiftDetails
            sample={false}
            report={report}
            status={status}
            events={events}
            busy={busy}
            connection={stale ? "stale" : "connected"}
            onHistory={actions.onHistory}
            onPause={() => props.onCommand("pause")}
            onEnd={() => props.onCommand("end")}
            onResume={() => props.onCommand("resume")}
            onReconnect={props.onRetry}
            onExport={props.onLog}
            onReport={() => actions.onReport()}
            onProof={actions.onProof}
          />
          {report.cursor > 300 && (
            <div className="live-tools">
              <span>
                Events {events[0]?.seq}–{events.at(-1)?.seq}
              </span>
              <button
                type="button"
                className="shell-pill"
                disabled={!props.onOlder}
                onClick={props.onOlder}
              >
                Older events
              </button>
              <button
                type="button"
                className="shell-pill"
                disabled={!props.onLater}
                onClick={props.onLater}
              >
                Newer events
              </button>
              <button
                type="button"
                className="shell-pill"
                disabled={!props.onLatest}
                onClick={props.onLatest}
              >
                Latest
              </button>
            </div>
          )}
        </>
      );
    case "findings":
      if (
        !page ||
        !sameVersion(report, page) ||
        page.offset !== route.query.offset
      ) {
        return <p role="status">Loading evidence…</p>;
      }
      return (
        <Findings
          sample={false}
          report={report}
          query={route.query}
          page={page}
          onQuery={actions.onQuery}
          onProof={actions.onProof}
          onReport={() => actions.onReport()}
        />
      );
    case "proof":
      if (
        !proof ||
        !sameVersion(report, proof) ||
        proof.slot !== route.slot ||
        proof.mutationId !== route.mutationId
      ) {
        return <p role="status">Loading evidence…</p>;
      }
      return (
        <Proof
          sample={false}
          report={report}
          proof={proof}
          onBack={() =>
            props.onBack({
              sample: false,
              view: "findings",
              shiftId: route.shiftId,
              query: route.query,
            })
          }
          onProof={actions.onProof}
          onReport={() => actions.onReport()}
          onDownload={stale || busy ? undefined : props.onPatch}
        />
      );
  }
}
