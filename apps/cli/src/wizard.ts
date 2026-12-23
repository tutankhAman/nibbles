import { providerReady } from "../../../packages/setup/src/ready";
import { resolve } from "node:path";
import { presets } from "../../../packages/providers/src/presets";
import {
  kinds,
  roles,
  type Profile,
  type ProviderInput,
  type SetupCommand,
  type SetupInfo,
} from "../../../packages/setup/src/types";
import { initialDraft, checkIds, required } from "../../web/src/setup/model";
import {
  githubName,
  suggested,
  projectLimits,
} from "../../web/src/setup/project";
import type { SetupReply } from "../../web/server/setup";

export type Prompt = (label: string, hidden?: boolean) => Promise<string>;
export type Wizard = {
  ask: Prompt;
  write: (message: string) => void;
  setup: (command: SetupCommand) => Promise<SetupInfo>;
  request: (body: unknown) => Promise<SetupReply>;
};

export class SetupProblem extends Error {}

export async function yes(ask: Prompt, question: string, defaultYes = false) {
  for (;;) {
    const value = (
      await ask(question + (defaultYes ? " [Y/n]" : " [y/N]"))
    ).toLowerCase();
    if (!value) return defaultYes;
    if (["y", "yes"].includes(value)) return true;
    if (["n", "no"].includes(value)) return false;
  }
}

async function choose<T extends string>(
  { write, ask }: Wizard,
  title: string,
  items: readonly T[],
  label: (id: T) => string = String,
  fallback?: T,
): Promise<T> {
  if (!items.length)
    throw new SetupProblem("No providers. Run bun run nibbles providers add.");
  write(title);
  items.forEach((item, i) => write("  " + (i + 1) + ". " + label(item)));
  for (;;) {
    const reply = await ask(
      fallback ? "Choose [" + label(fallback) + "]" : "Choose a number",
    );
    if (!reply && fallback) return fallback;
    const item = items.find((x, i) => x === reply || String(i + 1) === reply);
    if (item) return item;
    write("Choose one of the listed options.");
  }
}

export function showProfiles(state: SetupInfo, write: Wizard["write"]) {
  if (state.legacy) write("Default · Meta and Tirion from your environment");
  if (!state.profiles.length && !state.legacy)
    write("No providers configured. Run bun run setup.");
  for (const profile of state.profiles) {
    write(
      (profile.id === state.defaultId ? "Default · " : "") +
        profile.name +
        " · " +
        profile.model +
        " · " +
        (profile.tested ? "tested" : "untested") +
        " · " +
        profile.id,
    );
  }
  for (const role of roles)
    if (state.overrides[role]) write(role + " → " + state.overrides[role]);
}

export async function selectProfile(w: Wizard, state: SetupInfo, id?: string) {
  if (id) {
    if (!state.profiles.some((p) => p.id === id))
      throw new SetupProblem(
        "Unknown provider ID. Run bun run nibbles providers.",
      );
    return id;
  }
  return choose(
    w,
    "Configured providers",
    state.profiles.map((p) => p.id),
    (key) => {
      const p = state.profiles.find((x) => x.id === key)!;
      return p.name + " · " + p.model;
    },
    state.defaultId,
  );
}

export async function assign(w: Wizard, state: SetupInfo) {
  const overrides: SetupInfo["overrides"] = {};
  const options = state.profiles.filter((p) => p.tested);
  for (const role of roles) {
    const id = await choose(
      w,
      "Choose a provider for " + role,
      ["default", ...options.map((p) => p.id)],
      (key) => {
        const p = options.find((x) => x.id === key);
        return p ? p.name + " · " + p.model : "Use default";
      },
      state.overrides[role] ?? "default",
    );
    if (id !== "default") overrides[role] = id;
  }
  return w.setup({ command: "assign", overrides });
}

async function field(ask: Prompt, title: string, initial?: string) {
  for (;;) {
    const value = await ask(title + (initial ? " [" + initial + "]" : ""));
    if (value || initial) return value || initial!;
  }
}

export const testNotice =
  "Test the connection with a small model request that may be billed?";

