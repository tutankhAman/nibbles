import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { projectDetection, ProjectDetection } from "./detection";
import type { ProjectRun } from "../setup/project";

const findings: ProjectRun["findings"] = (
  ["Detected", "Survived", "Inconclusive"] as const
).map((outcome, i) => ({
  outcome,
  file: "src/example.ts",
  line: i + 1,
  before: "<",
  after: "<=",
  failed: i === 0 ? 1 : 0,
}));
const proof = (index: number) => ({
  index,
  title: "Boundary",
  block: "test",
  file: "example.test.ts",
});

test("only verified survivors improve detection, once per mutation", () => {
  const run = {
    findings,
    ended: null,
    verified: [proof(1), proof(1), proof(0), proof(2), proof(77)],
  };
  expect(projectDetection(run)).toEqual({
    before: 50,
    after: 100,
    eligible: 2,
    killed: 1,
    detected: 1,
  });
  const html = renderToStaticMarkup(<ProjectDetection run={run} />);
  expect(html).toContain("1 of 2");
  expect(html).toContain("2 of 2");
});

test("failed proposals leave the score unchanged while missing evidence stays unmeasured", () => {
  const run = {
    findings,
    ended: 1,
    verified: [],
    log: [
      { step: "verify", message: "Regression test · original failed", at: 1 },
    ],
  };
  expect(projectDetection(run)).toMatchObject({
    before: 50,
    after: 50,
    detected: 0,
  });
  expect(renderToStaticMarkup(<ProjectDetection run={run} />)).toContain(
    "failed on the original code",
  );
  expect(projectDetection({ findings, ended: 1 })).toMatchObject({
    before: 50,
    after: null,
  });
  expect(projectDetection({ ...run, findings: [] })).toMatchObject({
    before: null,
    after: null,
  });
});
