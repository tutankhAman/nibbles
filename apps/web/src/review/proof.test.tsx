import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { projectReport, proofSchema } from "../../../runner/src/report";
import { recording } from "../../../runner/src/report/recordings";
import { Proof } from "./proof";
import type { ProofProps } from "./types";

const draft = projectReport(recording("draft").input);
const recovery = projectReport(recording("recovery").input);
const gap = draft.report.highlights[0]!;
const caught = draft.findings({ offset: 0, limit: 1, outcome: "Killed" })
  .items[0]!;
const proof = draft.proof(gap.slot, gap.mutationId);

function render(overrides: Partial<ProofProps> = {}) {
  return renderToStaticMarkup(
    <Proof
      report={draft.report}
      sample
      proof={proof}
      onBack={() => {}}
      onProof={() => {}}
      onDownload={() => {}}
      onReport={() => {}}
      {...overrides}
    />,
  );
}

test("Proof explains which assertion caught the temporary change", () => {
  const html = render();
  expect(html).toContain("Archived · Read-only");
  expect(html).toContain("Back to findings");
  expect(html).toContain("Morning report");
  expect(html).toContain(gap.title!);
  expect(html).toContain("Original code");
  expect(html).toContain("Temporary change");
  expect(html).toContain("3,148");
  expect(html).toContain("3,149");
  expect(html).toContain(
    "src/isWithinInterval/test.ts:126:62 · expected true to be false",
  );
  expect(html).toContain("UTC");
  expect(html).toContain("ConditionalExpression");
  expect(html).toContain("Existing tests missed the temporary change.");
  expect(html).toContain("Time zone evidence");
  expect(html).toContain(proof.mutationId);
  expect(html).toContain("SonarQube");
  expect(html).toMatch(/unavailable/i);
  expect(html).toContain("5 missing");
  expect(html).not.toMatch(
    /github|download|export|start shift|href=|ready for review/i,
  );
});

test("the exact, unified test diff is keyboard accessible in the sample", () => {
  const html = render();
  expect(html).toContain('aria-pressed="true"');
  expect(html).toContain("Wrap lines");
  expect(html).not.toMatch(/<pre\b[^>]*tabindex=/i);
  expect(html).toContain('aria-label="Unified test diff"');
  expect(html).toContain(proof.finding!.patch.path);
  expect(html).toContain(
    "+  expect(isWithinInterval(2001, { start: 1000, end: 2000 })).toBe(false)",
  );
  expect(html).toContain("@@ -121,3 +121,7 @@");
  expect(html).toContain("1729");
});

test("a download requires real mode, a verified test and an explicit callback", () => {
  const local = {
    report: recovery.report,
    proof: recovery.proof(gap.slot, gap.mutationId),
  };
  expect(render(local)).toContain("Verified locally");
  expect(render(local)).not.toContain("Download patch");
  expect(render({ ...local, sample: false })).toContain("Download patch");
  expect(
    render({ ...local, sample: false, onDownload: undefined }),
  ).not.toContain("Download patch");
  const existing = render({
    sample: false,
    proof: draft.proof(caught.slot, caught.mutationId),
  });
  expect(existing).toContain("Caught");
  expect(existing).not.toMatch(/Download patch|Unified test diff|SonarQube/);
});

test("a local recheck shows the suite outcome without offering a test patch", () => {
  const original = draft.proof(caught.slot, caught.mutationId);
  for (const confirmed of [true, false]) {
    const run = confirmed
      ? {
          ...original.baseline,
          outcome: "failed" as const,
          passed: original.baseline.passed - 1,
          failed: 1,
          detail: "Expected test result not observed",
        }
      : original.baseline;
    const data = proofSchema.parse({
      ...original,
      recheck: { confirmed, run },
      observations: original.observations.map((o) => ({ ...o, confirmed })),
    });
    const html = render({ proof: data, sample: false });
    expect(html).toContain("Temporary change · local recheck");
    expect(html).toContain(
      confirmed ? "Recheck confirmed" : "Recheck inconclusive",
    );
    expect(html).not.toMatch(/Download patch|No replay was recorded/);
    if (!confirmed) expect(html).not.toContain("Existing tests caught");
  }
});

test("proof and patch actions cannot cross recordings", () => {
  const html = render({ report: recovery.report, sample: false });
  expect(html).toContain('role="status"');
  expect(html).not.toContain(gap.title!);
  expect(html).not.toContain("Download patch");
});

type Replay = NonNullable<typeof proof.finding>["proof"]["runs"][number];

function replay(
  change: Partial<Replay> | null,
  stage: "survivor" | "clean" = "survivor",
) {
  const finding = proof.finding!;
  const index = finding.proof.runs.findIndex((run) => run.stage === stage);
  const runs = finding.proof.runs.slice(0, index);
  if (change)
    runs.push({ ...finding.proof.runs[index]!, detail: "", ...change });
  const verdict =
    change?.outcome === "failed" || change?.outcome === "assertion"
      ? "rejected"
      : "inconclusive";
  const updated = proofSchema.parse({
    ...proof,
    finding: {
      ...finding,
      proof: {
        ...finding.proof,
        verdict,
        reason: stage + ": " + (change?.outcome ?? "invalid evidence"),
        runs,
      },
    },
    property: null,
    holdout: null,
    observations: proof.observations.map((row) => ({ ...row, verdict })),
  });
  return render({ proof: updated, sample: false });
}

test("a rejected replay cannot confirm the initial scan", () => {
  for (const outcome of ["failed", "assertion"] as const) {
    const html = replay({
      outcome,
      passed: proof.baseline.passed - 1,
      failed: 1,
    });
    expect(html).toContain("Initial scan");
    expect(html).toContain("Existing tests failed on replay.");
    expect(html).not.toMatch(
      /Existing tests missed|Verified locally|Download patch|href=/,
    );
  }
});

test("missing evidence, timeouts and changed counts leave the replay unconfirmed", () => {
  for (const change of [
    null,
    { outcome: "invalid" },
    { outcome: "timeout" },
    { outcome: "passed", passed: proof.baseline.passed - 1 },
    { outcome: "passed", skipped: proof.baseline.skipped + 1 },
  ] as const) {
    const html = replay(change);
    expect(html).toContain("Initial scan");
    expect(html).toContain(
      change ? "Replay was inconclusive." : "No replay was recorded.",
    );
    expect(html).not.toMatch(
      /Existing tests missed|Verified locally|Download patch|href=/,
    );
  }
});

test("a scan without a proposed test cannot imply a successful replay", () => {
  const scan = proofSchema.parse({
    ...proof,
    finding: null,
    property: null,
    holdout: null,
    observations: proof.observations.map((row) => ({
      ...row,
      verdict: null,
      testId: null,
    })),
  });
  const html = render({ proof: scan });
  expect(html).toContain("No replay was recorded.");
  expect(html).not.toContain("Existing tests missed");
});

test("a later timeout leaves the recorded survivor replay intact", () => {
  const html = replay({ outcome: "timeout" }, "clean");
  expect(html).toContain("Existing tests passed on replay.");
  expect(html).not.toMatch(/Verified locally|Existing tests missed/);
});