export async function add(w: Wizard, state: SetupInfo, previous?: Profile) {
  const kind =
    previous?.kind ??
    (await choose(w, "Select a provider", kinds, (id) => presets[id].name));
  const preset = presets[kind];
  const input: ProviderInput = { kind, model: "" };
  if (previous) input.id = previous.id;
  if (kind === "custom") {
    input.name = await field(w.ask, "Display name", previous?.name);
    input.baseUrl = await field(w.ask, "Base URL", previous?.baseUrl);
    input.format = await choose(
      w,
      "API format",
      ["chat", "responses", "messages"] as const,
      (k) =>
        ({
          chat: "OpenAI Chat Completions",
          responses: "OpenAI Responses",
          messages: "Anthropic Messages",
        })[k],
      previous?.format === "gemini" ? "chat" : (previous?.format ?? "chat"),
    );
    input.auth = await choose(
      w,
      "Authentication",
      ["bearer", "x-api-key", "none"] as const,
      String,
      previous?.auth === "google" ? "bearer" : (previous?.auth ?? "bearer"),
    );
  }
  if (preset.docs) w.write("Provider help · " + preset.docs);
  if ((input.auth ?? preset.auth) !== "none" || kind === "ollama") {
    const hint =
      previous?.hasKey && (!input.baseUrl || input.baseUrl === previous.baseUrl)
        ? "Enter to keep the current key"
        : preset.env
          ? "Enter to use " + preset.env
          : kind === "ollama"
            ? "optional"
            : "required";
    const key = await w.ask("API key (" + hint + ")", true);
    if (key) input.key = key;
  }
  input.model = await field(w.ask, "Model name", previous?.model);
  let saved = await w.setup({ command: "save", input });
  delete input.key;
  const profile = saved.profiles.find((p) =>
    previous
      ? p.id === previous.id
      : !state.profiles.some((old) => old.id === p.id),
  );
  if (!profile)
    throw new SetupProblem("Provider list changed. Review your configuration.");
  w.write("Saved " + profile.name + " · " + profile.model);
  if (await yes(w.ask, testNotice, true)) {
    saved = await w.setup({ command: "test", id: profile.id });
    w.write("Connection verified.");
    if (
      saved.defaultId !== profile.id &&
      (await yes(w.ask, "Use this provider by default?", true))
    )
      saved = await w.setup({ command: "use", id: profile.id });
  }
  return saved;
}

export function showDoctor(state: SetupInfo, write: Wizard["write"]) {
  for (const row of state.diagnostics ?? []) {
    write((row.ok ? "✓ " : "○ ") + row.name + " · " + row.detail);
    if (!row.ok && row.fix) write("  " + row.fix);
  }
}

async function repository(w: Wizard, state: SetupInfo) {
  if (
    state.repository &&
    (await yes(w.ask, "Reuse " + state.repository + "?", true))
  )
    return state.repository;
  const choice = await choose(
    w,
    "Where should Nibbles run?",
    ["github", "local", "example", "later"] as const,
    (k) =>
      ({
        github: "GitHub repository",
        local: "Local Git repository (committed HEAD)",
        example: "Suggested · " + suggested,
        later: "Configure later",
      })[k],
  );
  if (choice === "later") return;
  if (choice === "example") return suggested;
  if (choice === "local")
    return resolve(await field(w.ask, "Local Git repository", "."));
  for (;;) {
    const name = githubName(await w.ask("GitHub URL or owner/repository"));
    if (name) return name;
    w.write("Enter a github.com URL or owner/repository.");
  }
}

const later =
  "Continue later with bun run setup or explore reports with bun run dashboard.";
