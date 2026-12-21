import {
  lstat,
  mkdtemp,
  rm,
  realpath,
  readdir,
  readFile,
} from "node:fs/promises";
import { dirname, resolve, join } from "node:path";
import { execute, minimalEnv, type Execute } from "./execute";
import { validateOwner } from "./workers";

export type Installation = {
  root: string;
  targetDir: string;
  toolsDir: string;
  gitDir: string;
};
export const targetSha = "a9739fb3e5384a810e90d7376446f6d84ecc5029";
export const origin = "https://github.com/tutankhAman/date-fns.git";
export type HostOptions = {
  signal?: AbortSignal;
  offline?: boolean;
  owner?: string;
  exec?: Execute;
};

function invalid(): never {
  throw new Error("Invalid Git installation");
}

async function checkRoot({ root, gitDir }: Installation) {
  if (
    resolve(root) !== root ||
    dirname(gitDir) !== root ||
    resolve(gitDir) !== gitDir ||
    gitDir === root ||
    (await realpath(root).catch(invalid)) !== root
  )
    invalid();
  const stat = await lstat(root).catch(invalid);
  if (!stat.isDirectory() || (stat.mode & 0o077) !== 0) invalid();
}

async function checkMetadata(dir: string, top = true): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(invalid);
  for (const entry of entries) {
    const name = entry.name.toLowerCase();
    const path = join(dir, entry.name);
    if (name === "alternates" || (top && name === "commondir")) invalid();
    if (entry.isDirectory()) await checkMetadata(path, false);
    else if (!entry.isFile()) invalid();
    else if (top && name === "config") {
      const config = await readFile(path, "utf8").catch(invalid);
      const allowed =
        /^(?:\[core\]|(?:repositoryformatversion|filemode|bare|ignorecase|precomposeunicode|symlinks|logallrefupdates)\s*=\s*(?:0|true|false))$/i;
      if (
        config
          .split("\n")
          .some((line) => line.trim() && !allowed.test(line.trim()))
      )
        invalid();
    }
  }
}

async function checkRepo(install: Installation) {
  await checkRoot(install);
  if (!(await lstat(install.gitDir).catch(invalid)).isDirectory()) invalid();
  await checkMetadata(install.gitDir);
}

async function run(
  { root, gitDir }: Installation,
  { signal, exec = execute }: HostOptions,
  ...args: string[]
) {
  const { PATH, LANG, TMPDIR } = minimalEnv();
  const env = {
    PATH,
    LANG,
    TMPDIR,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_ALLOW_PROTOCOL: "https",
    GIT_NO_LAZY_FETCH: "1",
  };
  const argv = [
    "git",
    "-c",
    "credential.helper=",
    "-c",
    "core.hooksPath=/dev/null",
    "-c",
    "core.autocrlf=false",
    "-c",
    "core.fsmonitor=false",
    "-c",
    "core.attributesfile=/dev/null",
    "--git-dir",
    gitDir,
    ...args,
  ];
  const result = await exec({
    argv,
    cwd: root,
    env,
    signal,
    timeoutMs: 120_000,
  });
  if (result.code !== 0) throw new Error("Git command failed");
  return result.stdout.trim();
}

export async function verifyTarget(
  install: Installation,
  options: HostOptions,
): Promise<void> {
  await checkRepo(install);
  if (
    (await run(install, options, "rev-parse", "--is-bare-repository")) !==
      "true" ||
    (await run(
      install,
      options,
      "rev-parse",
      "--verify",
      `${targetSha}^{commit}`,
    )) !== targetSha
  )
    throw new Error("Git verification failed");
}

export async function fetchTarget(
  install: Installation,
  options: HostOptions,
): Promise<void> {
  if (options.offline) throw new Error("Git offline");
  await checkRoot(install);
  if ((await readdir(install.root).catch(invalid)).length) invalid();
  await run(install, options, "init", "--bare", "--template=");
  await checkRepo(install);
  await run(
    install,
    options,
    "fetch",
    "--no-tags",
    "--depth=1",
    origin,
    targetSha,
  );
  await run(install, options, "update-ref", "refs/heads/main", targetSha);
  await verifyTarget(install, options);
}

async function ownedDirectory(dir: string, ino: number) {
  const stat = await lstat(dir).catch((err: NodeJS.ErrnoException) =>
    err.code === "ENOENT" ? undefined : invalid(),
  );
  if (stat && (!stat.isDirectory() || stat.ino !== ino)) invalid();
  return !!stat;
}

async function cleanup(
  install: Installation,
  dir: string,
  ino: number,
  exec?: Execute,
) {
  await checkRepo(install);
  await ownedDirectory(dir, ino);
  try {
    await run(install, { exec }, "worktree", "remove", "--force", dir);
  } finally {
    if (await ownedDirectory(dir, ino))
      await rm(dir, { recursive: true, force: true }).catch(invalid);
  }
}

export async function withWorktree<T>(
  install: Installation,
  fn: (dir: string) => Promise<T>,
  options: HostOptions = {},
): Promise<T> {
  const { owner } = options;
  if (owner !== undefined) validateOwner(owner);
  await verifyTarget(install, options);
  // A killed owner leaves an isolated directory. Never adopt or prune its files.
  const prefix = owner ? ".quarantine-worktree-" + owner + "-" : "trial-";
  const dir = await mkdtemp(join(install.root, prefix)).catch(invalid);
  const { ino } = await lstat(dir).catch(invalid);
  let completed = false;
  try {
    await run(install, options, "worktree", "add", "--detach", dir, targetSha);
    if (!(await ownedDirectory(dir, ino))) invalid();
    const value = await fn(dir);
    completed = true;
    return value;
  } finally {
    await cleanup(install, dir, ino, options.exec).catch((error) => {
      if (completed) throw error;
    });
  }
}
