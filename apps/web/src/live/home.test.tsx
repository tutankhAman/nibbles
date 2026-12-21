import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ComponentProps } from "react";
import { LiveHome } from "./home";
import { reviewedSamples } from "../../sample-data";
import { navigation, defaultQuery } from "../navigation";

const latest = reviewedSamples()[0]!;
const actions = navigation(
  latest.report.shiftId,
  defaultQuery(),
  () => {},
  false,
);
const noop = () => {};

function render(overrides: Partial<ComponentProps<typeof LiveHome>> = {}) {
  return renderToStaticMarkup(
    <LiveHome
      data={latest}
      recent={[latest.report]}
      actions={actions}
      stale={false}
      draft="empty"
      reviewed={false}
      onSetup={noop}
      onSample={noop}
      onConfigure={noop}
      onResume={noop}
      onRetry={noop}
      {...overrides}
    />,
  );
}

test("completed real data presents the report, evidence and local configuration", () => {
  const html = render();
  expect(html).toContain("View report");
  expect(html).toContain("Mutations tested");
  expect(html).toContain("Configure night shift");
  expect(html.match(/class="primary-action"/g)).toHaveLength(1);
  expect(html).toContain(latest.report.plan.target.repo);
  expect(html).not.toContain("Sample workspace");
});

test("reviewed reports promote configuring a night shift", () => {
  const html = render({ reviewed: true });
  expect(html).toContain('aria-label="Configure night shift"');
});

test("stale data prioritizes reconnecting", () => {
  const html = render({ stale: true, reviewed: true, draft: "ready" });
  expect(html).toContain("Reconnect");
});

test("an empty workspace offers repository connection and a sample report", () => {
  const html = render({ data: null, recent: [] });
  expect(html).toContain("Connect repository");
  expect(html).toContain("Explore sample report");
});

test("saved setup offers resuming without report data", () => {
  const html = render({ data: null, recent: [], draft: "setup" });
  expect(html).toContain("Resume setup");
});

test("a ready draft offers configuration without report data", () => {
  const html = render({ data: null, recent: [], draft: "ready" });
  expect(html).toContain("Configure night shift");
});

for (const state of ["running", "paused"] as const) {
  test(`${state} shifts take priority over reviewed reports and saved drafts`, () => {
    const data = {
      ...latest,
      report: { ...latest.report, state, ended: null },
      status: { ...latest.status, state, ended: null },
    };
    const html = render({ data, reviewed: true, draft: "setup" });
    expect(html).toContain(
      state === "running" ? "View live shift" : "Resume shift",
    );
    expect(html).not.toContain('aria-label="Configure night shift"');
    expect(html).not.toContain("Resume setup");
  });
}
