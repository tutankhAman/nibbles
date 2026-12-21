import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { compareCanonical } from "../../../contracts/src";

export type SourcePins = {
  tree: string;
  targetLock: string;
  toolsLock: string;
  toolsManifest: string;
};
export const pins: SourcePins = {
  tree: "f077e7c6234676bdf2c9b4501459e8538823edd6d3dfe39f888dc0a9f5663652",
  targetLock:
    "6a067b89ea25bfd0ad9d9baba2cca00cf84cee3c8707042069720871fa8ec56f",
  toolsLock: "02dfa3ff44dc0fd181171621f216c28e7a5af43b6c5d5048c4fd8acbdf3e016f",
  toolsManifest:
    "a6df5b80547211fe4ea6e2a6b029278d3ae99eefa34d18d927a801c869df2a4f",
};

const packages = ["core", "tz", "utc"];
const manifests = [...packages, "docs", "dev", "tz/test/engines"].map(
  (name) => `pkgs/${name}/package.json`,
);
const targetFiles = [
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  ...manifests,
];
const toolFiles = ["package.json", "package-lock.json"];

function rootPath(root: string) {
  if (!root || root.split("/").includes(".."))
    throw new Error("Invalid source root");
  return resolve(root);
}

async function checkDirectory(root: string, relative = "") {
  let path = root;
  for (const part of relative.split("/")) {
    path = join(path, part);
    if (!(await lstat(path)).isDirectory())
      throw new Error("Invalid source directory");
  }
}

async function collect(root: string) {
  const files = [...targetFiles];
  const dirs = packages.map((name) => `pkgs/${name}/src`);
  for (const dir of dirs) {
    await checkDirectory(root, dir);
    const entries = await readdir(join(root, dir), { withFileTypes: true });
    if (files.length + dirs.length + entries.length > 10000)
      throw new Error("Source entry limit exceeded");
    for (const entry of entries) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) dirs.push(path);
      else files.push(path);
    }
  }
  return files.sort(compareCanonical);
}

function checkPin(actual: string, expected: string) {
  if (actual !== expected) throw new Error("Source pin mismatch");
}

async function snapshot(
  targetDir: string,
  toolsDir: string,
  expected: SourcePins,
) {
  const target = rootPath(targetDir);
  const tools = rootPath(toolsDir);
  await checkDirectory(target);
  await checkDirectory(tools);
  for (const file of manifests) await checkDirectory(target, dirname(file));
  let remaining = 64 * 1024 * 1024;
  async function load(root: string, path: string) {
    const file = join(root, path);
    const info = await lstat(file);
    if (!info.isFile()) throw new Error("Invalid source file");
    remaining -= info.size;
    if (remaining < 0) throw new Error("Source byte limit exceeded");
    const bytes = await readFile(file);
    return {
      path,
      bytes,
      hash: createHash("sha256").update(bytes).digest("hex"),
    };
  }
  const tree = createHash("sha256");
  const sources = [];
  for (const path of await collect(target)) {
    const file = await load(target, path);
    if (path === "pnpm-lock.yaml") checkPin(file.hash, expected.targetLock);
    tree.update(path).update("\0").update(file.hash).update("\n");
    sources.push(file);
  }
  checkPin(tree.digest("hex"), expected.tree);
  const tooling = [];
  for (const path of toolFiles) {
    const file = await load(tools, path);
    checkPin(
      file.hash,
      path === "package.json" ? expected.toolsManifest : expected.toolsLock,
    );
    tooling.push(file);
  }
  return { sources, tooling };
}

async function writeSnapshot(
  root: string,
  files: { path: string; bytes: Buffer }[],
) {
  for (const { path, bytes } of files) {
    const file = join(root, path);
    await mkdir(dirname(file), { mode: 0o700, recursive: true });
    await writeFile(file, bytes, { flag: "wx", mode: 0o600 });
  }
}

export async function copySources(
  worktree: string,
  toolchain: string,
  targetDir: string,
  toolsDir: string,
  expected: SourcePins = pins,
): Promise<void> {
  const { sources, tooling } = await snapshot(worktree, toolchain, expected);
  const target = rootPath(targetDir);
  const tools = rootPath(toolsDir);
  await mkdir(target, { mode: 0o700 });
  await mkdir(tools, { mode: 0o700 });
  await writeSnapshot(target, sources);
  await writeSnapshot(tools, tooling);
}
export async function verifySources(
  targetDir: string,
  toolsDir: string,
  expected: SourcePins = pins,
): Promise<void> {
  await snapshot(targetDir, toolsDir, expected);
}
