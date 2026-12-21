import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { execute, minimalEnv } from "./execute";
import {
  fetchTarget,
  fetchForkBase,
  verifyForkBase,
  verifyForkTip,
  verifyTarget,
  withWorktree,
  targetSha,
  type HostOptions,
  type Installation,
} from "./git";
import { isBindSource, isMountPath } from "./mount";
import * as trusted from "./sources";
import { CacheLockError, ensureInstalled } from "./ownership";
import { cleanupWorker, image, validateOwner, workerLabels } from "./workers";
export { image } from "./workers";
const version = JSON.stringify({ targetSha, image, pins: trusted.pins });
const targetScript =
  "npm install --ignore-scripts --prefix /tmp/pnpm --no-fund --no-audit pnpm@12.30.1; /tmp/pnpm/node_modules/.bin/pnpm install --ignore-scripts --frozen-lockfile --reporter=append-only";
const toolsScript = "npm ci --ignore-scripts --no-audit --no-fund";
type Sources = Pick<typeof trusted, "copySources" | "verifySources">;

class PreparationError extends Error {}

async function checked<T>(
  category: string,
  operation: () => Promise<T>,
): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof PreparationError) throw error;
    throw new PreparationError(category);
  }
}

export function dockerUser(
  platform: NodeJS.Platform = process.platform,
  uid = process.getuid?.(),
  gid = process.getgid?.(),
): string {
  if (platform !== "linux") return "node";
  for (const id of [uid, gid]) {
    if (id === undefined || !Number.isSafeInteger(id) || id <= 0)
      throw new PreparationError("Non-root Linux user required");
  }
  return `${uid}:${gid}`;
}

function installation(root: string): Installation {
  return {
    root,
    gitDir: join(root, "target.git"),
    targetDir: join(root, "target"),
    toolsDir: join(root, "tools"),
  };
}

// The immutable source cache predates the fork update. Keep shallow fetches
// in a separate staged repository so interruption cannot lock either live copy.
export function forkRepository(install: Installation): Installation {
  const { root, gitDir } = installation(
    join(install.root, "fork", "installed"),
  );
  return { ...install, root, gitDir };
}

async function prepareFork(install: Installation, options: HostOptions) {
  const repo = forkRepository(install);
  const root = dirname(repo.root);
  await mkdir(root, { recursive: true, mode: 0o700 });
  await privateDirectory(root);
  const created = await ensureInstalled(root, false, (stage) =>
    fetchForkBase(installation(stage), options),
  );
  if (!created) await verifyForkBase(repo, options);
}

async function docker(
  cwd: string,
  options: HostOptions,
  timeoutMs: number,
  ...args: string[]
) {
  checkAbort(options);
  const { exec = execute, signal } = options;
  const result = await exec({
    argv: ["docker", ...args],
    env: minimalEnv(),
    cwd,
    signal,
    timeoutMs,
  });
  checkAbort(options);
  if (result.code !== 0) invalid();
}

function pullImage(cwd: string, options: HostOptions) {
  return checked("Docker image pull failed", () =>
    docker(cwd, options, 600_000, "pull", image),
  );
}

async function hasCachedImage(cwd: string, options: HostOptions) {
  try {
    await docker(
      cwd,
      options,
      10_000,
      "image",
      "inspect",
      "--format",
      "{{.Id}}",
      image,
    );
    return true;
  } catch {
    checkAbort(options);
    if (options.offline)
      throw new PreparationError("Offline image unavailable");
    return false;
  }
}

function recheckForkTip(install: Installation, options: HostOptions) {
  return checked("Fork base verification failed", () =>
    verifyForkTip(install, options),
  );
}

async function dependencies(
  { root: cwd, targetDir, toolsDir }: Installation,
  options: HostOptions,
) {
  const { exec = execute, owner } = options;
  const cacheRoot = dirname(dirname(cwd));
  await pullImage(cwd, options);
  for (const [dir, script] of [
    [targetDir, targetScript],
    [toolsDir, toolsScript],
  ]) {
    const name = `nibbles-${randomUUID()}`;
    try {
      await docker(
        cwd,
        options,
        600_000,
        "run",
        "--rm",
        "--pull=never",
        "--name",
        name,
        ...workerLabels(cacheRoot, name, owner),
        "--user",
        dockerUser(),
        "--env",
        "HOME=/tmp",
        "--cpus",
        "2",
        "--memory",
        "2g",
        "--pids-limit=256",
        "--cap-drop=ALL",
        "--security-opt=no-new-privileges",
        "--mount",
        `type=bind,src=${dir},target=/target`,
        "-w",
        "/target",
        image,
        ...(owner ? ["timeout", "600"] : []),
        "sh",
        "-ec",
        script,
      );
    } catch {
      await checked("Docker cleanup failed", () =>
        cleanupWorker(cwd, cacheRoot, name, owner, exec),
      );
      throw new PreparationError(
        dir === targetDir
          ? "Target dependency installation failed"
          : "Mutation tool installation failed",
      );
    }
  }
}

