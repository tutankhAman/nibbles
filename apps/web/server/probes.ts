import { lstatSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import {
  execute,
  type Execute,
  minimalEnv,
  prepare,
} from "../../../packages/adapters/src/host";
import { Lab } from "../../../packages/adapters/src/lab";
import {
  forkApi,
  forkEnv,
} from "../../../packages/adapters/src/fork/transport";
import {
  hasRankingMetrics,
  signalsSchema,
} from "../../../packages/adapters/src/signals";
import { readTree } from "../../../packages/adapters/src/ranking/tree";
import { target, forkBase } from "../../../packages/contracts/src/identity";
import { loginSchema } from "./draft";
import type { CheckId } from "../src/setup/model";

type Account = { login: string; canList: boolean };
type Options = {
  home: string;
  toolchain: string;
  health: (
    s: AbortSignal,
    omega?: boolean,
  ) => Promise<{ live: boolean; ready: boolean }>;
};
type Dependencies = {
  exec: Execute;
  repo: (s: AbortSignal) => Promise<unknown>;
  branch: (s: AbortSignal) => Promise<unknown>;
  tree: typeof readTree;
  baseline: (modules: string[], s: AbortSignal) => Promise<boolean>;
};

const serviceSchema = z.object({
  live: z.literal(true),
  ready: z.literal(true),
});
const repoSchema = z.object({
  id: z.literal(target.repoId),
  default_branch: z.literal("main"),
  fork: z.literal(true),
  permissions: z.object({ push: z.literal(true) }),
});
const branchSchema = z.object({
  commit: z.object({ sha: z.literal(forkBase) }),
});
const testSchema = z.object({
  outcome: z.literal("passed"),
  failed: z.literal(0),
  passed: z.number().int().positive(),
});
const authSchema = z.object({
  data: z.object({
    statuses: z
      .array(
        z.object({
          status: z.literal("ok"),
          profile: z.literal("chatgpt"),
          provider: z.literal("chatgpt"),
          oauth_configured: z.literal(true),
        }),
      )
      .length(1),
  }),
});
const configSchema = z.object({ data: z.object({ value: z.string() }) });
const settings = [
  ["roles.build", "gpt-6-3-astra"],
  ["model_profiles.gpt-6-3-astra.base_model", "gpt-6.3-astra"],
  ["model_profiles.gpt-6-3-astra.provider_profile", "chatgpt"],
] as const;

async function guarded<T>(
  s: AbortSignal,
  fallback: T,
  run: () => Promise<T>,
): Promise<T> {
  s.throwIfAborted();
  try {
    const result = await run();
    s.throwIfAborted();
    return result;
  } catch {
    s.throwIfAborted();
    return fallback;
  }
}

export function machineProbes(
  { home, toolchain, health }: Options,
  deps: Partial<Dependencies> = {},
) {
  const exec = deps.exec ?? execute;

  function checkout(): boolean {
    try {
      const path = resolve(home, "cache", "installed", "target");
      const stat = lstatSync(path);
      return (
        stat.isDirectory() &&
        (stat.mode & 0o077) === 0 &&
        realpathSync(path) === path
      );
    } catch {
      return false;
    }
  }

  async function command(
    argv: string[],
    s: AbortSignal,
  ): Promise<string | null> {
    return guarded<string | null>(s, null, async () => {
      const result = await exec({
        argv,
        cwd: home,
        env: argv[0] === "gh" ? forkEnv() : minimalEnv(),
        signal: s,
        timeoutMs: 10000,
        maxBytes: 65536,
      });
      return result.code === 0 ? result.stdout.trim() : null;
    });
  }

  function gh(endpoint: string, query: string, s: AbortSignal) {
    return command(
      ["gh", "api", "--hostname", "github.com", endpoint, "--jq", query],
      s,
    );
  }

  async function viewer(s: AbortSignal): Promise<string | null> {
    const parsed = loginSchema.safeParse(await gh("user", ".login", s));
    return parsed.success ? parsed.data : null;
  }

  function account(s: AbortSignal): Promise<Account | null> {
    return guarded<Account | null>(s, null, async () => {
      const login = await viewer(s);
      if (login === null) return null;
      const count = await gh("user/repos?per_page=1", "length", s);
      return { login, canList: count === "0" || count === "1" };
    });
  }

  async function github(
    login: string | null,
    s: AbortSignal,
  ): Promise<boolean> {
    if (login === null || (await viewer(s)) !== login) return false;
    s.throwIfAborted();
    const repo = deps.repo
      ? await deps.repo(s)
      : await forkApi(home, s).github("");
    return repoSchema.safeParse(repo).success;
  }

  async function localBaseline(
    modules: string[],
    s: AbortSignal,
  ): Promise<boolean> {
    const module = modules[0];
    if (!module) return false;
    const install = await prepare(join(home, "cache"), toolchain, {
      offline: true,
      signal: s,
    });
    s.throwIfAborted();
    const result = await new Lab(install, { timezone: "UTC", signal: s }).test(
      module,
    );
    return testSchema.safeParse(result).success;
  }

  async function baseline(modules: string[], s: AbortSignal): Promise<boolean> {
    if (modules.length === 0) return false;
    const branch = deps.branch
      ? await deps.branch(s)
      : await forkApi(home, s).github("branches/main");
    s.throwIfAborted();
    if (!branchSchema.safeParse(branch).success) return false;
    return (await (deps.baseline ?? localBaseline)(modules, s)) === true;
  }

  async function sonar(modules: string[], s: AbortSignal): Promise<boolean> {
    if (modules.length === 0) return false;
    const tree = await (deps.tree ?? readTree)(modules, s);
    s.throwIfAborted();
    return (
      tree instanceof Map &&
      modules.every((module) => {
        const parsed = signalsSchema.safeParse(tree.get(module));
        return parsed.success && hasRankingMetrics(parsed.data, forkBase);
      })
    );
  }

  async function tirionJson(args: string[], s: AbortSignal): Promise<unknown> {
    const output = await command(["tirion", ...args, "--json"], s);
    return output === null ? null : JSON.parse(output);
  }

  async function tirion(s: AbortSignal): Promise<boolean> {
    const auth = await tirionJson(["auth", "status", "chatgpt"], s);
    if (!authSchema.safeParse(auth).success) return false;
    for (const [field, expected] of settings) {
      const config = await tirionJson(["config", "show", field], s);
      if (configSchema.parse(config).data.value !== expected) return false;
    }
    return true;
  }

  async function live(s: AbortSignal, omega: boolean): Promise<boolean> {
    return serviceSchema.safeParse(await health(s, omega)).success;
  }

  function check(
    id: CheckId,
    modules: string[],
    login: string | null,
    s: AbortSignal,
  ): Promise<boolean> {
    return guarded(s, false, async () => {
      switch (id) {
        case "runner":
        case "omega":
          return live(s, id === "omega");
        case "github":
          return github(login, s);
        case "baseline":
          return baseline(modules, s);
        case "sonar":
          return sonar(modules, s);
        case "tirion":
          return tirion(s);
        default:
          return false;
      }
    });
  }

  return { account, checkout, check };
}
