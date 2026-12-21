import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import {
  dockerUser,
  image,
  minimalEnv,
  type Execute,
  type Installation,
} from "../../../adapters/src/host";
import { isBindSource, isMountPath } from "../../../adapters/src/host/mount";
import {
  workerLabels,
  cleanupWorker,
  validateOwner,
} from "../../../adapters/src/host/workers";
import { workspace, workspaceMount } from "../../../adapters/src/lab/workspace";
import { moduleName } from "../../../contracts/src";
import { check } from "./candidate";

const worker = `
import { readFileSync,writeFileSync,mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { spawnSync } from "node:child_process";
const {path,source,config} = JSON.parse(readFileSync(0,"utf8"));
mkdirSync(dirname(path), {recursive:true});
writeFileSync(path,source);
writeFileSync(".oxfmtrc.json",config);
const result = spawnSync(process.execPath,["/target/node_modules/oxfmt/bin/oxfmt","--config",".oxfmtrc.json","--write",path],{stdio:"ignore"});
if (result.status !== 0) process.exit(1);
process.stdout.write(readFileSync(path));
`;
export type WorkerOptions = {
  owner: string;
  exec: Execute;
  signal?: AbortSignal;
};
export async function format(
  install: Installation,
  module: string,
  source: string,
  config: string,
  { owner, exec, signal }: WorkerOptions,
) {
  signal?.throwIfAborted();
  validateOwner(owner);
  const cwd = install.root,
    cache = dirname(cwd);
  const modules = join(install.targetDir, "node_modules");
  check(isMountPath(modules) && isBindSource(modules));
  const path = `pkgs/core/src/${moduleName.parse(module)}/test.ts`;
  const user = dockerUser(),
    name = "nibbles-lab-" + randomUUID();
  const argv = [
    "docker",
    "run",
    "--rm",
    "--pull=never",
    "--name",
    name,
    ...workerLabels(cache, name, owner),
    "--init",
    "-i",
    "--network",
    "none",
    "--user",
    user,
    "--cpus",
    "2",
    "--memory",
    "1g",
    "--pids-limit",
    "128",
    "--cap-drop",
    "ALL",
    "--security-opt=no-new-privileges",
    "--read-only",
    "--tmpfs",
    workspaceMount(user),
    "-w",
    workspace,
    "--env",
    "HOME=" + workspace,
    "--env",
    "TMPDIR=" + workspace,
    "--mount",
    `type=bind,src=${modules},dst=/target/node_modules,readonly`,
    image,
    "timeout",
    "20",
    "node",
    "--input-type=module",
    "-e",
    worker,
  ];
  let result;
  try {
    result = await exec({
      argv,
      cwd,
      env: minimalEnv(),
      signal,
      input: JSON.stringify({ path, source, config }),
      timeoutMs: 30_000,
      maxBytes: 320 * 1024,
    });
    signal?.throwIfAborted();
  } catch {
    await cleanupWorker(cwd, cache, name, owner, exec);
    throw Error("Formatting failed");
  }
  if (result.code !== 0 || !result.stdout) throw Error("Formatting failed");
  return result.stdout;
}
