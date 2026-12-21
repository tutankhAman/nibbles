import { randomUUID } from "node:crypto";
import { isAbsolute, join } from "node:path";
import { moduleName } from "../../../contracts/src";
import {
  type Installation,
  type Execute,
  dockerUser,
  image,
  minimalEnv,
  execute,
  type Result,
} from "../host";
import { isBindSource } from "../host/mount";
import { worker } from "./worker";
import { workspace, workspaceMount } from "./workspace";

export type Options = {
  exec?: Execute;
  signal?: AbortSignal;
  timezone?: string;
};
export type Job = {
  kind: "scan" | "test" | "property";
  module: string;
  source?: string;
  testSource?: string;
  quality?: boolean;
};

const targetPaths = [
  "node_modules",
  "pkgs/core/src",
  "pkgs/core/package.json",
  "pkgs/core/node_modules",
  "pkgs/tz/src",
  "pkgs/tz/package.json",
  "pkgs/utc/src",
  "pkgs/utc/package.json",
];

function mount(root: string, destination: string, path: string) {
  const source = join(root, path);
  const kind = path.endsWith("/package.json") ? "file" : "directory";
  if (
    !isAbsolute(root) ||
    /[\p{Cc}",']/u.test(root) ||
    !isBindSource(source, kind)
  )
    throw Error("Invalid sandbox mount");
  return [
    "--mount",
    `type=bind,src=${source},dst=${destination}/${path},readonly`,
  ];
}

function validate(job: Job, zone: string) {
  moduleName.parse(job.module);
  if (
    !["scan", "test", "property"].includes(job.kind) ||
    (job.kind === "property" && job.module !== "isWithinInterval")
  )
    throw Error("Invalid sandbox job");
  try {
    if (typeof zone !== "string" || !/^[A-Za-z][A-Za-z0-9_+/-]*$/.test(zone))
      throw Error();
    new Intl.DateTimeFormat("en", { timeZone: zone });
  } catch {
    throw Error("Invalid sandbox timezone");
  }
}

export async function runSandbox(
  install: Installation,
  { exec = execute, signal, timezone = "UTC" }: Options,
  job: Job,
): Promise<Result> {
  validate(job, timezone);
  const name = `nibbles-lab-${randomUUID()}`;
  const user = dockerUser();
  const argv = [
    "docker",
    "run",
    "--rm",
    "--pull=never",
    "--name",
    name,
    "--init",
    "-i",
    "--network",
    "none",
    "--user",
    user,
    "--cpus",
    "2",
    "--memory",
    "2g",
    "--pids-limit",
    "256",
    "--cap-drop",
    "ALL",
    "--security-opt=no-new-privileges",
    "--read-only",
    "--tmpfs",
    workspaceMount(user),
    "-w",
    workspace,
    "--env",
    `HOME=${workspace}`,
    "--env",
    `TMPDIR=${workspace}`,
    "--env",
    `TZ=${timezone}`,
    ...targetPaths.flatMap((path) => mount(install.targetDir, "/target", path)),
    ...mount(install.toolsDir, "/tools", "node_modules"),
    image,
    "timeout",
    "180",
    "node",
    "--input-type=module",
    "-e",
    worker,
  ];
  const base = { cwd: install.root, env: minimalEnv() };
  try {
    const result = await exec({
      ...base,
      argv,
      signal,
      input: JSON.stringify(job),
      timeoutMs: job.kind === "scan" ? 190000 : 60000,
      maxBytes: 4 * 1024 * 1024,
    });
    signal?.throwIfAborted();
    return result;
  } catch (error) {
    try {
      await exec({
        ...base,
        argv: ["docker", "rm", "-f", name],
        timeoutMs: 5000,
        maxBytes: 4096,
      });
    } catch {
      /* --rm may already have removed it. */
    }
    throw sandboxError(error, signal);
  }
}

function sandboxError(error: unknown, signal?: AbortSignal) {
  if (signal?.aborted) return Error("Sandbox aborted");
  if (error instanceof Error && error.message === "Command timed out")
    return Error("Sandbox timed out");
  return Error("Sandbox execution failed");
}
