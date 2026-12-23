import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { recording } from "../../../runner/src/report/recordings";
import { projectReport } from "../../../runner/src/report";
import { ShiftDetails } from "./details";
import type { ShiftDetailsProps } from "./model";
const { status, input, events } = recording();
const { report } = projectReport(input);
const act = () => {};
const running = {
  ...status,
  state: "running",
  desired: "run",
  ended: null,
  activeJob: "0.scan",
  checkpoint: 2,
} as const;
function render(props: Partial<ShiftDetailsProps> = {}) {
  return renderToStaticMarkup(
    <ShiftDetails
      status={running}
      events={events}
      report={report}
      sample={false}
      onHistory={act}
      onReport={act}
      onPause={act}
      onResume={act}
      onEnd={act}
      onExport={act}
      onReconnect={act}
      {...props}
    />,
  );
}

test("read-only samples never offer writes, callbacks to a runner or exports", () => {
  const html = render({ sample: true });
  expect(html).toMatch(/archived/i);
  expect(html).toMatch(/read.only/i);
  expect(html).not.toMatch(
    /Pause shift|Resume shift|End shift|Export|Reconnect|<dialog/i,
  );
  expect(render({ sample: true, connection: "stale" })).not.toMatch(
    /Reconnect/,
  );
});

test("live controls are conditional on current state and reconnect precedes recovery", () => {
  const html = render();
  expect(html).toContain("Pause shift");
  expect(html).toContain("End shift");
  expect(html).not.toContain("Resume shift");
  expect(html).toContain('aria-haspopup="dialog"');
  expect(html).toContain("<dialog");
  expect(html).toContain("partial report");
  expect(html.indexOf("Cancel")).toBeLessThan(
    html.indexOf("Confirm end shift"),
  );
  const paused = { ...running, state: "paused", desired: "pause" } as const;
  expect(render({ status: paused })).toContain("Resume shift");
  const stale = render({ connection: "stale", status: paused });
  expect(stale).toContain("Reconnect");
  expect(stale).not.toMatch(
    /Pause shift|Resume shift|End shift|Export|<dialog/i,
  );
  expect(render({ status })).not.toMatch(
    /Pause shift|Resume shift|End shift|<dialog/i,
  );
  expect(render({ onEnd: undefined })).not.toContain("<dialog");
});

test("details show the saved scope, measured runtime, held activity and price coverage", () => {
  const enabled = {
    onForkUnavailable: "scan" as const,
    mode: "shift" as const,
  };
  const offline = {
    ...report,
    plan: { ...report.plan, ...enabled },
    localScans: { studies: 1, controls: 1, survivors: 1, unconfirmed: 0 },
  };
  const disconnected = render({
    status: { ...running, plan: { ...running.plan, ...enabled } },
    report: offline,
  });
  expect(disconnected).toContain(
    "Fork unavailable. Only local checks are allowed.",
  );
  expect(disconnected).not.toContain("held · outcome unknown");
  const scan = {
    ...running,
    plan: {
      ...running.plan,
      mode: "shift" as const,
      onUncertainModel: "scan" as const,
    },
  };
  expect(render({ status: scan })).not.toContain("Model requests stopped");
  expect(
    render({
      status: {
        ...scan,
        totals: {
          ...scan.totals,
          unknown: 1,
          reservedRequests: 1,
          reservedTokens: 8192,
        },
      },
    }),
  ).toContain("Model requests stopped");
  const html = render({
    status: {
      ...running,
      totals: {
        ...running.totals,
        unknown: 1,
        reservedRequests: 1,
        reservedTokens: 1000,
      },
    },
  });
  for (const text of [
    "date-fns",
    status.shiftId,
    status.plan.target.baseSha,
    "0.scan",
    "Saved checkpoint 2",
    "36s",
    "UTC",
    "1.822",
    "1,000",
    "0.031169",
    "2 unpriced",
    "unknown",
  ])
    expect(html).toContain(text);
  expect(html).toContain(new Date(status.heartbeat).toISOString());
  const saved = render({ status });
  expect(saved).toContain("1 interruption · 1.822s in gaps");
  expect(saved).toContain("1 recovery · 0 interventions");
  expect(saved).toContain("Scope finished");
  const unpriced = render({
    report: undefined,
    status: {
      ...running,
      totals: { ...running.totals, estimatedUsdMicros: 0, coveredUsdMicros: 0 },
    },
  });
  expect(unpriced).not.toContain("$0.00");
  const outdated = render({ report: { ...report, cursor: report.cursor - 1 } });
  expect(outdated).not.toContain("2 unpriced");
});
