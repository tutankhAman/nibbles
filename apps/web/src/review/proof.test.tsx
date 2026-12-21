import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { projectReport } from "../../../runner/src/report";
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
  expect(html).toContain("Read-only sample");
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
  expect(html).toMatch(/<pre\b[^>]*tabindex="0"/i);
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

test("proof and patch actions cannot cross recordings", () => {
  const html = render({ report: recovery.report, sample: false });
  expect(html).toContain('role="status"');
  expect(html).not.toContain(gap.title!);
  expect(html).not.toContain("Download patch");
});
