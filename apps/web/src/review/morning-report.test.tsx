import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { projectReport } from "../../../runner/src/report";
import { recording } from "../../../runner/src/report/recordings";
import { MorningReport } from "./morning-report";

const draft = projectReport(recording("draft").input).report;
const recovery = projectReport(recording("recovery").input).report;

function render(report: typeof draft, sample = true) {
  return renderToStaticMarkup(
    <MorningReport
      report={report}
      sample={sample}
      onProof={() => {}}
      onFindings={() => {}}
      onHistory={() => {}}
      onExport={() => {}}
    />,
  );
}

test("the report separates verified tests, mutation detection and review", () => {
  const html = render(draft);
  for (const label of [
    "Morning report",
    "Archived · Read-only",
    "Mutations tested",
    "Gaps found",
    "Tests verified",
    "Needs review",
    "95%",
    "100%",
    "19 of 20",
    "20 of 20",
    draft.highlights[0]!.title!,
    "View findings",
    "View history",
    "SonarQube",
    draft.checks.publications[0]!.head.slice(0, 8),
    "9,928",
    "2 unpriced",
  ]) {
    expect(html).toContain(label);
  }
  expect(html.indexOf(draft.highlights[0]!.title!)).toBeLessThan(
    html.indexOf("Mutation detection"),
  );
  expect(html).toContain("1m 14.013s elapsed");
  expect(html).toMatch(/unavailable/i);
  expect(html).toContain("5 missing");
  expect(html).toContain("1 verified test");
  expect(html).not.toContain("1 verified tests");
  expect(html).toContain("1 covered");
  expect(html).not.toMatch(
    /github|download|export|start shift|href=|ready for review/i,
  );
});

test("the local trial keeps the interruption and recovered interval distinct", () => {
  const html = render(recovery);
  for (const text of [
    "Verified locally",
    "36.962s",
    "28.869s",
    "1.822s",
    "Interventions",
    "Controller restarted, recovering",
    "Observation gap",
    "9,873",
    recovery.shiftId,
  ]) {
    expect(html).toContain(text);
  }
  expect(html).not.toMatch(
    /github|download|export|start shift|href=|ready for review/i,
  );
});

test("held model usage stays visible alongside the independent local rechecks", () => {
  const html = render(
    {
      ...recovery,
      plan: { ...recovery.plan, mode: "shift", onUncertainModel: "scan" },
      totals: {
        ...recovery.totals,
        unknown: 1,
        reservedRequests: 1,
        reservedTokens: 220000,
      },
      localScans: { studies: 9, controls: 8, survivors: 3, unconfirmed: 2 },
    },
    false,
  )
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ");
  for (const text of [
    "Model requests stopped",
    "Local scans 9",
    "Controls rechecked 8",
    "Survivors rechecked 3",
    "Unconfirmed 2",
    "Final bill unconfirmed",
    "220,000",
  ])
    expect(html).toContain(text);
  expect(html).not.toContain("before retrying");
});

test("a failed read before charge explains local work without a billing warning", () => {
  const html = render(
    {
      ...recovery,
      plan: { ...recovery.plan, mode: "shift", onForkUnavailable: "scan" },
      localScans: { studies: 2, controls: 2, survivors: 1, unconfirmed: 0 },
    },
    false,
  );
  expect(html).toContain(
    "Fork unavailable. Model requests stopped before the next charge.",
  );
  expect(html).not.toContain("missing receipt");
});

test("export stays opt-in outside the sample", () => {
  expect(render(recovery, false)).toContain("Export report");
  const html = renderToStaticMarkup(
    <MorningReport
      report={draft}
      sample={false}
      onProof={() => {}}
      onFindings={() => {}}
    />,
  );
  expect(html).not.toMatch(/Export report|View history/);
});

