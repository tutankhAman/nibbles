import { lstat, realpath } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { execute, minimalEnv, type Execute, type Result } from "./execute";
import { isMountPath } from "./mount";
import { digest } from "../../../contracts/src";

export const image =
  "node@sha256:46b1474ea201f33d5e7e48161021d9951de265d886ec0e638ebfb430ac3e84be";

const hex = /^[0-9a-f]{64}$/;
export function validateOwner(owner: string) {
  if (typeof owner !== "string" || !hex.test(owner))
    throw Error("Invalid worker owner");
}

export function workerLabels(cacheRoot: string, name: string, owner?: string) {
  if (owner === undefined) return [];
  validateOwner(owner);
  return [
    "--label",
    "io.nibbles.owner=" + owner,
    "--label",
    "io.nibbles.scope=" + digest(cacheRoot),
    "--label",
    "io.nibbles.worker=" + name,
  ];
}

const resource =
  /^nibbles-(?:lab-)?[a-f0-9]{8}-(?:[a-f0-9]{4}-)4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const identity =
  "[{{json .Id}},{{json .Name}},{{json .Image}},{{json .Config.Image}}," +
  '{{json (index .Config.Labels "io.nibbles.owner")}},' +
  '{{json (index .Config.Labels "io.nibbles.scope")}},' +
  '{{json (index .Config.Labels "io.nibbles.worker")}}]';
type CleanupOptions = { exec?: Execute; signal?: AbortSignal };
type Docker = (...args: string[]) => Promise<Result>;
type Scope = { owner: string; cache: string; name?: string; legacy?: boolean };

function check(condition: unknown): asserts condition {
  if (!condition) throw Error("Worker cleanup failed");
}
function docker(cwd: string, { exec = execute, signal }: CleanupOptions) {
  const timeout = AbortSignal.timeout(15_000);
  const stop = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const run: Docker = async (...args) => {
    stop.throwIfAborted();
    const result = await exec({
      argv: ["docker", ...args],
      cwd,
      env: minimalEnv(),
      signal: stop,
      timeoutMs: 5_000,
      maxBytes: 8192,
    });
    stop.throwIfAborted();
    return result;
  };
  return { run, signal: stop };
}
async function candidates(run: Docker, { owner, cache, name, legacy }: Scope) {
  const list = await run(
    "container",
    "ls",
    "--all",
    "--quiet",
    "--no-trunc",
    "--filter",
    "label=io.nibbles.owner=" + owner,
    // A legacy home has no trusted path binding. Look across scopes, then verify every candidate.
    ...(legacy ? [] : ["--filter", "label=io.nibbles.scope=" + cache]),
    ...(name ? ["--filter", "label=io.nibbles.worker=" + name] : []),
  );
  check(list.code === 0);
  const data = list.stdout.trim();
  const ids = data ? data.split(/\r?\n/) : [];
  check(
    ids.length <= 8 &&
      new Set(ids).size === ids.length &&
      ids.every((id) => hex.test(id)),
  );
  return ids;
}
async function pinnedImage(run: Docker) {
  const metadata = await run("image", "inspect", "--format", "{{.Id}}", image);
  const id = metadata.stdout.trim();
  check(metadata.code === 0 && /^sha256:[a-f0-9]{64}$/.test(id));
  return id;
}
function verify(raw: string, id: string, imageId: string, scope: Scope) {
  const values: unknown = JSON.parse(raw);
  check(Array.isArray(values) && values.length === 7);
  const [container, path, actual, pinned, owner, cache, name] = values;
  check(container === id && actual === imageId && pinned === image);
  check(cache === scope.cache && owner === scope.owner);
  check(typeof name === "string" && resource.test(name) && path === "/" + name);
  check(!scope.name || name === scope.name);
}

async function confirmRemoval(
  { run, signal }: ReturnType<typeof docker>,
  scope: Scope,
  verified: readonly string[],
) {
  // Docker's auto-removal can still be in progress. Only repeat the read.
  for (const ms of [0, 75, 200, 500, 1000]) {
    if (ms) await delay(ms, undefined, { signal });
    const remaining = await candidates(run, scope);
    if (!remaining.length) return;
    check(remaining.every((id) => verified.includes(id)));
  }
  throw Error("Worker cleanup failed");
}

async function removeOwned(client: ReturnType<typeof docker>, scope: Scope) {
  const { run } = client;
  const ids = await candidates(run, scope);
  if (!ids.length) return 0;
  const imageId = await pinnedImage(run);
  const verified: string[] = [];
  for (const id of ids) {
    const record = await run("container", "inspect", "--format", identity, id);
    if (record.code !== 0) continue;
    verify(record.stdout, id, imageId, scope);
    verified.push(id);
  }
  let removed = 0;
  for (const id of verified) {
    if ((await run("rm", "-f", id)).code === 0) removed++;
  }
  await confirmRemoval(client, scope, verified);
  return removed;
}

export async function cleanupOwned(
  cacheRoot: string,
  owner: string,
  options: CleanupOptions & { legacy?: boolean } = {},
): Promise<number> {
  validateOwner(owner);
  try {
    check(isMountPath(cacheRoot));
    const info = await lstat(cacheRoot);
    check(
      info.isDirectory() &&
        info.uid === process.getuid?.() &&
        (info.mode & 0o7777) === 0o700,
    );
    const cwd = await realpath(cacheRoot);
    return await removeOwned(docker(cwd, options), {
      owner,
      cache: digest(cwd),
      legacy: options.legacy,
    });
  } catch {
    throw Error("Worker cleanup failed");
  }
}

// Cancelling one operation must not stop concurrent workers owned by the same runner.
export async function cleanupWorker(
  cwd: string,
  cacheRoot: string,
  name: string,
  owner: string | undefined,
  exec: Execute,
): Promise<void> {
  check(resource.test(name));
  if (owner === undefined) {
    await exec({
      argv: ["docker", "rm", "-f", name],
      env: minimalEnv(),
      cwd,
      timeoutMs: 5_000,
      maxBytes: 4096,
    });
    return;
  }
  validateOwner(owner);
  await removeOwned(docker(cwd, { exec }), {
    name,
    owner,
    cache: digest(cacheRoot),
  });
}
