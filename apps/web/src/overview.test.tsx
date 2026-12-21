import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { projectReport } from "../../runner/src/report";
import { recording } from "../../runner/src/report/recordings";
import { Overview, metricsFor } from "./overview";

function fixture(name: "draft" | "recovery") {
  const { input, events } = recording(name);
  const { report } = projectReport(input);
  return { report, events };
}

const draft = fixture("draft");
const recovery = fixture("recovery");
const noop = () => {};

function home(data: typeof draft, sample = false) {
  const recent = [data.report, data === draft ? recovery.report : draft.report];
  return renderToStaticMarkup(
    <Overview
      {...data}
      recent={recent}
      sample={sample}
      onHistory={noop}
      onLog={noop}
      onReport={noop}
      onReview={noop}
      onProof={noop}
    />,
  );
}

test("Home metrics reflect the public draft", () => {
  expect(metricsFor(draft.report)).toEqual({
    tested: 20,
    gaps: 1,
    verified: 1,
    review: 1,
  });
});

test("Home counts a verified test once across multiple mutations and uses the pinned repository", () => {
  const { report } = draft;
  expect(
    metricsFor({
      ...report,
      summary: { ...report.summary, detected: 2, testsAdded: 1 },
    }).verified,
  ).toBe(1);
  const html = home(draft);
  expect(html).toContain("tutankhAman/date-fns");
  expect(html).toContain(
    'href="https://github.com/tutankhAman/date-fns/pull/1"',
  );
});

test("Home distinguishes unmeasured metrics from measured zeroes", () => {
  const { report } = draft;
  expect(metricsFor({ ...report, accepted: 0 })).toEqual({
    tested: null,
    gaps: null,
    verified: null,
    review: null,
  });
  const summary = {
    total: 0,
    killed: 0,
    survived: 0,
    uncovered: 0,
    timeout: 0,
    invalid: 0,
    ignored: 0,
    detected: 0,
    testsAdded: 0,
    remaining: 0,
    before: null,
    after: null,
    mixed: 0,
    eligible: 0,
    needsReview: 0,
  };
  expect(
    metricsFor({ ...report, accepted: 1, summary, highlights: [] }),
  ).toEqual({
    tested: 0,
    gaps: 0,
    verified: 0,
    review: 0,
  });
});

test("Home shows draft activity and attention without claiming readiness", () => {
  const text = home(draft)
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ");
  for (const label of [
    "Shift activity",
    "Recent shifts",
    "Needs attention",
    "Checks unavailable",
    "isWithinInterval",
    "Draft #1",
  ]) {
    expect(text).toContain(label);
  }
  const sha = draft.report.checks.publications[0]!.head.slice(0, 7);
  expect(text).toMatch(new RegExp(`\\b${sha}\\b`));
  expect(text).not.toContain("Ready for review");
});

test("Home sample is read-only and has no GitHub links", () => {
  for (const data of [draft, recovery]) {
    const html = home(data, true);
    expect(html).not.toMatch(/github\.com|\sdownload(?:=|\s|>)/i);
    const actions = html
      .split("<button")
      .slice(1)
      .map((part) => part.split("</button>")[0].replace(/<[^>]+>/g, " "));
    for (const action of actions) {
      expect(action).not.toMatch(
        /\b(?:export|download|publish|merge|commit|push|write|create draft|open pull request)\b/i,
      );
    }
  }
});

test("Home keeps local recovery content narrow", () => {
  const html = home(recovery);
  expect(html).toContain("Verified locally");
  expect(html).not.toMatch(/GitHub|Draft #|Needs attention/i);
});

test("attention keeps a blocked draft visible when a different draft passes", () => {
  const { report, events } = draft;
  const first = report.checks.publications[0];
  const html = home({
    events,
    report: {
      ...report,
      checks: {
        ...report.checks,
        publications: [
          first,
          {
            ...first,
            slot: 1,
            pr: 2,
            state: "ready",
            updated: first.updated + 100,
            url: "https://github.com/tutankhAman/date-fns/pull/2",
          },
        ],
      },
    },
  });
  expect(html).toContain("Checks unavailable");
  expect(html).toContain("Draft #1");
});

test("attention keeps links on the configured personal fork", () => {
  const { report, events } = draft;
  const first = report.checks.publications[0];
  const html = home({
    events,
    report: {
      ...report,
      checks: {
        ...report.checks,
        publications: [
          { ...first, url: "https://github.com/date-fns/date-fns/pull/1" },
        ],
      },
    },
  });
  expect(html).not.toContain("github.com/date-fns/");
});

function checkedDraft() {
  const data = structuredClone(draft);
  const row = data.report.checks.publications[0];
  const observation = JSON.parse(recording("draft").file("observed.json"));
  row.state = "ready";
  row.gate = {
    ...observation,
    status: "ready",
    checks: observation.checks.map((check: { name: string }) => ({
      ...check,
      status: "ready",
    })),
  };
  data.report.summary.needsReview = 0;
  return data;
}

test("Home links to a passing draft independently of the attention list", () => {
  const data = checkedDraft();
  const html = home(data);
  expect(html).not.toContain("Needs attention");
  expect(html).toContain("Ready for review");
  expect(html).toContain(
    'href="https://github.com/tutankhAman/date-fns/pull/1"',
  );
  expect(html).toContain('rel="noopener noreferrer"');
  expect(html).toContain("Review PR #1");
  expect(html).toContain("898f5ab");
  expect(home(data, true)).not.toContain("github.com/");
});

test("a closed request or a passing check on another head cannot invite review", () => {
  const data = checkedDraft();
  const row = data.report.checks.publications[0];
  row.head = "7".repeat(40);
  expect(home(data)).not.toContain("Ready for review");
  row.head = row.gate!.head;
  data.report.checks.publications.push({
    ...row,
    round: 1,
    state: "closed",
    gate: null,
  });
  expect(home(data)).not.toContain("Ready for review");
  expect(home(data)).not.toContain("github.com/");
});

test("pending checks and blocked tasks lead to the report instead of an empty review filter", () => {
  const pending = structuredClone(draft);
  const row = pending.report.checks.publications[0];
  pending.report.summary.needsReview = 0;
  row.state = "pending";
  row.gate!.status = "pending";
  const blocked = structuredClone(recovery);
  blocked.report.blocked = 1;
  for (const data of [pending, blocked]) {
    const html = home(data);
    expect(html).toContain("Needs attention");
    expect(html).toContain("View report");
    expect(html).not.toContain("Review findings");
  }
  expect(home(draft)).toContain("Review findings");
});

test("an unpushed repair cannot become the linked revision on Home", () => {
  const data = structuredClone(draft);
  const row = data.report.checks.publications[0];
  data.report.checks.publications.push({
    ...row,
    round: 1,
    head: "7".repeat(40),
    gate: null,
    preWrite: true,
    state: "blocked",
  });
  const html = home(data);
  expect(html).toContain("898f5ab");
  expect(html).toContain(
    'href="https://github.com/tutankhAman/date-fns/pull/1"',
  );
  expect(html).not.toContain("7777777");
});