test("the report separates covered amounts, incomplete pricing and held budgets", () => {
  const text = render(draft)
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ");
  expect(text).toContain("Final bill unconfirmed");
  expect(text).toContain("Covered amount $0.031185");
  expect(text).toContain("Priced estimate $0.031185");
  expect(text).toContain("Meta");
  expect(text).toContain("Tirion");
  expect(text).toContain("1 / 1");
  expect(text).not.toContain("Reconcile");

  const held = structuredClone(recovery);
  Object.assign(held.totals, {
    unknown: 1,
    reservedTokens: 8192,
    reservedRequests: 1,
  });
  const usage = render(held)
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ");
  expect(usage).toContain("Reserved requests 1");
  expect(usage).toContain("Reserved tokens 8,192");
  expect(usage).toContain("Reconcile");
  expect(usage).not.toContain("Reserved PRs");
});

test("a missing price differs from an explicit zero", () => {
  const report = structuredClone(recovery);
  report.totals.estimatedUsdMicros = report.totals.coveredUsdMicros = 0;
  report.pricing = {
    pricedRequests: 0,
    coveredRequests: 0,
    unpricedRequests: report.totals.requests,
  };
  expect(render(report)).not.toContain("<dd>$0.00</dd>");
  report.pricing = {
    pricedRequests: report.totals.requests,
    coveredRequests: 0,
    unpricedRequests: 0,
  };
  const text = render(report)
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ");
  expect(text).toContain("Priced estimate $0.00");
  expect(text).toContain("Covered amount —");
  expect(text).not.toContain("Final bill unconfirmed");
});

test("a held PR needs reconciliation but cannot hide a known model estimate", () => {
  const report = structuredClone(draft);
  report.pricing = {
    pricedRequests: 3,
    coveredRequests: 1,
    unpricedRequests: 0,
  };
  Object.assign(report.totals, { unknown: 1, prs: 0, reservedPrs: 1 });
  const html = render(report);
  expect(html).toContain("Reconcile held operations before retrying.");
  expect(html).toContain("Reserved PRs");
  expect(html).not.toContain("Final bill unconfirmed");
  expect(html).toContain("Token budget used");
  Object.assign(report.totals, {
    unknown: 0,
    reservedPrs: 0,
    reservedRequests: 1,
  });
  expect(render(report)).toContain("Final bill unconfirmed");
});

test("an unmeasured partial shift reports blockers without offering empty metrics", () => {
  const { input, result, status, events } = recording();
  const { report } = projectReport({
    ...input,
    status: { ...status, accepted: 0, blocked: 1, state: "partial" },
    events: events.map((event) => {
      if (event.kind !== "scope") return event;
      const { resultRef, ...rest } = event;
      return {
        ...rest,
        outcome: "inconclusive" as const,
        message: "Study blocked (signals)",
      };
    }),
    results: [{ ...result, ref: null, reason: "signals" }],
  });
  const html = render(report);
  expect(html).toContain("Blockers");
  expect(html).toContain("Signals");
  expect(html).toContain("No studies recorded");
  expect(html.match(/class="ev-metric-value">—</g)).toHaveLength(4);
  expect(html).not.toMatch(
    /0 of 0|0 verified tests|0 newly detected|0 flagged|0 eligible|View findings|<meter\b/,
  );
  expect(html).not.toMatch(/<button[^>]+ev-metric/);
});

test("a completed study with measured zero results keeps interactive zeroes", () => {
  const report = structuredClone(recovery);
  report.summary = {
    ...report.summary,
    survived: 0,
    killed: 20,
    detected: 0,
    testsAdded: 0,
    before: 100,
  };
  report.highlights = [];
  const html = render(report);
  expect(html).toContain("0 verified tests");
  expect(html).toContain("20 of 20");
  expect(html).toContain("View findings");
  expect(html.match(/class="ev-metric-value">0</g)).toHaveLength(3);
  expect(html.match(/<button[^>]+ev-metric/g)).toHaveLength(4);
});
