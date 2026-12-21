import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { RecordedView } from "./views";
import { reviewedSamples } from "../../sample-data";
import { defaultQuery, navigation } from "../navigation";
import type { Route } from "../routes";

const sample = reviewedSamples().find(
  (sample) =>
    sample.report.plan.output === "local" &&
    sample.proofs.some((proof) => proof.finding?.proof.verdict === "verified"),
)!;
const proof = sample.proofs.find(
  (proof) => proof.finding?.proof.verdict === "verified",
)!;
const { shiftId, revision, cursor } = sample.report;
const page = {
  version: 1 as const,
  shiftId,
  revision,
  cursor,
  items: sample.rows.slice(0, 25),
  offset: 0,
  total: sample.rows.length,
};
const base = { sample: false as const, shiftId };
const findings = { ...base, view: "findings" as const, query: defaultQuery() };
const detail = {
  ...findings,
  view: "proof" as const,
  slot: proof.slot,
  mutationId: proof.mutationId,
};
const noop = () => {};

function render(
  route: Route,
  overrides: Partial<Parameters<typeof RecordedView>[0]> = {},
) {
  return renderToStaticMarkup(
    <RecordedView
      route={route}
      data={sample}
      actions={navigation(shiftId, defaultQuery(), noop, false)}
      stale={false}
      busy={false}
      onBack={noop}
      onCommand={noop}
      onRetry={noop}
      onLog={noop}
      onMarkdown={noop}
      onPatch={noop}
      onDone={noop}
      {...overrides}
    />,
  );
}

test("completed live shift offers log export without controls", () => {
  const html = render({ ...base, view: "shift" });
  expect(html).toContain("Export log");
  expect(html).not.toMatch(/>\s*(Pause|Resume|End)( shift)?\s*</i);
  expect(html).not.toContain("Reconnect");
});

test("stale live shift offers reconnect", () => {
  expect(render({ ...base, view: "shift" }, { stale: true })).toContain(
    "Reconnect",
  );
});

test("live report offers review completion and export", () => {
  const html = render({ ...base, view: "report" });
  expect(html).toContain("Done reviewing");
  expect(html).toMatch(/<button\b[^>]*>Refresh report<\/button>/);
  expect(html).toContain("Export report");
  expect(html).toContain("Export log");
});

test("findings reject a page from another cursor", () => {
  const loading = render(findings);
  expect(render(findings, { page })).not.toBe(loading);
  expect(render(findings, { page: { ...page, cursor: cursor + 1 } })).toBe(
    loading,
  );
});

test("only a matching verified proof offers a patch download", () => {
  expect(render(detail, { proof })).toContain("Download patch");
  const loading = render(detail);
  expect(loading).not.toContain("Download patch");
  expect(render(detail, { proof: { ...proof, cursor: cursor + 1 } })).toBe(
    loading,
  );
  expect(
    render(detail, {
      proof: { ...proof, mutationId: `${proof.mutationId}-other` },
    }),
  ).toBe(loading);
  const unverified = sample.proofs.find(
    (item) => item.finding && item.finding.proof.verdict !== "verified",
  );
  if (unverified) {
    expect(
      render(
        { ...detail, slot: unverified.slot, mutationId: unverified.mutationId },
        { proof: unverified },
      ),
    ).not.toContain("Download patch");
  }
});
