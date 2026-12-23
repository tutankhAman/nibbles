import { expect, test, mock } from "bun:test";
import { Window, Event, HTMLButtonElement } from "happy-dom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ProjectFields, ProjectReview } from "./projects";
import { initialDraft } from "./model";
import { RunList, RunPage } from "../live/project-run";
import type { Project, ProjectApi, ProjectRun } from "./project";

const project: Project = {
  name: "demo/tools",
  id: crypto.randomUUID(),
  sha: "a".repeat(40),
  tests: ["a.test.ts", "b.test.ts"],
  manager: "npm",
  framework: "Vitest",
  language: "TypeScript",
  sources: 2,
};
const baseline = {
  file: null,
  passed: 5,
  failed: 0,
  skipped: 0,
  suites: 2,
  clean: true,
  elapsed: 100,
};
function dashboard() {
  const window = new Window();
  const document = window.document;
  const globals = { window, document, IS_REACT_ACT_ENVIRONMENT: true };
  const old = Object.getOwnPropertyDescriptors(globalThis);
  Object.assign(globalThis, globals);
  const root = createRoot(document.body as unknown as HTMLElement);
  const client = new QueryClient();
  return {
    document,
    client,
    root,
    async click(label: string) {
      const button = [...document.querySelectorAll("button")].find((b) =>
        b.textContent.trim().startsWith(label),
      );
      if (!button) throw Error("Missing button " + label);
      await act(async () => {
        button.click();
      });
    },
    async [Symbol.asyncDispose]() {
      try {
        await act(async () => root.unmount());
        client.clear();
        await window.happyDOM.close();
      } finally {
        for (const key of Object.keys(globals)) {
          if (old[key]) Object.defineProperty(globalThis, key, old[key]);
          else Reflect.deleteProperty(globalThis, key);
        }
      }
    },
  };
}
test("repository selection defaults to all tests, supports a single file and retries launch", async () => {
  await using view = dashboard();
  const { root, document, click } = view;
  const proceed = mock(() => {});
  const started = mock(() => {});
  const noop = () => {};
  let attempts = 0;
  const api: ProjectApi = async (request) => {
    switch (request.action) {
      case "repositories":
        return { repositories: [project.name] };
      case "discover":
        return { project };
      case "launch":
        return attempts++ ? { started: project.id } : { error: "Runner busy" };
      default:
        throw Error("unexpected action");
    }
  };
  await act(async () =>
    root.render(
      <ProjectFields
        state={{
          connected: true,
          checkout: false,
          account: null,
          draft: initialDraft,
          checks: {},
          onChange: noop,
          onSave: noop,
          onAccount: noop,
          onCheck: noop,
          onReconnect: noop,
          onLaunch: noop,
        }}
        api={api}
        onAgent={noop}
        onDiscovered={noop}
        onContinue={proceed}
      />,
    ),
  );
  await click("My repositories");
  const picker = document.querySelector("select")!;
  picker.value = project.name;
  await act(async () => {
    picker.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(document.body.textContent).toContain("Whole repository");
  await click("Continue");
  expect(proceed).toHaveBeenCalledWith(project, null);
  const scope = document.querySelectorAll("select")[1];
  scope.value = project.tests[0];
  await act(async () => {
    scope.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await click("Continue");
  expect(proceed).toHaveBeenLastCalledWith(project, project.tests[0]);
  await act(async () =>
    root.render(
      <ProjectReview
        project={project}
        file={null}
        api={api}
        baseline={baseline}
        preset="trial"
        onStarted={started}
      />,
    ),
  );
  const launch = document.querySelector("button")!;
  await act(async () => launch.click());
  expect(document.body.textContent).toContain("Runner busy");
  await act(async () => launch.click());
  expect(started).toHaveBeenCalledWith(project.id);
});
test("live findings load failure details on expansion and link to full suite after stop", async () => {
  await using view = dashboard();
  const { client, root, document, click } = view;
  const full = mock(() => {});
  const open = mock(() => {});
  const finding = {
    file: "a.ts",
    line: 2,
    before: "<",
    after: "<=",
    failed: 0,
  };
  let run: ProjectRun = {
    id: project.id,
    name: project.name,
    sha: project.sha,
    preset: "trial",
    file: null,
    tests: 2,
    started: 1,
    deadline: 300001,
    ended: null,
    state: "running",
    activity: "Mutation check",
    requests: 0,
    tokens: 0,
    missingReceipt: false,
    baseline,
    notes: [],
    findings: [
      { ...finding, outcome: "Detected", failed: 1 },
      { ...finding, outcome: "Survived" },
      { ...finding, outcome: "Inconclusive" },
    ],
  };
  let loads = 0,
    stops = 0;
  const api: ProjectApi = async (request) => {
    switch (request.action) {
      case "runs":
        return { runs: [run] };
      case "run":
        return { run };
      case "stop":
        if (!stops++) throw Error("offline");
        run = { ...run, state: "stopped", ended: 2000 };
        return { run };
      case "failures":
        loads++;
        return {
          failures: [{ file: project.tests[0], name: "checks boundary" }],
          replay: false,
        };
      default:
        throw Error("unexpected action");
    }
  };
  async function waitFor(label: string) {
    for (let i = 0; i < 50 && !document.body.textContent.includes(label); i++)
      await act(async () => {
        await Bun.sleep(10);
      });
    expect(document.body.textContent).toContain(label);
  }
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <RunList api={api} open={open} />
        <RunPage id={run.id} api={api} onHistory={open} onFullSuite={full} />
      </QueryClientProvider>,
    ),
  );
  await waitFor("End shift");
  await click(project.name);
  expect(open).toHaveBeenCalledWith(run.id);
  expect(document.querySelectorAll(".run-finding")).toHaveLength(3);
  await act(async () =>
    document
      .querySelectorAll<HTMLButtonElement>(".run-filters button")[2]
      .click(),
  );
  expect(document.querySelectorAll(".run-finding")).toHaveLength(1);
  expect(loads).toBe(0);
  const row = document.querySelector("details")!;
  await act(async () => {
    row.open = true;
    row.dispatchEvent(new Event("toggle"));
  });
  await waitFor("checks boundary");
  expect(loads).toBe(1);
  await click("End shift");
  await waitFor("Connection interrupted");
  await click("End shift");
  await waitFor("Run full suite");
  expect(document.body.textContent).not.toContain("Connection interrupted");
  await click("Run full suite");
  expect(full).toHaveBeenCalledWith(project.name);
});
