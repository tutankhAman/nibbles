import { test, expect } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ProjectRun } from "../setup/project";
import { Usage, AgentReport } from "./agent-report";
const run: ProjectRun = {
  id: "test",
  name: "demo/tools",
  file: null,
  preset: "trial",
  sha: "a".repeat(40),
  started: 10,
  ended: 11,
  deadline: 300010,
  tests: 2,
  findings: [],
  notes: [],
  state: "completed",
  activity: "done",
  tokens: 42,
  requests: 3,
  missingReceipt: false,
};
test("display receipts by provider and show a verified snippet without executing it", () => {
  const data: ProjectRun = {
    ...run,
    checkpoint: "final",
    log: [
      { step: "publish", at: 10, message: "Verified test saved for review" },
    ],
    calls: [
      {
        provider: "meta",
        role: "planner",
        started: 1,
        status: "received",
        tokens: 10,
      },
      {
        provider: "meta",
        role: "investigator",
        started: 2,
        status: "received",
        tokens: 12,
      },
      {
        provider: "tirion",
        role: "engineer",
        started: 3,
        status: "received",
        inputTokens: 15,
        outputTokens: 5,
        tokens: 20,
      },
    ],
    verified: [
      {
        index: 0,
        title: "boundary",
        block: "it('<title>')",
        file: "calc.test.js",
      },
    ],
  };
  const html = renderToStaticMarkup(
    <>
      <Usage run={data} />
      <AgentReport run={data} />
    </>,
  );
  for (const text of [
    "Tirion",
    "Muse Ember 1.1",
    "15 input",
    "42 confirmed",
    "Verified test saved",
    "&lt;title&gt;",
    "Download test snippet",
  ])
    expect(html).toContain(text);
});
test("old reports never imply Omega checkpoints or Tirion calls", () => {
  const old = { ...run, missingReceipt: true };
  const html = renderToStaticMarkup(
    <>
      <Usage run={old} />
      <AgentReport run={old} />
    </>,
  );
  expect(html).toContain("unconfirmed for request 3");
  expect(html).not.toContain("Tirion");
  expect(html).not.toContain("Omega workflow");
});
