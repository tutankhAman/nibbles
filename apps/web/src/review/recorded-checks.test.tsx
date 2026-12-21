import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { gateSchema } from "../../../../packages/adapters/src/gate";
import { fingerprint } from "../../../../packages/contracts/src";
import {
  projectReport,
  reportSchema,
  type Report,
} from "../../../runner/src/report";
import { recording } from "../../../runner/src/report/recordings";
import { MorningReport, Proof } from "./index";

const recorded = recording("draft");
const draft = projectReport(recorded.input);
const first = draft.report.checks.publications[0]!;
const proof = draft.proof(first.slot, first.mutationIds[0]!);

function publication(status: "failed" | "ready", repair = false) {
  const observed = gateSchema.parse(JSON.parse(recorded.file("observed.json")));
  const head = repair ? "b".repeat(40) : first.head;
  const gate = gateSchema.parse({
    ...observed,
    head,
    status,
    sonar: { ...observed.sonar, revision: head },
    checks: observed.checks.map((check, index) =>
      index ? check : { ...check, status },
    ),
  });
  const { evidenceDigest: _, ...base } = first;
  const row = {
    ...base,
    head,
    state: status,
    gate,
    gateRef: fingerprint(gate),
    ...(repair && {
      round: 1,
      parent: first.head,
      studyRef: fingerprint("repair"),
    }),
  };
  return {
    ...row,
    evidenceDigest: fingerprint({ shiftId: draft.report.shiftId, ...row }),
  };
}

function readyReport(repair = false) {
  const { report } = draft;
  return reportSchema.parse({
    ...report,
    highlights: report.highlights.map((row) => ({
      ...row,
      review: repair ? "attention" : "ready",
    })),
    summary: { ...report.summary, needsReview: Number(repair) },
    checks: {
      ...report.checks,
      publications: repair
        ? [publication("failed"), publication("ready", true)]
        : [publication("ready")],
    },
  });
}

function screens(report: Report, sample = false) {
  return [
    renderToStaticMarkup(
      <MorningReport
        report={report}
        sample={sample}
        onProof={() => {}}
        onFindings={() => {}}
      />,
    ),
    renderToStaticMarkup(
      <Proof report={report} sample={sample} proof={proof} onBack={() => {}} />,
    ),
  ];
}

test("a validated ready draft opens the matching PR from the report and proof", () => {
  for (const html of screens(readyReport())) {
    const links = html.match(/<a\b[^>]*>[^<]*/g) ?? [];
    expect(links).toHaveLength(1);
    expect(links[0]).toContain(`href="${first.url}"`);
    expect(links[0]).toContain('target="_blank"');
    expect(links[0]).toContain('rel="noopener noreferrer"');
    expect(links[0]).toContain("View PR #1");
  }
});

test("samples and inconsistent URLs expose no anchors", () => {
  for (const html of screens(readyReport(), true))
    expect(html).not.toMatch(/<a\b|github/i);
  const report = readyReport();
  report.checks.publications[0]!.url =
    "https://github.com/date-fns/date-fns/pull/1";
  for (const html of screens(report)) expect(html).not.toMatch(/<a\b|github/i);
});

test("a repair keeps the old proof distinct and links the newest round exactly once", () => {
  const report = readyReport(true);
  const [morning, details] = screens(report);
  for (const html of [morning!, details!]) {
    expect(html.match(/<a\b/g)).toHaveLength(1);
    expect(html).toContain("Repair 1");
    expect(html).toContain(report.checks.publications[1]!.head.slice(0, 8));
  }
  expect(morning).not.toContain(first.head.slice(0, 8));
  expect(details).toContain("Original commit checks");
  expect(details).toContain(first.head.slice(0, 8));
  expect(details).toContain("Latest repair");
  expect(details!.indexOf("Latest repair")).toBeLessThan(
    details!.indexOf('href="'),
  );
});
