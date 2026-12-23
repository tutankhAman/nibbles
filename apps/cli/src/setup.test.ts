import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setupCLI, terminal } from "./setup";
import { PassThrough } from "node:stream";
import { guided, add, assign, selectProfile, type Wizard } from "./wizard";
import type {
  SetupCommand,
  SetupInfo,
  Profile,
} from "../../../packages/setup/src/types";
import { presets } from "../../../packages/providers/src/presets";
import { checkIds } from "../../web/src/setup/model";
import { dashboardService } from "./dashboard-service";

const ready: Profile = {
  ...presets.ollama,
  id: crypto.randomUUID(),
  kind: "ollama",
  model: "fixture",
  hasKey: false,
  tested: true,
};
const state: SetupInfo = {
  profiles: [ready],
  defaultId: ready.id,
  step: 1,
  revision: "test",
  legacy: false,
  overrides: {},
  diagnostics: [
    { name: "Docker", ok: true, detail: "Running · image needed" },
    { name: "Runner", ok: false, detail: "Stopped" },
  ],
};
function fixture(answers: string[], initial = state, failed = "") {
  const logs: string[] = [];
  const commands: SetupCommand[] = [];
  const checks: string[] = [];
  const requests: unknown[] = [];
  let value = initial;
  const w: Wizard = {
    write: (message) => logs.push(message),
    async ask(label, hidden) {
      logs.push(label);
      if (label.startsWith("API key")) expect(hidden).toBe(true);
      const reply = answers.shift();
      if (reply === undefined) throw Error("Unexpected question " + label);
      return reply;
    },
    async setup(cmd) {
      commands.push(structuredClone(cmd));
      if (cmd.command === "advance")
        value = {
          ...value,
          step: cmd.step,
          repository: cmd.repository ?? value.repository,
        };
      if (cmd.command === "save")
        value = {
          ...value,
          profiles: [
            ...value.profiles,
            { ...ready, ...cmd.input, id: crypto.randomUUID() },
          ],
        };
      return value;
    },
    async request(body) {
      requests.push(body);
      const req = body as { action: string; id: string; url: string };
      if (req.action === "check") {
        checks.push(req.id);
        if (req.id === "baseline")
          return {
            passed: true,
            baseline: {
              clean: true,
              suites: 1,
              passed: 2,
              skipped: 0,
              failed: 0,
              file: null,
              elapsed: 5,
            },
          };
        return { passed: failed !== req.id && req.id !== "github" };
      }
      if (req.action === "account") return { account: null, checkout: false };
      if (req.action === "launch") return { started: req.id };
      if (req.action !== "discover") throw Error("Unexpected request");
      return {
        project: {
          name: "fixtures/app",
          localPath: req.url.startsWith("/") ? req.url : undefined,
          id: "chosen",
          sha: "a".repeat(40),
          tests: ["example.spec.ts"],
          framework: "Vitest",
          manager: "npm",
          language: "TypeScript",
          sources: 1,
        },
      };
    },
  };
  return { w, logs, commands, checks, requests };
}

test("five steps verify all six checks and only launch with consent", async () => {
  const f = fixture(["y", "n", "local", ".", "", "y", "", "yes"]);
  await guided(f.w, false);
  expect(f.checks).toEqual([...checkIds]);
  expect(
    f.requests.find(
      (r) =>
        !!r && typeof r === "object" && "action" in r && r.action === "check",
    ),
  ).toMatchObject({ draft: { selection: { revision: "test" } } });
  expect(f.requests).not.toContainEqual({ action: "account" });
  expect(f.requests.at(-1)).toEqual({
    action: "launch",
    id: "chosen",
    file: null,
    preset: "trial",
  });
  expect(
    f.commands.filter((c) => c.command === "advance").map((c) => c.step),
  ).toEqual([2, 3, 4, 5, 6]);
  expect(f.commands).toContainEqual({ command: "prepare" });
  expect(f.logs.join(" ")).toContain("project-report chosen");
});

test("resuming rechecks stale results and declining a night shift never sends launch", async () => {
  const f = fixture(["", "shift", "yes", "", "no"], {
    ...state,
    step: 5,
    repository: "demo/repo",
  });
  await guided(f.w, true);
  expect(f.checks).toEqual([...checkIds]);
  expect(f.requests).toContainEqual({ action: "discover", url: "demo/repo" });
  expect(f.requests).toContainEqual({ action: "account" });
  expect(f.requests).not.toContainEqual(
    expect.objectContaining({ action: "launch" }),
  );
  expect(f.logs.join(" ")).toContain("360 minutes");
});

