import { expect, test } from "bun:test";
import { markdown, textReport, projectReport } from "./index";
import { recording } from "./recordings";
import { trialPlan } from "../../../../packages/contracts/src";

test("a held request stops generation and keeps rechecks separate from new detections", () => {
  const { report } = projectReport(recording().input);
  const scan = {
    ...report,
    planned: 10,
    accepted: 9,
    blocked: 1,
    plan: {
      ...trialPlan("isWithinInterval"),
      mode: "shift" as const,
      onUncertainModel: "scan" as const,
      requestLimit: 30,
      timezones: [
        "UTC",
        "America/Chicago",
        "America/Lima",
        "Europe/Rome",
        "Europe/Paris",
        "Asia/Tokyo",
        "Asia/Kolkata",
        "America/New_York",
        "America/Denver",
        "Africa/Cairo",
      ],
    },
    totals: {
      ...report.totals,
      unknown: 1,
      reservedRequests: 1,
      reservedTokens: 8192,
    },
    localScans: { studies: 8, controls: 7, survivors: 2, unconfirmed: 1 },
  };
  for (const render of [textReport, markdown]) {
    const output = render(scan);
    expect(output).toContain("No further model requests");
    expect(output).toContain("Local scans 8");
    expect(output).toContain("Controls 7 · Survivors 2 · Unconfirmed 1");
    expect(output).not.toContain("before retrying");
    expect(output).toContain("Total cost unknown");
    expect(render({ ...scan, localScans: undefined })).not.toContain(
      "Local scans 8",
    );
    expect(render(report)).not.toContain("No further model requests");
  }
});

test("text and Markdown report the same matched population, measured interval and partial costs", () => {
  const { input, status, study } = recording();
  const { report } = projectReport(input);
  for (const render of [textReport, markdown]) {
    const result = render(report);
    expect(result).toBe(render(structuredClone(report)));
    expect(result).toContain(status.shiftId);
    expect(result).toContain(status.plan.target.baseSha);
    expect(result).toContain(study.finding!.mutation.id);
    expect(result).toContain(study.finding!.patch.testId);
    expect(result).toContain(study.finding!.patch.title);
    expect(result).toContain(
      "bun run --silent nibbles export " + status.shiftId,
    );
    expect(result).toContain("2026-12-21T09:32:04.152Z");
    expect(result).toMatch(/reserved/i);
    expect(result).toContain("19/20");
    expect(result).toContain("20/20");
    expect(result).toContain("0.031169");
    expect(result).toMatch(/2 unpriced|unpriced\D*2/i);
    expect(result).toMatch(/36\.962|36962/);
    expect(result).toMatch(/28\.869|28869/);
    expect(result).toMatch(/1\.822|1822/);
    expect(result).toContain(new Date(status.created).toISOString());
    expect(result).not.toMatch(
      /127\.0\.0\.1|localhost|diff --git|proposal|tokenLimit|undefined|NaN/,
    );
    expect(result.endsWith("\n")).toBe(true);
  }
  expect(markdown(report).startsWith("# ")).toBeTrue();
  expect(textReport(report)).not.toContain("## ");
});

test("held writes and outstanding model requests affect different parts of the report", () => {
  const { report } = projectReport(recording("draft").input);
  const pricing = {
    ...report.pricing,
    pricedRequests: report.totals.requests,
    unpricedRequests: 0,
  };
  const remote = { ...report.totals, unknown: 1 };
  const model = { ...report.totals, reservedRequests: 1, reservedTokens: 8192 };
  for (const render of [textReport, markdown]) {
    const write = render({ ...report, pricing, totals: remote });
    expect(write).toContain("Held operations with unknown outcomes 1");
    expect(write).not.toContain("Total cost unknown");
    const pending = render({ ...report, pricing, totals: model });
    expect(pending).toContain("Total cost unknown");
    expect(pending).toContain("Pending or held model requests");
    expect(pending).toContain("Reserved 8192");
    expect(pending).toContain("Token budget debited " + model.tokens);
    expect(pending).toContain("incomplete token counts");
    const partial = render({ ...report, totals: model });
    expect(partial.match(/Total cost unknown/g)).toHaveLength(1);
  }
});

test("Markdown links to public recorded checks without promoting later observations", () => {
  const { input } = recording("draft");
  const { report } = projectReport(input);
  const gate = report.checks.publications[0].gate!;
  const output = markdown(report);
  expect(output).toContain("(" + gate.url + ")");
  expect(output).toContain("(" + gate.sonar.url + ")");
  expect(output).toContain(gate.head);
  expect(output).toContain("unavailable");
  expect(output).not.toContain("50787004701");
  const copy = structuredClone(report);
  copy.checks.publications[0].url = "javascript:alert(1)";
  expect(() => markdown(copy)).toThrow();
  const unsafe = structuredClone(report);
  unsafe.highlights[0].title = "[unsafe](javascript:alert(1))";
  expect(() => markdown(unsafe)).toThrow();
});

test("an interrupted shift without settlements shows unknown metrics, reservations and no invented cost", () => {
  const { status, events, input } = recording();
  const latest = {
    ...events.at(-1)!,
    seq: 3,
    message: "Shift partial (worker)",
  };
  const clip = [events[0], events[1], latest];
  const totals = {
    ...status.totals,
    requests: 0,
    tokens: 0,
    estimatedUsdMicros: 0,
    coveredUsdMicros: 0,
    reservedRequests: 1,
    reservedTokens: 5000,
    reservedPrs: 0,
    unknown: 1,
  };
  const { report } = projectReport({
    ...input,
    events: clip,
    results: [],
    status: {
      ...status,
      latest,
      state: "partial",
      reason: "worker",
      accepted: 0,
      totals,
    },
  });
  for (const render of [textReport, markdown]) {
    const result = render(report);
    expect(result).toContain("partial");
    expect(result).toContain("worker");
    expect(result).toMatch(/not measured|unmeasured|no committed stud/i);
    expect(result).toMatch(/unknown/i);
    expect(result).toMatch(/held|reserved/i);
    expect(result).toContain("5000");
    expect(result).not.toMatch(/0\.000000|0\/0|0%|all clear|no gaps/i);
  }
});
