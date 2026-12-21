import { afterEach, expect, test } from "bun:test";
import {
  chmodSync,
  linkSync,
  renameSync,
  symlinkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { digest } from "../../../contracts/src";
import { minimalEnv } from "../host";
import { renderTest, type Proposal } from "./render";
import { createPatch } from "./patch";

const name = "isWithinInterval";
const path = `pkgs/core/src/${name}/test.ts`;
const original = `import { describe, expect, it } from "vitest";
import { isWithinInterval } from "./index.ts";

describe("isWithinInterval", () => {});
`;
const proposal: Proposal = {
  title: "returns false one millisecond after the end",
  args: [101, { start: 0, end: 100 }],
  result: "value",
  expected: false,
};
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function fixture(bytes: string | Buffer = original) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "patch-")));
  dirs.push(dir);
  const file = join(dir, path);
  function git(...args: string[]) {
    const result = Bun.spawnSync(["git", ...args], {
      cwd: dir,
      env: {
        ...minimalEnv(),
        HOME: dir,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
      },
    });
    if (!result.success) throw new Error(result.stderr.toString());
    return result.stdout.toString();
  }
  git("init", "-q", "--template=");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, bytes);
  writeFileSync(join(dir, "other"), "tracked");
  git("add", ".");
  git(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "-qm",
    "base",
  );
  return { dir, file, git };
}

test("returns the exact repeatable full-index diff and byte identities", async () => {
  const { dir, file, git } = fixture();
  const { testSource } = renderTest(name, original, proposal);
  const patch = await createPatch(dir, name, proposal);
  expect(readFileSync(file, "utf8")).toBe(testSource);
  const diff = git("diff", "--full-index");
  expect(patch).toEqual({
    version: 1,
    module: name,
    path,
    title: proposal.title,
    diff,
    id: digest(diff),
    testId: digest(testSource.slice(original.length)),
    beforeDigest: digest(original),
    afterDigest: digest(testSource),
  });
  writeFileSync(file, original);
  expect(await createPatch(dir, name, proposal)).toEqual(patch);
});

test("accepts canonical checkouts under an aliased temporary directory", async () => {
  const { dir } = fixture();
  const alias = join(dir, ".git", "scratch");
  symlinkSync(dirname(dir), alias);
  const patch = await createPatch(join(alias, basename(dir)), name, proposal);
  expect(patch.path).toBe(path);
});

test("works in a detached disposable worktree without touching the primary checkout", async () => {
  const { dir, file, git } = fixture();
  const worktree = dir + "-disposable";
  git("worktree", "add", "--detach", "-q", worktree, "HEAD");
  dirs.push(worktree);
  const patch = await createPatch(worktree, name, proposal);
  expect(patch.path).toBe(path);
  expect(readFileSync(file, "utf8")).toBe(original);
});

async function rejects(dir: string, file: string, module = name) {
  const before = readFileSync(file);
  await expect(createPatch(dir, module, proposal)).rejects.toThrow(
    /^Patch rejected$/,
  );
  expect(readFileSync(file).equals(before)).toBe(true);
}

test.each([
  "dirty",
  "staged",
  "untracked",
  "mode",
  "traversal",
  "hardlink",
  "file link",
  "directory link",
  "untracked test",
])("rejects %s before writing", async (kind) => {
  const { dir, file, git } = fixture();
  if (kind === "dirty" || kind === "staged")
    writeFileSync(join(dir, "other"), "changed");
  if (kind === "staged") git("add", "other");
  if (kind === "untracked") writeFileSync(join(dir, "extra"), "");
  if (kind === "mode") chmodSync(file, 0o755);
  if (kind === "hardlink") linkSync(file, join(dir, ".git", "linked"));
  if (kind.endsWith(" link")) {
    const target = kind === "file link" ? file : dirname(file);
    const moved = join(dir, ".git", "moved");
    renameSync(target, moved);
    symlinkSync(moved, target);
  }
  if (kind === "untracked test") git("rm", "--cached", path);
  await rejects(dir, file, kind === "traversal" ? `../src/${name}` : name);
});

test.each([
  original.trimEnd(),
  original + "//\0\n",
  Buffer.concat([Buffer.from(original + "//"), Buffer.from([255, 10])]),
])("rejects malformed tracked source %#", async (bytes) => {
  const { dir, file } = fixture(bytes);
  await rejects(dir, file);
});

test("rejects hidden edits even when Git reports a clean tree", async () => {
  const { dir, file, git } = fixture();
  git("update-index", "--assume-unchanged", path);
  writeFileSync(
    file,
    original.replace('describe("isWithinInterval"', 'describe("changed"'),
  );
  await rejects(dir, file);
});

test("rejects a binary diff even for valid UTF-8", async () => {
  const { dir, git } = fixture();
  mkdirSync(join(dir, ".git/info"), { recursive: true });
  writeFileSync(join(dir, ".git/info/attributes"), "*.ts -diff\n");
  expect(git("status", "--porcelain")).toBe("");
  await expect(createPatch(dir, name, proposal)).rejects.toThrow(
    /^Patch rejected$/,
  );
});

test("bounds the actual diff including context", async () => {
  const { dir } = fixture(original + "//" + "x".repeat(32768) + "\n");
  await expect(createPatch(dir, name, proposal)).rejects.toThrow(
    /^Patch rejected$/,
  );
});

test.each([
  "filter.unsafe.clean",
  "diff.external",
  "core.fsmonitor",
  "include.path",
])("rejects unsafe config %s", async (key) => {
  const { dir, file, git } = fixture();
  git("config", "--local", key, join(dir, "never-run"));
  await rejects(dir, file);
});