export async function guided(w: Wizard, run: boolean) {
  const { setup, write, ask, request } = w;
  let state = await setup({ command: "doctor" });
  const progress = async (step: number, repository?: string) => {
    if (state.step < step || (repository && state.repository !== repository))
      state = await setup({
        command: "advance",
        step: Math.max(step, state.step),
        repository,
      });
  };
  write(
    "Nibbles · " +
      (run
        ? "Guided run"
        : state.step > 1 && state.step < 6
          ? "Resuming setup at step " + state.step
          : "Setup"),
  );
  let env = state.diagnostics ?? [];
  if (!run || state.step < 2) {
    write("1/5  Environment");
    showDoctor(state, write);
    if (
      !run &&
      state.step === 1 &&
      !(await yes(ask, "Continue to AI provider setup?", true))
    ) {
      write(later);
      return;
    }
  }
  await progress(2);
  write("2/5  AI provider");
  const selected = state.profiles.find((p) => p.id === state.defaultId);
  if (selected || state.legacy) showProfiles(state, write);
  if (
    (!selected && !state.legacy) ||
    (!run && state.step <= 2 && (await yes(ask, "Add a new provider?")))
  ) {
    state = await add(w, state);
  } else if (
    selected &&
    !selected.tested &&
    (await yes(ask, testNotice, true))
  ) {
    state = await setup({ command: "test", id: selected.id });
  }
  if (!providerReady(state)) {
    write("Test a default provider before continuing. " + later);
    return;
  }
  await progress(3);
  write("3/5  Repository");
  const repo = await repository(w, state);
  if (!repo) {
    write(later);
    return;
  }
  await progress(4, repo);
  const preset = await choose(
    w,
    "Run the whole repository",
    ["trial", "shift"] as const,
    (k) =>
      k === "trial" ? "Trial · 5 minutes" : "Night shift · up to 6 hours",
    "trial",
  );
  write("4/5  Verification");
  if (!env.some((d) => d.name === "Docker" && d.ok))
    throw new SetupProblem("Start Docker and run setup again.");
  if (!env.some((d) => d.name === "Runner" && d.ok)) {
    if (
      !(await yes(
        ask,
        "Start the background runner? Unfinished shifts may resume and incur charges.",
      ))
    ) {
      write(later);
      return;
    }
    write("Starting the runner…");
    const started = await setup({ command: "startRunner" });
    env = started.diagnostics ?? env;
    write(
      started.diagnostics?.find((d) => d.name === "Runner")?.detail ??
        "Runner started.",
    );
  }
  if (
    !(await yes(
      ask,
      "Prepare Docker and run the baseline tests for " + repo + "?",
      true,
    ))
  ) {
    write(later);
    return;
  }
  if (
    env.some((d) => d.name === "Docker" && d.detail.includes("image needed"))
  ) {
    write("Pulling the pinned Node.js image…");
    await setup({ command: "prepare" });
  }
  write("Preparing checkout and locating test files…");
  const result = await request({ action: "discover", url: repo });
  if (!("project" in result))
    throw new SetupProblem(
      "error" in result && result.error
        ? result.error
        : "Repository unavailable.",
    );
  const { project } = result;
  write(
    project.name +
      " · " +
      project.sha.slice(0, 8) +
      " · " +
      project.tests.length +
      " " +
      project.framework +
      (project.tests.length === 1 ? " test file" : " test files"),
  );
  const account = project.localPath
    ? undefined
    : await request({ action: "account" });
  const selection = { id: project.id, file: null };
  const draft = {
    ...initialDraft,
    preset,
    selection: { ...selection, revision: state.revision },
    step: "checks" as const,
    login:
      account && "account" in account ? (account.account?.login ?? null) : null,
  };
  const names = {
    runner: "Runner",
    omega: "Omega",
    tirion: state.legacy ? "Tirion" : "Engineer",
    baseline: "Docker baseline",
    github: "GitHub write access",
    sonar: "SonarQube",
  };
  let ready = true;
  for (const id of checkIds) {
    if (id === "baseline")
      write("Installing dependencies and running the suite in Docker…");
    const check = await request({ action: "check", id, draft });
    const ok = "passed" in check && check.passed;
    const must = required(id, draft);
    write(
      (ok ? "✓ " : must ? "✗ " : "○ ") +
        names[id] +
        (!must ? " (optional)" : "") +
        ("reason" in check && check.reason ? " · " + check.reason : ""),
    );
    if ("baseline" in check && check.baseline)
      write(
        "  " +
          check.baseline.passed +
          " passed · " +
          check.baseline.failed +
          " failed · " +
          check.baseline.skipped +
          " skipped",
      );
    if (!ok && must) ready = false;
  }
  if (!ready)
    throw new SetupProblem(
      "Resolve the required checks above and rerun setup.",
    );
  await progress(5);
  write("5/5  First run");
  showProfiles(state, write);
  const limits = projectLimits[preset];
  write(
    project.name +
      " · " +
      limits.seconds / 60 +
      " minutes maximum · up to " +
      limits.requests +
      " model requests · " +
      limits.tokens +
      " tokens.",
  );
  write(
    "Repository metadata, relevant source and tests may be sent to the configured providers. Usage may incur charges. Results stay local.",
  );
  if (
    !(await yes(
      ask,
      "Start this " + (preset === "trial" ? "trial" : "night shift") + " now?",
    ))
  ) {
    await progress(6);
    write(
      "Setup complete. Explore reports with bun run dashboard or start later with bun run nibbles run.",
    );
    return;
  }
  const launch = await request({ action: "launch", preset, ...selection });
  if (!("started" in launch))
    throw new SetupProblem(
      "error" in launch && launch.error
        ? launch.error
        : "Launch unconfirmed. Check the dashboard before retrying.",
    );
  write(
    "Started " +
      launch.started +
      " · bun run nibbles project-report " +
      launch.started,
  );
  write("View live progress with bun run dashboard.");
  await progress(6);
}
