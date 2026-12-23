import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { projectReport, type FindingsQuery } from "../../../runner/src/report";
import { recording } from "../../../runner/src/report/recordings";
import { Findings } from "./findings";

const draft = projectReport(recording("draft").input);
const recovery = projectReport(recording("recovery").input);

function render(query: FindingsQuery, source = draft, report = source.report) {
  return renderToStaticMarkup(
    <Findings
      report={report}
      sample
      query={query}
      page={source.findings(query)}
      onProof={() => {}}
      onQuery={() => {}}
      onReport={() => {}}
    />,
  );
}

test("the sample displays one filtered gap and the recorded review status", () => {
  const html = render({ offset: 0, limit: 8, metric: "gaps" });
  expect(html).toContain("Archived · Read-only");
  expect(html).toContain(draft.report.highlights[0]!.title!);
  expect(html).toContain("Needs attention");
  expect(html).toContain("isWithinInterval");
  expect(html).toContain("UTC");
  expect(html).toContain("Morning report");
  expect(html).toMatch(/<option[^>]*value="gaps"[^>]*selected/);
  expect(html).toMatch(/<button[^>]*aria-label="[^"]*proof[^"]*"/i);
  expect(html).not.toMatch(
    /github|download|export|start shift|href=|ready for review/i,
  );
});

test("Findings exposes all four filters and pages over the original observations", () => {
  const html = render({ offset: 5, limit: 5 }, recovery);
  for (const name of ["Metric", "Module", "Outcome", "Review"]) {
    expect(html).toContain(name);
  }
  expect(html.match(/<select\b/g)).toHaveLength(4);
  expect(html).toMatch(/6[–-]10 of 20/);
  expect(html).toContain("Previous");
  expect(html).toContain("Next");
  expect(html).toContain("Caught");
  expect(html).not.toContain(recovery.report.highlights[0]!.title!);
});

test("review filters distinguish a verified local test from an empty page", () => {
  const query = { offset: 0, limit: 8, review: "local" } as const;
  expect(render(query, recovery)).toContain("Verified locally");
  const empty = render(query);
  expect(empty).toContain("No matching findings");
  expect(empty).toContain("Clear filters");
});

test("a page from another recording cannot open proof in this shift", () => {
  const html = render({ offset: 0, limit: 8 }, draft, recovery.report);
  expect(html).not.toContain(draft.report.highlights[0]!.title!);
  expect(html).toContain('role="status"');
});

test("filtering findings keeps both detection scores scoped to the entire shift", () => {
  const { summary } = recovery.report;
  const html = render({ offset: 0, limit: 1, metric: "gaps" }, recovery);
  expect(html).toContain("Before detection");
  expect(html).toContain("After detection");
  expect(html).toContain(summary.killed + " of " + summary.eligible);
  expect(html).toContain(
    summary.killed + summary.detected + " of " + summary.eligible,
  );
});
