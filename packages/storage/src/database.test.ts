import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import {
  chmodSync,
  linkSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { openDatabase } from "./database";

const create = "CREATE TABLE jobs (id INTEGER PRIMARY KEY, label TEXT);";
const extend = "ALTER TABLE jobs ADD COLUMN done INTEGER DEFAULT 0;";
let root: string, file: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(import.meta.dir, ".database-")));
  file = join(root, "vault.sqlite");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
const open = (migrations: string[] = [create]) =>
  openDatabase(root, migrations, () => {
    throw Error("unexpected change");
  });
const value = (db: Database, pragma: string) =>
  db.query("PRAGMA " + pragma).values()[0][0];

test("provisions a private versioned WAL database with durable constraints", () => {
  const db = open();
  try {
    expect(value(db, "application_id")).not.toBe(0);
    expect(value(db, "user_version")).toBe(1);
    expect(value(db, "journal_mode")).toBe("wal");
    expect(value(db, "synchronous")).toBe(2);
    expect(value(db, "foreign_keys")).toBe(1);
    expect(value(db, "busy_timeout")).toBeGreaterThan(0);
    db.run("INSERT INTO jobs(label) VALUES(?)", ["work"]);
    for (const entry of readdirSync(root))
      expect(statSync(join(root, entry)).mode & 0o7777).toBe(0o600);
  } finally {
    db.close();
  }
  const again = open();
  try {
    expect(again.query("SELECT label FROM jobs").values()).toEqual([["work"]]);
  } finally {
    again.close();
  }
});

test("checks the complete migration prefix before updating and keeps the old schema on error", () => {
  open().close();
  for (const migrations of [[], [create + " "], [extend, create]])
    expect(() => open(migrations)).toThrow(/^Incompatible vault schema$/);
  let backups = 0;
  const snapshot = (db: Database) => {
    expect(db.inTransaction).toBe(false);
    expect(value(db, "user_version")).toBe(1);
    backups++;
  };
  expect(() =>
    openDatabase(root, [create, extend, "invalid private SQL"], snapshot),
  ).toThrow(/^Vault migration failed$/);
  open().close();
  const next = openDatabase(root, [create, extend], snapshot);
  try {
    expect(value(next, "user_version")).toBe(2);
    expect(next.query("SELECT done FROM jobs").all()).toEqual([]);
  } finally {
    next.close();
  }
  expect(backups).toBe(2);
  open([create, extend]).close();
});

test("refuses a failed snapshot before migration changes", () => {
  open().close();
  expect(() => open([create, extend])).toThrow(/^Invalid vault database$/);
  open().close();
});

test("rejects invalid initial SQL without publishing a broken database", () => {
  expect(() => open(["invalid SQL"])).toThrow(/^Vault migration failed$/);
  expect(readdirSync(root)).toEqual([]);
  open().close();
});

test.each([
  "drop table jobs",
  "PRAGMA user_version = 8",
  "PRAGMA application_id = 0",
  "DELETE FROM vault_migrations",
])("preserves a damaged database after %s", (tamper) => {
  const db = open();
  db.run(tamper);
  db.close();
  const prior = readFileSync(file);
  expect(() => open()).toThrow();
  expect(readFileSync(file)).toEqual(prior);
});

test.each([
  "empty",
  "corrupt",
  "unknown",
  "hardlink",
  "symlink",
  "wal link",
  "unsafe permissions",
])("refuses %s without overwriting files", (issue) => {
  const other = join(root, "other");
  if (issue === "unknown") writeFileSync(other, "private");
  if (issue === "empty" || issue === "corrupt")
    writeFileSync(file, issue === "empty" ? "" : "private", { mode: 0o600 });
  if (issue === "symlink") symlinkSync("missing", file);
  if (issue === "hardlink") {
    open().close();
    linkSync(file, join(root, "vault.sqlite-wal"));
  }
  if (issue === "wal link") {
    open().close();
    symlinkSync("missing", join(root, "vault.sqlite-wal"));
  }
  if (issue === "unsafe permissions") {
    open().close();
    chmodSync(file, 0o644);
  }
  const entries = readdirSync(root);
  expect(() => open()).toThrow(/^Invalid vault database$/);
  expect(readdirSync(root)).toEqual(entries);
});
