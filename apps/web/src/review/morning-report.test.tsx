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
    "Read-only sample",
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
