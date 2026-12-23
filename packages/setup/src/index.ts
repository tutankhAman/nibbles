import { providerReady } from "./ready";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { sendRunner } from "../../../apps/runner/src/rpc";
import {
  execute,
  minimalEnv,
  type Execute,
} from "../../adapters/src/host/execute";
import { image } from "../../adapters/src/host/workers";
import { configure, info } from "../../config/src";
import type { Diagnostic, SetupCommand, SetupInfo } from "./types";

type Health = (
  home: string,
  signal: AbortSignal,
) => Promise<number | undefined>;

const health: Health = async (home, signal) => {
  try {
    const runner = await sendRunner(home, { op: "health" }, signal);
    if (runner.live && runner.ready) return runner.pid;
  } catch {
    signal.throwIfAborted();
  }
};

function providerStatus(state: SetupInfo): Diagnostic {
  const configured = state.profiles.find((p) => p.id === state.defaultId);
  const ready = providerReady(state);
  return {
    name: "AI provider",
    ok: ready,
    detail: state.legacy
      ? "Legacy Meta and Tirion"
      : configured
        ? ready
          ? configured.name + " · " + configured.model
          : "Connection test required"
        : "Not configured",
    ...(!ready && {
      fix: "Choose a provider and test the connection in setup.",
    }),
  };
}

export async function diagnostics(
  home: string,
  state: SetupInfo,
  signal: AbortSignal,
  exec: Execute = execute,
  check: Health = health,
): Promise<Diagnostic[]> {
  const mac = process.platform === "darwin";
  async function inspect(...argv: string[]) {
    try {
      const result = await exec({
        cwd: home,
        argv,
        signal,
        env: minimalEnv(),
        timeoutMs: 5000,
        maxBytes: 65536,
      });
      return result.code === 0 ? result.stdout.trim() : undefined;
    } catch {
      signal.throwIfAborted();
    }
  }
  const [git, node, docker, github, pid] = await Promise.all([
    inspect("git", "--version"),
    inspect("node", "--version"),
    inspect("docker", "info", "--format", "{{.ServerVersion}}"),
    inspect("gh", "auth", "status", "--hostname", "github.com"),
    check(home, signal),
  ]);
  const [cached, installed] = await Promise.all([
    docker
      ? inspect("docker", "image", "inspect", "--format", "{{.Id}}", image)
      : undefined,
    github === undefined ? inspect("gh", "--version") : undefined,
  ]);
  // Only report parsed versions. Child output can include credentials and host details.
  const nodeVersion = /^v(\d+)\.\d+\.\d+$/.exec(node ?? "");
  const gitVersion = /^git version (\d+\.\d+\.\d+)/.exec(git ?? "")?.[1];
  return [
    {
      name: "Git",
      ok: !!gitVersion,
      detail: gitVersion ?? "Missing or broken",
      fix: gitVersion
        ? undefined
        : mac
          ? "Run xcode-select --install."
          : "Install Git with your Linux package manager.",
    },
    {
      name: "Bun",
      ok: Bun.version === "1.5.0",
      detail: Bun.version,
      ...(Bun.version !== "1.5.0" && {
        fix: "Install the workspace version with bun upgrade --version 1.5.0.",
      }),
    },
    {
      name: "Node.js",
      ok: Number(nodeVersion?.[1]) >= 22,
      detail: nodeVersion?.[0] ?? "Missing or broken",
      ...(Number(nodeVersion?.[1] ?? 0) < 22 && {
        fix: mac
          ? "Install Node.js 22 or later and check your PATH."
          : "Use your Node version manager to install Node.js 22 or later.",
      }),
    },
    {
      name: "Docker",
      ok: !!docker,
      detail: docker
        ? cached
          ? "Running · image ready"
          : "Running · image needed"
        : "Unavailable",
      fix: docker
        ? undefined
        : mac
          ? "Install and start Docker Desktop."
          : "Install Docker Engine and grant your user access to its daemon.",
    },
    {
      name: "GitHub CLI",
      ok: github !== undefined,
      detail:
        github !== undefined
          ? "Authenticated"
          : installed
            ? "Signed out · optional for local projects"
            : "Missing · optional for local projects",
      fix:
        github !== undefined
          ? undefined
          : installed
            ? "Run gh auth login."
            : mac
              ? "Run brew install gh and gh auth login."
              : "Install gh from cli.github.com and run gh auth login.",
    },
    providerStatus(state),
    {
      name: "Runner",
      ok: !!pid,
      detail: pid ? "Ready · PID " + pid : "Stopped",
      ...(!pid && {
        fix: "Start the runner during verification or run bun run nibbles runner.",
      }),
    },
  ];
}

async function start(home: string, signal: AbortSignal, active: () => boolean) {
  if (await health(home, signal)) return true;
  signal.throwIfAborted();
  if (!active()) return false;
  const child = spawn(process.execPath, [Bun.main, "runner"], {
    stdio: "ignore",
    detached: true,
    env: { ...process.env, NIBBLES_HOME: home },
  });
  let failed = false;
  child.once("error", () => {
    failed = true;
  });
  child.unref();
  for (let i = 0; i < 50 && !failed; i++) {
    await delay(200, undefined, { signal });
    if (await health(home, signal)) return true;
    if (child.exitCode !== null || child.signalCode !== null) break;
  }
  return false;
}

export async function onboarding(
  home: string,
  cmd: SetupCommand,
  signal: AbortSignal,
  active: () => boolean,
): Promise<SetupInfo> {
  signal.throwIfAborted();
  if (!active()) throw Error("Session expired");
  if (
    cmd.command !== "doctor" &&
    cmd.command !== "prepare" &&
    cmd.command !== "startRunner"
  )
    return configure(home, cmd, signal, active);
  const state = info(home);
  if (state.error) return state;
  if (Object.keys(cmd).length !== 1)
    return { ...state, error: "Unexpected setup options." };
  if (cmd.command === "prepare") {
    const pulled = await execute({
      cwd: home,
      env: minimalEnv(),
      argv: ["docker", "pull", image],
      signal,
      timeoutMs: 180000,
    }).catch(() => undefined);
    signal.throwIfAborted();
    if (pulled?.code !== 0)
      return {
        ...state,
        error: "Docker image pull failed. Check Docker and network access.",
      };
  }
  if (cmd.command === "startRunner") {
    if (!providerStatus(state).ok)
      return {
        ...state,
        error: "Test your selected providers before starting the runner.",
      };
    if (!(await start(home, signal, active)))
      return {
        ...state,
        error:
          "Runner unavailable. Run bun run nibbles runner in a terminal to inspect startup.",
      };
  }
  const rows = await diagnostics(home, state, signal);
  if (!active()) throw Error("Session expired");
  return { ...state, diagnostics: rows };
}
