import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { copySources, verifySources, type SourcePins } from "./sources";

const expected: SourcePins = {
  tree: "7f770593af5671af3f4ae58fdefb850488cfa45b059703dd59ae95ee84c8a93e",
  targetLock:
    "8c0be0b3db56988562f2a294dc38b2860d5b0105065da1bbd8181f49ab7ff50d",
  toolsLock: "4f24ba5fabf9142b477100c6f4a7653d8e21624a01f6b1ec717512394ac3e96b",
  toolsManifest:
    "a30ff31a1ee64535e138117cd3f271849c0652a46d0cf9e5c6e6dc88c13ea4f5",
};
const files = [
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "pkgs/core/package.json",
  "pkgs/tz/package.json",
  "pkgs/utc/package.json",
  "pkgs/docs/package.json",
  "pkgs/dev/package.json",
  "pkgs/tz/test/engines/package.json",
  "pkgs/core/src/sub/z",
  "pkgs/core/src/Z",
  "pkgs/tz/src/.hidden",
  "pkgs/utc/src/file",
];
const manifests = ["package.json", "package-lock.json"];
const ignored = [
  ".git/config",
  ".mcp.json",
  "pkgs/core/test/other",
  "pkgs/docs/src/file",
];
let base: string, work: string, chain: string, target: string, tools: string;
const copy = (pins = expected) => copySources(work, chain, target, tools, pins);
const verify = (pins = expected) => verifySources(target, tools, pins);
function bytes(path: string) {
  return Buffer.concat([Buffer.from(path), Buffer.from([0, 255])]);
}
function put(root: string, path: string) {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, bytes(path));
}
beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "sources-")));
  work = join(base, "work");
  chain = join(base, "chain");
  target = join(base, "target");
  tools = join(base, "tools");
  for (const path of [...files, ...ignored]) put(work, path);
  for (const path of [...manifests, ...ignored]) put(chain, path);
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

test("copies only pinned bytes into private roots and verifies after installation", async () => {
  await copy();
  for (const [root, paths] of [
    [target, files],
    [tools, manifests],
  ] as const) {
    expect(statSync(root).mode & 0o777).toBe(0o700);
    for (const path of paths)
      expect(readFileSync(join(root, path))).toEqual(bytes(path));
    for (const path of ignored)
      expect(existsSync(join(root, path))).toBe(false);
    put(root, "node_modules/pkg/index.js");
  }
  put(target, "pkgs/core/node_modules/pkg/file");
  await verify();
});

for (const key of Object.keys(expected) as (keyof SourcePins)[]) {
  test(`checks ${key} independently on copy and reuse`, async () => {
    const stale = { ...expected, [key]: "0".repeat(64) };
    await expect(copy(stale)).rejects.toThrow();
    await expect(verifySources(work, chain, stale)).rejects.toThrow();
  });
}

for (const [action, path] of [
  ["change", "pkgs/utc/src/file"],
  ["remove", "pkgs/tz/src/.hidden"],
  ["add", "pkgs/core/src/node_modules/extra"],
  ["change", "pkgs/dev/package.json"],
  ["change", "pnpm-lock.yaml"],
  ["change", "package-lock.json"],
]) {
  test(`rejects ${action} ${path}`, async () => {
    const root = path === "package-lock.json" ? chain : work;
    if (action === "remove") rmSync(join(root, path));
    else if (action === "add") put(root, path);
    else writeFileSync(join(root, path), "changed");
    await expect(verifySources(work, chain, expected)).rejects.toThrow();
    await expect(copy()).rejects.toThrow();
  });
}

for (const path of [
  "work",
  "chain",
  "work/pkgs",
  "work/pkgs/tz/test",
  "work/pkgs/core/src",
  "work/pkgs/core/src/sub",
  "work/pkgs/core/src/sub/z",
  "work/package.json",
  "chain/package-lock.json",
]) {
  test(`rejects byte-identical symlink at ${path}`, async () => {
    const file = join(base, path),
      moved = join(base, "moved");
    renameSync(file, moved);
    symlinkSync(moved, file);
    await expect(verifySources(work, chain, expected)).rejects.toThrow();
    await expect(copy()).rejects.toThrow();
  });
}
for (const path of ["target", "tools"]) {
  test(`never overwrites existing ${path}`, async () => {
    const root = join(base, path);
    put(root, "package.json");
    writeFileSync(join(root, "package.json"), "keep");
    await expect(copy()).rejects.toThrow();
    expect(readFileSync(join(root, "package.json"), "utf8")).toBe("keep");
  });
  test(`rejects linked ${path} destination`, async () => {
    symlinkSync(base, join(base, path));
    await expect(copy()).rejects.toThrow();
    expect(existsSync(join(base, "package.json"))).toBe(false);
  });
}
test("rejects root traversal rather than checking a normalized path and writing elsewhere", async () => {
  mkdirSync(join(base, "nested/dir"), { recursive: true });
  symlinkSync(join(base, "nested/dir"), join(base, "link"));
  await expect(
    copySources(work, chain, `${base}/link/../target`, tools, expected),
  ).rejects.toThrow();
  expect(existsSync(join(base, "nested/target"))).toBe(false);
  await expect(
    verifySources(`${base}/link/../work`, chain, expected),
  ).rejects.toThrow();
});

test("bounds file sizes before reading", async () => {
  truncateSync(join(work, "pkgs/utc/src/file"), 128 * 1024 * 1024);
  await expect(copy()).rejects.toThrow(/limit/);
});
