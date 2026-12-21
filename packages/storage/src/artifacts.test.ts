import { afterEach, beforeEach, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import {
  chmodSync,
  linkSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fingerprint } from "../../contracts/src";
import { openDatabase } from "./database";
import { artifacts, inspectArtifacts } from "./artifacts";

const item = {
  z: [false, null, "é"],
  "2": 9,
  "10": 7,
  a: { y: "hi", x: true },
};
const ref = fingerprint(item);
let root: string, dir: string, file: string, db: Database;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(import.meta.dir, ".artifacts-")));
  dir = join(root, "artifacts");
  file = join(dir, ref + ".json");
  db = openDatabase(root, [], () => {
    throw Error();
  });
});
afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

test("refs are canonical, private, byte-sized and committed only after the directory flush", () => {
  const checkpoints: string[] = [];
  const store = artifacts(root, db, (name) => {
    checkpoints.push(name);
    expect(db.query("SELECT * FROM artifacts").all()).toEqual([]);
    expect(readdirSync(dir)).toEqual(
      name === "after-artifact-flush"
        ? [ref + ".json"]
        : [expect.stringMatching(/^\.part-/)],
    );
  });
  expect(store.write(item)).toBe(ref);
  const contents =
    '{"10":7,"2":9,"a":{"x":true,"y":"hi"},"z":[false,null,"é"]}';
  expect(readFileSync(file, "utf8")).toBe(contents);
  expect(statSync(dir).mode & 0o7777).toBe(0o700);
  expect(statSync(file).mode & 0o7777).toBe(0o600);
  expect(store.read<typeof item>(ref)).toEqual(item);
  const before = statSync(file).ino;
  expect(store.write({ ...item, a: { x: true, y: "hi" } })).toBe(ref);
  expect(statSync(file).ino).toBe(before);
  expect(checkpoints).toEqual([
    "before-artifact-flush",
    "after-artifact-flush",
  ]);
  expect(inspectArtifacts(root, db)).toEqual([
    { digest: ref, bytes: Buffer.byteLength(contents) },
  ]);
});

test.each(["before-artifact-flush", "after-artifact-flush"])(
  "uncommitted data at %s is invisible until a valid retry",
  (point) => {
    const store = artifacts(root, db, (at) => {
      if (at === point) throw Error("private");
    });
    expect(() => store.write(item)).toThrow(/^Artifact write failed$/);
    expect(() => store.read(ref)).toThrow(/^Invalid artifact$/);
    expect(inspectArtifacts(root, db)).toEqual([]);
    const retry = artifacts(root, db);
    expect(retry.write(item)).toBe(ref);
    expect(retry.read(ref)).toEqual(item);
  },
);

test("rejects invalid or oversized JSON without writing", () => {
  const store = artifacts(root, db);
  const cycle: unknown[] = [];
  cycle.push(cycle);
  for (const input of [
    undefined,
    NaN,
    cycle,
    new Date(),
    { secret: undefined },
    "x".repeat(16 * 1024 * 1024),
  ])
    expect(() => store.write(input)).toThrow(/^Artifact write failed$/);
  expect(readdirSync(dir)).toEqual([]);
  for (const key of ["bad", "../outside", ref, ref.toUpperCase()])
    expect(() => store.read(key)).toThrow(/^Invalid artifact$/);
});

test.each([
  "missing",
  "length",
  "data",
  "linked",
  "hardlink",
  "permissions",
  "wrong bytes",
  "directory link",
])("refuses %s without repairing or replacing evidence", (caseName) => {
  const store = artifacts(root, db);
  store.write(item);
  const moved = join(root, "moved");
  if (caseName === "missing") renameSync(file, moved);
  if (caseName === "length") writeFileSync(file, "");
  if (caseName === "data")
    writeFileSync(file, readFileSync(file, "utf8").replace("hi", "no"));
  if (caseName === "linked") {
    renameSync(file, moved);
    symlinkSync(moved, file);
  }
  if (caseName === "hardlink") linkSync(file, moved);
  if (caseName === "permissions") chmodSync(file, 0o644);
  if (caseName === "wrong bytes") db.run("UPDATE artifacts SET bytes=1");
  if (caseName === "directory link") {
    renameSync(dir, moved);
    symlinkSync(moved, dir);
  }
  expect(() => store.read(ref)).toThrow(/^Invalid artifact$/);
  expect(() => store.write(item)).toThrow(/^Artifact write failed$/);
  expect(() => artifacts(root, db)).toThrow(/^Invalid artifact store$/);
});

test("unknown and partial-looking files never become registered artifacts", () => {
  artifacts(root, db);
  writeFileSync(join(dir, ".part-private"), "private");
  expect(() => artifacts(root, db)).toThrow(/^Invalid artifact store$/);
});
