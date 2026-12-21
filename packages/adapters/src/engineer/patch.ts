import {
  appendFileSync,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import { resolve } from "node:path";
import { execute, minimalEnv } from "../host";
import {
  digest,
  moduleName,
  patchSchema,
  type Patch,
} from "../../../contracts/src";
import { renderTest, type Proposal } from "./render";

async function git(cwd: string, args: string[], input?: string) {
  const result = await execute({
    cwd,
    input,
    argv: [
      "git",
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "core.fsmonitor=false",
      "-c",
      "core.filemode=true",
      ...args,
    ],
    env: {
      ...minimalEnv(),
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_NO_REPLACE_OBJECTS: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_ATTR_NOSYSTEM: "1",
      GIT_NO_LAZY_FETCH: "1",
      GIT_TERMINAL_PROMPT: "0",
      GIT_ALLOW_PROTOCOL: "",
      GIT_OPTIONAL_LOCKS: "0",
    },
    timeoutMs: 5000,
    maxBytes: 32767,
  });
  if (result.code || result.stderr) throw new Error();
  return result.stdout;
}

async function blobId(dir: string, source: string) {
  return (
    await git(dir, ["hash-object", "--no-filters", "--stdin"], source)
  ).trim();
}

function append(file: string, original: string, block: string) {
  if (realpathSync(file) !== file) throw new Error();
  const fd = openSync(
    file,
    constants.O_APPEND | constants.O_RDWR | constants.O_NOFOLLOW,
  );
  try {
    const stat = fstatSync(fd);
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.mode & 0o111 ||
      stat.size !== Buffer.byteLength(original) ||
      readFileSync(fd, "utf8") !== original
    )
      throw new Error();
    appendFileSync(fd, block);
  } finally {
    closeSync(fd);
  }
}

async function readOriginal(dir: string, path: string) {
  const file = resolve(dir, path);
  if (realpathSync(file) !== file) throw new Error();
  const stat = lstatSync(file);
  if (
    !stat.isFile() ||
    stat.nlink !== 1 ||
    stat.mode & 0o111 ||
    stat.size > 256 * 1024
  )
    throw new Error();
  const keys = await git(dir, [
    "config",
    "--local",
    "--no-includes",
    "--null",
    "--name-only",
    "--list",
  ]);
  if (
    keys
      .split("\0")
      .some((key) =>
        /^(?:include(?:if)?\.|filter\.|diff\.|core\.(?:fsmonitor|hookspath|worktree|attributesfile)|extensions\.worktreeconfig)/i.test(
          key,
        ),
      )
  )
    throw new Error();
  if (
    await git(dir, [
      "status",
      "--porcelain=v1",
      "-z",
      "--untracked-files=all",
      "--ignore-submodules=none",
    ])
  )
    throw new Error();
  const original = new TextDecoder("utf-8", {
    fatal: true,
    ignoreBOM: true,
  }).decode(readFileSync(file));
  if (original.includes("\0") || !original.endsWith("\n")) throw new Error();
  const before = await blobId(dir, original);
  const entry = await git(dir, [
    "ls-files",
    "-v",
    "--stage",
    "--full-name",
    "--",
    path,
  ]);
  if (entry !== `H 100644 ${before} 0\t${path}\n`) throw new Error();
  return { file, original, before };
}

export async function createPatch(
  dir: string,
  module: string,
  proposal: Proposal,
): Promise<Patch> {
  try {
    const path = `pkgs/core/src/${moduleName.parse(module)}/test.ts`;
    if (lstatSync(dir).isSymbolicLink()) throw new Error();
    const root = realpathSync(dir);
    const { file, original, before } = await readOriginal(root, path);
    const { title, testSource } = renderTest(module, original, proposal);
    const appended = testSource.slice(original.length);
    const after = await blobId(root, testSource);
    append(file, original, appended);
    const diff = await git(root, [
      "diff",
      "--full-index",
      "--no-ext-diff",
      "--no-textconv",
      "--no-renames",
      "--no-color",
      "HEAD",
      "--",
    ]);
    const lines = diff.split("\n");
    if (
      lines[1] !== `index ${before}..${after} 100644` ||
      lines.slice(4).some((line) => line.startsWith("-"))
    )
      throw new Error();
    const patch = patchSchema.safeParse({
      version: 1,
      module,
      path,
      title,
      diff,
      id: digest(diff),
      testId: digest(appended),
      beforeDigest: digest(original),
      afterDigest: digest(testSource),
    });
    if (!patch.success) throw new Error();
    return patch.data;
  } catch {
    throw new Error("Patch rejected");
  }
}
