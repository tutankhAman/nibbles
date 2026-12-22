import { randomInt } from "node:crypto";
import {
  lstat,
  mkdtemp,
  rm,
  realpath,
  readdir,
  readFile,
} from "node:fs/promises";
import { dirname, resolve, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { execute, minimalEnv, type Execute, type Result } from "./execute";
import { validateOwner } from "./workers";
import { forkBase, target } from "../../../contracts/src";
import { forkRetryDelay } from "../../../contracts/src/fork-retry";

export type Installation = {
  root: string;
  targetDir: string;
  toolsDir: string;
  gitDir: string;
};
export const targetSha = target.baseSha;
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

async function invoke(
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
  signal?.throwIfAborted();
  const result = await exec({
    argv,
    cwd: root,
    env,
    signal,
    timeoutMs: 120_000,
  });
  signal?.throwIfAborted();
  return result;
}

function output(result: Result, raw = false) {
  if (result.code !== 0) throw new Error("Git command failed");
  return raw ? result.stdout : result.stdout.trim();
}

async function run(
  install: Installation,
  options: HostOptions,
  ...args: string[]
) {
  return output(await invoke(install, options, ...args), args.includes("-z"));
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

const accessPrefixes = [origin, origin + "/"].map(
  (url) => `fatal: unable to access '${url}': `,
);
const transportErrors = new Set([
  "Could not resolve host: github.com",
  "Recv failure: Connection reset by peer",
  "Connection timed out",
  "The requested URL returned error: 502",
  "The requested URL returned error: 503",
  "The requested URL returned error: 504",
  "GnuTLS recv error (-110): The TLS connection was non-properly terminated.",
  "gnutls_handshake() failed: The TLS connection was non-properly terminated.",
]);

// A single Git HTTPS diagnostic for the configured origin, with no partial refs.
function transient({ code, stdout, stderr }: Result) {
  if (code !== 128 || stdout !== "" || typeof stderr !== "string") return false;
  const prefix = accessPrefixes.find((start) => stderr.startsWith(start));
  if (!prefix) return false;
  const reason = stderr.slice(prefix.length).replace(/\r?\n$/, "");
  return (
    transportErrors.has(reason) ||
    /^(?:Connection|Operation) timed out after \d{1,9} milliseconds(?: with 0 bytes received)?$/.test(
      reason,
    ) ||
    /^Failed to connect to github\.com port 443(?: after \d{1,9} ms)?: Connection timed out$/.test(
      reason,
    )
  );
}

type ForkTipOptions = HostOptions & {
  onRetry?: (attempt: 2 | 3, delayMs: number) => void | Promise<void>;
  waitForRetry?: (ms: number) => Promise<void>;
};

export class ForkReadUnavailable extends Error {
  constructor() {
    super("Git command failed");
  }
}

// FETCH_HEAD is shared by all callers. Check main using this process's response.
export async function verifyForkTip(
  install: Installation,
  options: ForkTipOptions,
) {
  if (options.offline) throw Error("Git offline");
  const { onRetry, signal } = options;
  const branch = "refs/heads/main";
  const read = () =>
    invoke(
      install,
      options,
      "ls-remote",
      "--exit-code",
      "--refs",
      origin,
      branch,
    );
  let tip = await read();
  // Only the pre-charge caller opts in by recording each retry before dispatch.
  if (onRetry) {
    const wait =
      options.waitForRetry ??
      ((ms: number) => delay(ms, undefined, { signal }));
    for (const attempt of [2, 3] as const) {
      if (!transient(tip)) break;
      const delayMs = forkRetryDelay(attempt, randomInt);
      await wait(delayMs);
      signal?.throwIfAborted();
      await onRetry(attempt, delayMs);
      tip = await read();
      if (attempt === 3 && transient(tip)) {
        signal?.throwIfAborted();
        throw new ForkReadUnavailable();
      }
    }
  }
  if (output(tip) !== `${forkBase}\t${branch}`) invalid();
}

// The reviewed blobs differ only at line 7 (ubuntu-latest → ubuntu-24.04).
// Match the complete raw tree delta, including modes and NUL delimiters.
const forkDelta =
  ":100644 100644 1ef705723ca7dc455b1be128cade941e70428c63 0dd562dae2e8e8a835a6c4eadb0d907e260b353e M\0.github/workflows/browser_tests.yaml\0";

export async function verifyForkBase(
  install: Installation,
  options: HostOptions,
): Promise<void> {
  try {
    await verifyTarget(install, options);
    const git = (...args: string[]) => run(install, options, ...args);
    if (
      (await git("rev-parse", "--verify", `${forkBase}^{commit}`)) !==
        forkBase ||
      (await git("rev-parse", "--verify", `${forkBase}^1`)) !== targetSha ||
      (await git(
        "diff-tree",
        "--raw",
        "--no-abbrev",
        "--no-renames",
        "--no-commit-id",
        "-r",
        "-z",
        targetSha,
        forkBase,
        "--",
      )) !== forkDelta
    )
      invalid();
    if (!options.offline) await verifyForkTip(install, options);
  } catch {
    if (options.signal?.aborted) throw new Error("Command aborted");
    throw new Error("Fork base verification failed");
  }
}

async function initialize(
  install: Installation,
  options: HostOptions,
): Promise<void> {
  if (options.offline) throw new Error("Git offline");
  await checkRoot(install);
  if ((await readdir(install.root).catch(invalid)).length) invalid();
  await run(install, options, "init", "--bare", "--template=");
  await checkRepo(install);
}

export async function fetchForkBase(
  install: Installation,
  options: HostOptions,
) {
  await initialize(install, options);
  await run(
    install,
    options,
    "fetch",
    "--no-tags",
    "--no-recurse-submodules",
    "--depth=2",
    "--no-write-fetch-head",
    origin,
    `${forkBase}:refs/heads/main`,
  );
  await verifyForkBase(install, options);
}

export async function fetchTarget(
  install: Installation,
  options: HostOptions,
): Promise<void> {
  await initialize(install, options);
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
