import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  writeFile,
} from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { execute, minimalEnv } from "./execute";
import {
  fetchTarget,
  verifyTarget,
  withWorktree,
  targetSha,
  type HostOptions,
  type Installation,
} from "./git";
import * as trusted from "./sources";

export const image =
  "node@sha256:46b1474ea201f33d5e7e48161021d9951de265d886ec0e638ebfb430ac3e84be";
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

async function dependencies(
  { root: cwd, targetDir, toolsDir }: Installation,
  { exec = execute, signal }: HostOptions,
) {
  const docker = async (...args: string[]) => {
    checkAbort({ signal });
    const result = await exec({
      argv: ["docker", ...args],
      env: minimalEnv(),
      cwd,
      signal,
      timeoutMs: 600_000,
    });
    if (result.code !== 0) invalid();
  };
  await checked("Docker image pull failed", () => docker("pull", image));
  for (const [dir, script] of [
    [targetDir, targetScript],
    [toolsDir, toolsScript],
  ]) {
    const name = `nibbles-${randomUUID()}`;
    try {
      await docker(
        "run",
        "--rm",
        "--pull=never",
        "--name",
        name,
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
        "sh",
        "-ec",
        script,
      );
    } catch {
      await checked("Docker cleanup failed", () =>
        exec({
          argv: ["docker", "rm", "-f", name],
          env: minimalEnv(),
          cwd,
          timeoutMs: 10_000,
        }),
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
  for (const dir of [join(install.targetDir, "node_modules"), modules, bin]) {
    if (!(await lstat(dir)).isDirectory()) invalid();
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

export async function prepareWithSources(
  root: string,
  toolchain: string,
  options: HostOptions,
  sources: Sources,
): Promise<Installation> {
  try {
    checkAbort(options);
    if (!isAbsolute(root) || root.split("/").includes("..")) invalid();
    checkMount(root);
    root = resolve(root);
    if (!options.offline) await mkdir(root, { recursive: true, mode: 0o700 });
    if (options.offline && !(await lstat(root).catch(() => undefined)))
      throw new PreparationError("Offline cache unavailable");
    await privateDirectory(root);
    const cache = await realpath(root);
    checkMount(cache);
    const stable = installation(join(cache, "installed"));
    const entries = await readdir(cache);
    if (entries.length) {
      if (entries.length !== 1 || entries[0] !== "installed") invalid();
      await checkVersion(stable.root);
      await verify(stable, options, sources);
      return stable;
    }
    if (options.offline)
      throw new PreparationError("Offline cache unavailable");
    dockerUser();
    const stage = installation(join(cache, "staging"));
    await mkdir(stage.root, { mode: 0o700 });
    await checked("Git checkout failed", async () => {
      await fetchTarget(stage, options);
      await withWorktree(
        stage,
        (dir) =>
          checked("Source verification failed", () =>
            sources.copySources(
              dir,
              toolchain,
              stage.targetDir,
              stage.toolsDir,
            ),
          ),
        options,
      );
    });
    await dependencies(stage, options);
    await verify(stage, options, sources);
    if ((await readdir(cache)).length !== 1) invalid();
    await writeFile(join(stage.root, "version.json"), version, {
      flag: "wx",
      mode: 0o600,
    });
    await rename(stage.root, stable.root);
    return stable;
  } catch (error) {
    checkAbort(options);
    if (error instanceof PreparationError) throw error;
    invalid();
  }
}

function invalid(): never {
  throw Error("Invalid cache");
}
function checkAbort({ signal }: HostOptions) {
  if (signal?.aborted) throw Error("Preparation aborted");
}
function checkMount(path: string) {
  if (/[,"\r\n\0]/.test(path)) invalid();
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
