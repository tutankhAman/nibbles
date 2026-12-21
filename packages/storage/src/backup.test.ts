import { afterEach, beforeEach, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import {
  chmodSync,
  existsSync,
  mkdirSync,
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
import { join, isAbsolute } from "node:path";
import { artifacts } from "./artifacts";
import { openDatabase } from "./database";
import { snapshot, restoreBackup } from "./backup";

let home: string, state: string, dest: string, ref: string, db: Database;
const sql =
  "CREATE TABLE jobs (id INTEGER PRIMARY KEY, ref TEXT REFERENCES artifacts(digest));";
const open = (path: string) =>
  openDatabase(path, [sql], () => {
    throw Error();
  });
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(import.meta.dir, ".backup-")));
  state = join(home, "state");
  dest = join(home, "restore");
  mkdirSync(state, { mode: 0o700 });
  db = open(state);
  ref = artifacts(state, db).write({ event: "saved" });
  db.run("INSERT INTO jobs VALUES(42,?)", [ref]);
});
afterEach(() => {
  db.close();
  rmSync(home, { recursive: true, force: true });
});

test("backs up committed WAL data and only referenced artifacts into a private snapshot", () => {
  const store = artifacts(state, db);
  db.exec("BEGIN");
  store.write({ extra: "rollback" });
  expect(() => snapshot(state, db)).toThrow(/^Vault backup failed$/);
  db.exec("ROLLBACK");
  const events: string[] = [];
  const dir = snapshot(state, db, (at) => events.push(at));
  expect(events).toEqual(["before-backup", "after-backup"]);
  expect(isAbsolute(dir)).toBe(true);
  expect(readdirSync(dir).sort()).toEqual([
    "artifacts",
    "manifest.json",
    "vault.sqlite",
  ]);
  expect(readdirSync(join(dir, "artifacts"))).toEqual([ref + ".json"]);
  for (const path of [dir, join(dir, "artifacts")])
    expect(statSync(path).mode & 0o7777).toBe(0o700);
  for (const path of [
    "manifest.json",
    "vault.sqlite",
    "artifacts/" + ref + ".json",
  ])
    expect(statSync(join(dir, path)).mode & 0o7777).toBe(0o600);
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  expect(manifest).toMatchObject({
    version: 1,
    workflow: 1,
    schemaVersion: 1,
    artifacts: [{ digest: ref }],
  });
  db.run("DELETE FROM jobs");
  restoreBackup(dir, dest);
  const restored = open(dest);
  try {
    expect(restored.query("SELECT * FROM jobs").values()).toEqual([[42, ref]]);
    expect(artifacts(dest, restored).read(ref)).toEqual({ event: "saved" });
  } finally {
    restored.close();
  }
  expect(db.query("SELECT * FROM jobs").all()).toEqual([]);
  expect(snapshot(state, db)).not.toBe(dir);
});

test.each([
  "manifest",
  "database",
  "artifact",
  "extra",
  "case",
  "link",
  "permissions",
  "missing",
  "unreferenced",
])("checks %s before creating a restore destination", (issue) => {
  const dir = snapshot(state, db);
  const file = join(dir, "artifacts", ref + ".json");
  if (issue === "manifest") writeFileSync(join(dir, "manifest.json"), "{}");
  if (issue === "database") writeFileSync(join(dir, "vault.sqlite"), "private");
  if (issue === "artifact") writeFileSync(file, '{"event":"wrong"}');
  if (issue === "extra") writeFileSync(join(dir, "other"), "unknown");
  if (issue === "case") {
    // A case-only rename can succeed as a no-op across a macOS Docker bind mount.
    const folder = join(dir, "artifacts");
    const upper = ref.toUpperCase() + ".json";
    const temporary = join(folder, "staging");
    renameSync(file, temporary);
    renameSync(temporary, join(folder, upper));
    expect(readdirSync(folder)).toEqual([upper]);
  }
  if (issue === "link") {
    rmSync(file);
    symlinkSync(join(state, "artifacts", ref + ".json"), file);
  }
  if (issue === "permissions") chmodSync(file, 0o644);
  if (issue === "missing") rmSync(file);
  if (issue === "unreferenced") {
    const extra = artifacts(state, db).write("extra");
    writeFileSync(join(dir, "artifacts", extra + ".json"), '"extra"', {
      mode: 0o600,
    });
  }
  expect(() => restoreBackup(dir, dest)).toThrow(/^Invalid vault backup$/);
  expect(existsSync(dest)).toBe(false);
  expect(readdirSync(home)).toEqual(["state"]);
});

test("the original, unrelated directories and linked paths cannot be restore targets", () => {
  const dir = snapshot(state, db);
  mkdirSync(dest);
  const link = join(home, "linked");
  symlinkSync(dest, link);
  for (const path of [
    state,
    dest,
    link,
    join(link, "fresh"),
    join(dir, "nested"),
    join(state, "nested"),
  ])
    expect(() => restoreBackup(dir, path)).toThrow(
      /^Restore destination unavailable$/,
    );
  expect(readdirSync(dest)).toEqual([]);
});

test("no snapshot is published with corrupted evidence", () => {
  writeFileSync(join(state, "artifacts", ref + ".json"), "invalid");
  expect(() => snapshot(state, db)).toThrow(/^Vault backup failed$/);
  const dir = join(state, "backups");
  if (existsSync(dir))
    expect(readdirSync(dir).filter((entry) => !entry.startsWith("."))).toEqual(
      [],
    );
});
