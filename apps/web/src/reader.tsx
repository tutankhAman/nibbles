import { active, defaultQuery, navigation, type Actions } from "./navigation";
import { Hero } from "./hero";
import { metricsFor, Overview } from "./overview";
import { Findings, MorningReport, Proof } from "./review";
import type { Route } from "./routes";
import { completedWithWarnings, sampleReader, type Sample } from "./sample";
import { Shell } from "./shell";
import { ShiftDetails, ShiftHistory } from "./shifts";
import { elapsed, utc } from "./shifts/model";

type Props = {
  embedded?: boolean;
  canPair?: boolean;
  samples: readonly Sample[];
  route: Route | null;
  onRoute: (route: Route) => void;
  onBack?: (fallback: Route) => void;
  onExit: () => void;
};

function repository({ report }: Sample) {
  const { owner, repo } = report.plan.target;
  return `${owner}/${repo}`;
}

function Settings({ data }: { data: Sample }) {
  const { status, report } = data;
  const { plan } = report;
  return (
    <section className="ov-card sample-settings">
      <h1>Archive settings</h1>
      <p>
        These settings come from a recorded run. This archive can’t start work
        or change the repository.
      </p>
      <dl>
        <dt>Repository</dt>
        <dd>{repository(data)}</dd>
        <dt>Recorded interval</dt>
        <dd>
          {utc(status.created)} – {utc(status.ended ?? status.updated)}
        </dd>
        <dt>Mode</dt>
        <dd>
          {plan.mode === "trial" ? "Trial" : "Shift"} ·{" "}
          {plan.output === "local" ? "Local results" : "Draft pull request"}
        </dd>
        <dt>Scope</dt>
        <dd>
          {plan.modules.join(", ")} · {plan.timezones.join(", ")}
        </dd>
        <dt>Model requests</dt>
        <dd>
          {report.totals.requests} of {plan.requestLimit}
        </dd>
      </dl>
    </section>
  );
}

function Home({
  data,
  samples,
  actions,
}: {
  data: Sample;
  samples: readonly Sample[];
  actions: Actions;
}) {
  const { report, events, status } = data;
  return (
    <>
      <Hero
        state={
          completedWithWarnings(data)
            ? "warning"
            : status.state === "completed"
              ? "completed"
              : "partial"
        }
        repo={repository(data)}
        date={new Date(status.created).toLocaleDateString("en-GB", {
          weekday: "short",
          day: "numeric",
          month: "short",
          timeZone: "UTC",
        })}
        duration={elapsed(report.runtime.elapsedMs)}
        metrics={metricsFor(report)}
        onAction={() => actions.onReport()}
        onMetric={actions.onFindings}
      />
      <Overview
        sample
        report={report}
        events={events}
        recent={samples.map((item) => ({
          ...item.report,
          warning: completedWithWarnings(item),
        }))}
        onHistory={actions.onHistory}
        onLog={() => actions.onOpen(status.shiftId)}
        onReport={actions.onReport}
        onReview={() => actions.onFindings("review")}
        onProof={(row) => actions.onProof(row.slot, row.mutationId)}
      />
    </>
  );
}

function content(
  props: Props,
  route: Route,
  data: Sample,
  actions: Actions,
  reader: ReturnType<typeof sampleReader>,
) {
  const { samples, onBack, onRoute } = props;
  const { report, status, events, proofs } = data;
  const { shiftId } = status;
  const { onHistory, onProof, onFindings, onQuery } = actions;
  const onReport = () => actions.onReport();
  switch (route.view) {
    case "home":
      return <Home data={data} samples={samples} actions={actions} />;
    case "settings":
      return <Settings data={data} />;
    case "history":
      return (
        <ShiftHistory
          sample
          shifts={samples.map((item) => ({
            ...item.status,
            warning: completedWithWarnings(item),
          }))}
          onOpen={actions.onOpen}
        />
      );
    case "shift": {
      const verified = proofs.find(
        (p) => p.finding?.proof.verdict === "verified",
      );
      const proof =
        verified && reader.proof(shiftId, verified.slot, verified.mutationId);
      return (
        <ShiftDetails
          warning={completedWithWarnings(data)}
          sample
          status={status}
          events={events}
          report={report}
          proof={proof}
          onHistory={onHistory}
          onReport={onReport}
          onProof={onProof}
        />
      );
    }
    case "findings":
      return (
        <Findings
          sample
          report={report}
          query={route.query}
          page={reader.findings(shiftId, route.query)}
          onQuery={onQuery}
          onProof={onProof}
          onReport={onReport}
        />
      );
    case "proof": {
      const proof = reader.proof(shiftId, route.slot, route.mutationId);
      const back = () =>
        (onBack ?? onRoute)({
          sample: true,
          view: "findings",
          shiftId,
          query: route.query,
        });
      return (
        <Proof
          sample
          report={report}
          proof={proof}
          onBack={back}
          onProof={onProof}
          onReport={onReport}
        />
      );
    }
    case "report":
      return (
        <MorningReport
          events={events}
          cleanup={data.cleanup}
          sample
          report={report}
          onProof={onProof}
          onFindings={onFindings}
          onHistory={onHistory}
        />
      );
  }
}

function noop() {}

export function SampleWorkspace(props: Props) {
  const { samples, route, onRoute, onExit } = props;
  const unavailable = (
    <section aria-label="Sample unavailable">
      <h1>Sample unavailable</h1>
      <button type="button" onClick={onExit}>
        Exit archive
      </button>
    </section>
  );
  const first = samples[0];
  if (!first || route?.sample !== true || !Object.hasOwn(active, route.view))
    return unavailable;
  try {
    const reader = sampleReader(samples);
    const shiftId = "shiftId" in route ? route.shiftId : first.status.shiftId;
    const data = reader.get(shiftId);
    const query = "query" in route ? route.query : defaultQuery();
    const actions = navigation(shiftId, query, onRoute, true);
    if (props.embedded) return content(props, route, data, actions, reader);
    return (
      <Shell
        canPair={props.canPair}
        sample
        active={active[route.view]}
        repository={repository(data)}
        onNavigate={actions.onNavigate}
        onExit={onExit}
        onRepository={noop}
        onCli={noop}
      >
        {content(props, route, data, actions, reader)}
      </Shell>
    );
  } catch {
    return unavailable;
  }
}
