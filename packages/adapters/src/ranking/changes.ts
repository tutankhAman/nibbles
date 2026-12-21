import { lstat, mkdtemp, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { target } from "../../../contracts/src";
import { execute, minimalEnv, type Execute } from "../host";
import { origin } from "../host/git";

async function history(cwd: string, exec: Execute, signal?: AbortSignal) {
  const { PATH } = minimalEnv();
  async function git(...args: string[]) {
    signal?.throwIfAborted();
    const result = await exec({
      cwd,
      signal,
      timeoutMs: args[0] === "fetch" ? 60_000 : 5000,
      argv: [
        "git",
        "-c",
        "credential.helper=",
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "http.followRedirects=false",
        "--git-dir",
        cwd,
        ...args,
      ],
      env: {
        PATH,
        HOME: cwd,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_TERMINAL_PROMPT: "0",
        GIT_NO_LAZY_FETCH: "1",
        GIT_ALLOW_PROTOCOL: args[0] === "fetch" ? "https" : "",
      },
    });
    signal?.throwIfAborted();
    if (result.code !== 0) throw Error("Git history unavailable");
    return result.stdout;
  }
  await git("init", "--bare", "--template=");
  await git(
    "fetch",
    "--no-tags",
    "--no-recurse-submodules",
    "--depth=100",
    "--filter=blob:none",
    origin,
    target.baseSha,
  );
  if (
    (
      await git("rev-parse", "--verify", target.baseSha + "^{commit}")
    ).trim() !== target.baseSha
  )
    throw Error("Unexpected history revision");
  // The shallow boundary has no visible parent and would otherwise count every file.
  return git(
    "log",
    "--first-parent",
    "--min-parents=1",
    "--max-count=99",
    "--format=",
    "--name-only",
    "--no-renames",
    "--no-textconv",
    "--no-ext-diff",
    "-z",
    target.baseSha,
    "--",
    ":(glob)pkgs/core/src/*/index.ts",
  );
}

async function recent(root: string, exec: Execute, signal?: AbortSignal) {
  const stat = await lstat(root);
  if (
    !stat.isDirectory() ||
    stat.uid !== process.getuid?.() ||
    (stat.mode & 0o7777) !== 0o700 ||
    (await realpath(root)) !== root
  )
    throw Error("Invalid history root");
  const cwd = await mkdtemp(join(root, ".history-"));
  const owned = await lstat(cwd);
  try {
    return await history(cwd, exec, signal);
  } finally {
    const current = await lstat(cwd);
    if (
      current.isDirectory() &&
      current.dev === owned.dev &&
      current.ino === owned.ino
    )
      await rm(cwd, { recursive: true });
  }
}

export async function readChanges(
  modules: string[],
  root: string,
  signal?: AbortSignal,
  exec: Execute = execute,
): Promise<Map<string, number> | null> {
  signal?.throwIfAborted();
  try {
    const raw = await recent(root, exec, signal);
    signal?.throwIfAborted();
    const files = new Map(
      modules.map((name) => ["pkgs/core/src/" + name + "/index.ts", name]),
    );
    const counts = new Map(modules.map((name) => [name, 0]));
    for (const path of raw.split("\0")) {
      const name = files.get(path);
      if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return counts;
  } catch {
    signal?.throwIfAborted();
    return null;
  }
}