async function verify(
  install: Installation,
  options: HostOptions,
  sources: Sources,
) {
  await checked("Git verification failed", () =>
    verifyTarget(install, options),
  );
  await checked("Source verification failed", () =>
    sources.verifySources(install.targetDir, install.toolsDir),
  );
  await checked("Installed dependencies failed verification", () =>
    verifyDependencies(install),
  );
  checkAbort(options);
}

async function verifyDependencies(install: Installation) {
  const modules = join(install.toolsDir, "node_modules");
  const bin = join(modules, ".bin");
  for (const dir of [
    join(install.targetDir, "node_modules"),
    join(install.targetDir, "pkgs/core/node_modules"),
    modules,
    bin,
  ]) {
    if (!isBindSource(dir)) invalid();
  }
  for (const name of ["vitest", "stryker"]) {
    const path = await realpath(join(bin, name));
    if (!path.startsWith(modules + "/") || !(await lstat(path)).isFile())
      invalid();
  }
}

async function checkVersion(root: string) {
  await privateDirectory(root);
  const marker = join(root, "version.json");
  const info = await lstat(marker);
  if (
    !info.isFile() ||
    info.size !== version.length ||
    (await readFile(marker, "utf8")) !== version
  )
    invalid();
}

async function buildCache(
  stage: Installation,
  toolchain: string,
  options: HostOptions,
  sources: Sources,
) {
  checkAbort(options);
  dockerUser();
  await checked("Git checkout failed", async () => {
    await fetchTarget(stage, options);
    await checked("Fork base verification failed", () =>
      prepareFork(stage, options),
    );
    await withWorktree(
      stage,
      (dir) =>
        checked("Source verification failed", () =>
          sources.copySources(dir, toolchain, stage.targetDir, stage.toolsDir),
        ),
      options,
    );
  });
  await dependencies(stage, options);
  await verify(stage, options, sources);
  await recheckForkTip(stage, options);
  await writeFile(join(stage.root, "version.json"), version, {
    flag: "wx",
    mode: 0o600,
  });
  checkAbort(options);
}

export async function prepareWithSources(
  root: string,
  toolchain: string,
  options: HostOptions,
  sources: Sources,
): Promise<Installation> {
  try {
    checkAbort(options);
    if (options.owner !== undefined) validateOwner(options.owner);
    if (!isMountPath(root)) invalid();
    root = resolve(root);
    if (!options.offline) await mkdir(root, { recursive: true, mode: 0o700 });
    if (options.offline && !(await lstat(root).catch(() => undefined)))
      throw new PreparationError("Offline cache unavailable");
    await privateDirectory(root);
    const cache = await realpath(root);
    if (!isMountPath(cache)) invalid();
    const stable = installation(join(cache, "installed"));
    const created = await ensureInstalled(
      cache,
      options.offline === true,
      (dir) => buildCache(installation(dir), toolchain, options, sources),
    );
    if (!created) {
      await checkVersion(stable.root);
      await verify(stable, options, sources);
      if (!options.offline)
        await checked("Fork base verification failed", () =>
          prepareFork(stable, options),
        );
      if (!(await hasCachedImage(stable.root, options))) {
        await pullImage(stable.root, options);
        await recheckForkTip(stable, options);
      }
    }
    return stable;
  } catch (error) {
    checkAbort(options);
    if (error instanceof PreparationError || error instanceof CacheLockError)
      throw error;
    invalid();
  }
}

function invalid(): never {
  throw Error("Invalid cache");
}
function checkAbort({ signal }: HostOptions) {
  if (signal?.aborted) throw Error("Preparation aborted");
}
async function privateDirectory(path: string) {
  const info = await lstat(path);
  if (
    !info.isDirectory() ||
    info.uid !== process.getuid?.() ||
    (info.mode & 0o7777) !== 0o700
  )
    invalid();
}

export async function prepare(
  root: string,
  toolchainPath: string,
  options: HostOptions = {},
): Promise<Installation> {
  return prepareWithSources(root, toolchainPath, options, trusted);
}
