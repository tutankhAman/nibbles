import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { recording } from "../../../runner/src/report/recordings";
import { projectReport } from "../../../runner/src/report";
import { Timeline } from "./timeline";
const { input, status, events, study } = recording();
const { shiftId } = status;
const { report, proof } = projectReport(input);
const selected = proof(0, report.highlights[0].mutationId);

test("the timeline preserves timestamped retries, interruption and verification events", () => {
  const html = renderToStaticMarkup(
    <Timeline shiftId={shiftId} events={[...events, ...events].reverse()} />,
  );
  for (const role of [
    "Controller",
    "Investigator",
    "Planner",
    "Tirion",
    "Verifier",
    "Publisher",
  ])
    expect(html).toContain(role);
  expect(html).toContain("<details");
  expect(html).toContain("<summary");
  expect(html).toContain(events[13].at);
  expect(html).toContain("Observation gap");
  expect(html).toMatch(/retry|attempt 2/i);
  expect(html.indexOf(events[11].at)).toBeLessThan(html.indexOf(events[19].at));
  expect(html).not.toContain("diff --git");
});

test("a shift only shows a matching proof and wrapped, keyboard-accessible test diff", () => {
  const render = (data: typeof selected) =>
    renderToStaticMarkup(
      <Timeline
        shiftId={shiftId}
        events={events}
        report={report}
        proof={data}
      />,
    );
  const html = render(selected);
  expect(html).toContain(study.finding!.patch.title);
  expect(html).toContain("diff --git");
  expect(html).toContain("Wrap lines");
  expect(html).toContain('aria-label="Unified test diff"');
  expect(html).not.toMatch(/<pre[^>]*tabindex=/i);
  expect(render({ ...selected, shiftId: crypto.randomUUID() })).not.toContain(
    "diff --git",
  );
  expect(render({ ...selected, slot: 19 })).not.toContain("diff --git");
  expect(
    render({ ...selected, revision: selected.revision - 1 }),
  ).not.toContain("diff --git");
  expect(render({ ...selected, studyRef: "0".repeat(64) })).not.toContain(
    "diff --git",
  );
});

test("the first page stays bounded on long streams and reports empty logs", () => {
  const longer = Array.from({ length: 151 }, (_, i) => ({
    ...events[2],
    seq: i + 1,
    message: "Row " + (i + 1),
  }));
  const html = renderToStaticMarkup(
    <Timeline shiftId={shiftId} events={longer} />,
  );
  expect(html).toContain("Row 1");
  expect(html).toContain("Row 100");
  expect(html).not.toContain("Row 101");
  expect(html).toMatch(/Next/i);
  const empty = renderToStaticMarkup(
    <Timeline shiftId={shiftId} events={[]} />,
  );
  expect(empty).toMatch(/waiting|no events/i);
});
