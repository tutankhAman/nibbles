import { expect, test, mock } from "bun:test";
import { Window, Event, HTMLButtonElement } from "happy-dom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ProjectFields, ProjectReview } from "./projects";
import { initialDraft, checkIds } from "./model";
import { Connect, type ConnectApi } from "../connect";
import type { SetupInfo, Profile } from "../../../../packages/setup/src/types";
import { presets } from "../../../../packages/providers/src/presets";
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
  const globals = {
    window,
    document,
    FormData: window.FormData,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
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

function connected(initial: Partial<SetupInfo> = {}) {
  const commands: string[] = [];
  const checks: string[] = [];
  let info: SetupInfo = {
    step: 1,
    legacy: false,
    profiles: [],
    revision: crypto.randomUUID(),
    overrides: {},
    ...initial,
  };
  const selected = {
    ...project,
    name: "local/tools",
    localPath: "/path/tools",
  };
  const started = mock(() => {});
  const closed = mock(() => {});
  const unavailable = async () => {
    throw Error("legacy action");
  };
  const drafts: string[] = [];
  const api: ConnectApi = {
    load: async () => ({
      draft: null,
      checkout: false,
      account: null,
      onboarding: info,
    }),
    account: async () => ({ account: null, checkout: false }),
    save: async (draft) => {
      drafts.push(JSON.stringify(draft));
      return { draft };
    },
    check: async (id) => {
      checks.push(id);
      return {
        passed: id !== "github" && id !== "sonar",
        ...(id === "baseline" ? { baseline } : {}),
      };
    },
    preflight: unavailable,
    start: unavailable,
    project: async (input) => {
      if (input.action === "discover" && input.url === selected.localPath)
        return { project: selected };
      if (
        input.action === "launch" &&
        input.file === null &&
        input.id === selected.id
      )
        return { started: selected.id };
      return { error: "unexpected request" };
    },
    onboarding: async (command) => {
      commands.push(command.command);
      const profiles = info.profiles;
      switch (command.command) {
        case "doctor":
          return {
            ...info,
            diagnostics: [
              { name: "Git", ok: true, detail: "Installed" },
              {
                name: "Docker",
                ok: false,
                detail: "Stopped",
                fix: "Start Docker",
              },
            ],
          };
        case "save": {
          const {
            id = crypto.randomUUID(),
            kind,
            model,
            key,
            ...more
          } = command.input;
          const p: Profile = {
            id,
            kind,
            model,
            ...presets[kind],
            ...more,
            tested: false,
            hasKey: !!key,
          };
          info = {
            ...info,
            profiles: [...profiles.filter((p) => p.id !== id), p],
            defaultId: info.defaultId ?? id,
          };
          break;
        }
        case "test":
          info = {
            ...info,
            profiles: profiles.map((p) =>
              p.id === command.id ? { ...p, tested: true } : p,
            ),
          };
          break;
        case "advance":
          info = {
            ...info,
            step: command.step,
            repository: command.repository,
          };
          break;
        case "use":
          info = { ...info, defaultId: command.id };
          break;
        case "remove":
          info = {
            ...info,
            profiles: profiles.filter((p) => p.id !== command.id),
          };
          break;
        case "assign":
          info = { ...info, overrides: command.overrides };
          break;
      }
      return info;
    },
  };
  const props = {
    api,
    onProjectStarted: started,
    onClose: closed,
    onConfigure: closed,
    onStarted: started,
    onLogout: closed,
    onSetup: closed,
    onArchive: closed,
  };
  return { commands, checks, drafts, props, started, closed, info: () => info };
}
test("paired onboarding checks a single provider, verifies a local repository without GitHub and opens the trial", async () => {
  await using view = dashboard();
  const { root, document, click } = view;
  const { props, checks, commands, drafts, info, started } = connected();
  await act(async () => root.render(<Connect mode="setup" {...props} />));
  expect(document.body.textContent).toContain("Step 1 of 5");
  expect(document.body.textContent).toContain("Start Docker");
  await click("Download Docker image");
  await click("Run checks again");
  await click("Continue");
  expect(document.body.textContent).toContain("Step 2 of 5");
  const key = document.querySelector("input")!;
  expect(key.type).toBe("password");
  key.value = "temporary-fixture";
  const selector = document.querySelector("select")!;
  expect(selector.options.length).toBe(9);
  selector.value = "custom";
  await act(async () => {
    selector.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(key.value).toBe("");
  const inputs = document.querySelectorAll("input");
  inputs[0].value = "My gateway";
  inputs[1].value = "https://fixture.invalid/v1";
  inputs[2].value = "temporary-fixture";
  inputs[3].value = "my-compatible-model";
  await click("Save and test connection");
  expect(commands).toContain("test");
  expect(info().profiles[0]).toMatchObject({
    name: "My gateway",
    model: "my-compatible-model",
    tested: true,
    hasKey: true,
  });
  expect(document.body.textContent).not.toContain("temporary-fixture");
  expect(document.querySelector("input")).toBeNull();
  await click("Start runner and continue");
  expect(document.body.textContent).toContain("Step 3 of 5");
  const f = document.querySelector("form")!;
  const field = document.querySelector("input")!;
  await act(async () => {
    field.dispatchEvent(
      Object.assign(new Event("paste", { bubbles: true }), {
        clipboardData: { getData: () => "/path/tools" },
      }),
    );
  });
  expect(f.textContent).toContain("My repositories");
  expect(document.body.textContent).toContain("Whole repository");
  await click("Continue");
  expect(document.body.textContent).toContain("Step 4 of 5");
  expect(checks).toEqual([...checkIds]);
  expect(document.body.textContent).toContain("4 of 4 required checks passed");
  expect(document.body.textContent).not.toContain("Tirion");
  await click("Continue");
  expect(document.body.textContent).toContain("Step 5 of 5");
  expect(document.body.textContent).toContain("my-compatible-model");
  expect(document.body.textContent).not.toContain("Muse Ember");
  await click("Start 5-minute trial");
  expect(started).toHaveBeenCalledWith(project.id);
  expect(info()).toMatchObject({ step: 6, repository: "/path/tools" });
  expect(drafts.join(" ")).not.toContain("temporary-fixture");
});
test("paired settings assign a role, switch the default and remove a provider after confirmation", async () => {
  await using view = dashboard();
  const { root, document, click } = view;
  const profile: Profile = {
    ...presets.openai,
    kind: "openai",
    model: "first",
    tested: true,
    hasKey: true,
    id: "first",
  };
  const { props, info } = connected({
    step: 6,
    defaultId: "first",
    profiles: [profile, { ...profile, id: "second", model: "second" }],
  });
  await act(async () => root.render(<Connect mode="settings" {...props} />));
  const select = document.querySelector("select")!;
  select.value = "second";
  await act(async () => {
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await click("Save assignments");
  expect(info().overrides).toEqual({ planner: "second" });
  await click("Set default");
  expect(info().defaultId).toBe("second");
  await click("Edit or replace key");
  expect(document.querySelector("input")?.value).toBe("");
  await click("Cancel");
  await click("Remove");
  expect(info().profiles.length).toBe(2);
  await click("Confirm removal");
  expect(info().profiles.map((p) => p.id)).toEqual(["second"]);
});