test("the old provider path keeps Tirion and rejects launches after required failures", async () => {
  const f = fixture(
    ["github", "bad", "demo/repo", "trial", "yes", "yes"],
    { ...state, step: 3, profiles: [], defaultId: undefined, legacy: true },
    "tirion",
  );
  await expect(guided(f.w, true)).rejects.toThrow("required checks");
  expect(f.logs.join(" ")).toContain("✗ Tirion");
  expect(f.checks).toEqual([...checkIds]);
});

test("adding a custom gateway masks keys, accepts manual models and prompts before testing", async () => {
  const f = fixture([
    "unknown",
    "custom",
    "My gateway",
    "https://fixture.example/v1",
    "messages",
    "x-api-key",
    "private",
    "my-model",
    "y",
    "y",
  ]);
  const updated = await add(f.w, state);
  expect(f.commands[0]).toEqual({
    command: "save",
    input: {
      name: "My gateway",
      kind: "custom",
      baseUrl: "https://fixture.example/v1",
      format: "messages",
      auth: "x-api-key",
      key: "private",
      model: "my-model",
    },
  });
  expect(f.logs.join(" ")).not.toContain("private");
  expect(f.logs.join(" ")).toContain("may be billed");
  expect(f.commands.at(-1)).toEqual({
    command: "use",
    id: updated.profiles[1].id,
  });
});

test("defaults and role choices use stable provider IDs", async () => {
  const f = fixture(["", "2", "", "", ""]);
  expect(await selectProfile(f.w, state)).toBe(ready.id);
  await expect(selectProfile(f.w, state, "missing")).rejects.toThrow(
    "Unknown provider",
  );
  await assign(f.w, state);
  expect(f.commands).toEqual([
    { command: "assign", overrides: { planner: ready.id } },
  ]);
});

test("config and providers read the dashboard store, omit credentials and reject unexpected input", async () => {
  const dataRoot = mkdtempSync(join(tmpdir(), "cli-providers-"));
  const signal = new AbortController().signal;
  const output: string[] = [];
  const invoke = (...args: string[]) =>
    setupCLI(args, {
      signal,
      dataRoot,
      out: (s) => output.push(s),
      progress: (s) => output.push(s),
    });
  try {
    const service = dashboardService({ dataRoot, toolchain: "unused" });
    try {
      const saved = (await service.dispatch(
        {
          op: "setup",
          body: {
            action: "onboarding",
            command: "save",
            input: { kind: "ollama", model: "fixture" },
          },
        },
        signal,
        () => true,
      )) as SetupInfo;
      expect(saved.profiles[0].model).toBe("fixture");
      expect(await invoke("config", "--json")).toBe(0);
      expect(JSON.parse(output[0]).defaultId).toBe(saved.defaultId);
      expect(await invoke("providers")).toBe(0);
      expect(await invoke("providers", "use", saved.defaultId!)).toBe(1);
      expect(
        await invoke("providers", "use", "sensitive", "extra", "--json"),
      ).toBe(1);
      expect(output.join(" ")).not.toContain("sensitive");
      expect(output[0]).not.toContain("credential");
    } finally {
      await service.dispose();
    }
  } finally {
    rmSync(dataRoot, { recursive: true, force: true });
  }
});

test("secret entry suppresses key echo and releases terminal listeners on cancellation", async () => {
  const stdin = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode: () => {},
  });
  const stderr = Object.assign(new PassThrough(), { isTTY: true });
  let text = "";
  stderr.on("data", (chunk) => (text += chunk));
  const controller = new AbortController();
  const input = terminal(controller.signal, { stdin, stderr });
  const key = input("API key", true);
  stdin.write("demo-private\r");
  expect(await key).toBe("demo-private");
  const next = input("Model");
  controller.abort();
  await expect(next).rejects.toThrow("Cancelled");
  expect(text).not.toContain("demo-private");
  expect(stdin.listenerCount("keypress")).toBe(0);
  expect(stdin.isPaused()).toBe(true);
});

test("provider commands can save, edit, decline testing, and remove a profile", async () => {
  const dataRoot = mkdtempSync(join(tmpdir(), "cli-provider-edit-"));
  const output: string[] = [];
  const io = {
    signal: new AbortController().signal,
    dataRoot,
    out: (s: string) => output.push(s),
    progress: (s: string) => output.push(s),
  };
  const invoke = (action: string, ...answers: string[]) =>
    setupCLI(["providers", action], io, fixture(answers).w.ask);
  try {
    expect(await invoke("add", "ollama", "", "first", "n")).toBe(0);
    expect(await invoke("edit", "", "", "updated", "n")).toBe(0);
    expect(output.at(-1)).toContain("updated");
    expect(await invoke("test", "", "n")).toBe(1);
    expect(await invoke("remove", "", "y")).toBe(0);
    expect(output.at(-1)).toMatch(/No providers|environment/);
  } finally {
    rmSync(dataRoot, { recursive: true, force: true });
  }
});
