import { Database } from "bun:sqlite";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { digest, fingerprint } from "../../contracts/src";
import {
  check,
  guard,
  partial,
  persist,
  privateDirectory,
  privateFile,
} from "./owner";

export const databaseName = "vault.sqlite";
const appId = 0x4e424c53; // NBLS
const schema = `
  CREATE TABLE vault_migrations(
    version INTEGER PRIMARY KEY,
    digest TEXT NOT NULL,
    layout TEXT NOT NULL
  ) STRICT;
  CREATE TABLE artifacts(
    digest TEXT PRIMARY KEY NOT NULL CHECK(length(digest) = 64),
    bytes INTEGER NOT NULL CHECK(bytes > 0)
  ) STRICT;
`;

function layout(db: Database) {
  return fingerprint(
    db
      .query(
        `
    SELECT type, name, tbl_name, sql FROM sqlite_schema
    WHERE name NOT GLOB 'sqlite_*' ORDER BY type, name
  `,
      )
      .values(),
  );
}

export function inspectDatabase(db: Database, migrations?: readonly string[]) {
  check(db.query("PRAGMA quick_check").values()[0][0] === "ok");
  check(!db.query("PRAGMA foreign_key_check").get());
  check(db.query("PRAGMA application_id").values()[0][0] === appId);
  const version = db.query("PRAGMA user_version").values()[0][0];
  check(
    typeof version === "number" &&
      Number.isSafeInteger(version) &&
      version >= 0,
  );
  const rows = db
    .query(
      "SELECT version, digest, layout FROM vault_migrations ORDER BY version",
    )
    .values();
  check(rows.length === version + 1 && rows[0][1] === digest(schema));
  for (const [index, row] of rows.entries()) {
    check(row[0] === index);
    if (migrations && index > 0) {
      check(
        index <= migrations.length && row[1] === digest(migrations[index - 1]),
        "Incompatible vault schema",
      );
    }
  }
  check(rows[version][2] === layout(db));
  return version;
}

function migrate(
  db: Database,
  migrations: readonly string[],
  previous: number,
) {
  guard("Vault migration failed", () => {
    db.transaction(() => {
      for (let index = previous + 1; index <= migrations.length; index++) {
        const sql = index === 0 ? schema : migrations[index - 1];
        check(sql.trim());
        db.exec(sql);
        check(db.inTransaction);
        db.run("INSERT INTO vault_migrations VALUES (?,?,?)", [
          index,
          digest(sql),
          layout(db),
        ]);
      }
      db.exec(`PRAGMA user_version=${migrations.length}`);
      inspectDatabase(db, migrations);
    }).immediate();
  });
}

function initialize(path: string, migrations: readonly string[]) {
  const db = new Database(":memory:", { strict: true });
  try {
    db.exec(
      `PRAGMA application_id=${appId}; PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF`,
    );
    migrate(db, migrations, -1);
    persist(path, db.serialize());
  } finally {
    db.close();
  }
}

function hasDatabase(root: string) {
  privateDirectory(root);
  const entries = readdirSync(root);
  const found = entries.includes(databaseName);
  for (const entry of entries) {
    const path = join(root, entry);
    if (partial.test(entry)) privateFile(path);
    else if (!found) throw Error("Missing database");
    else if (entry === "artifacts" || entry === "backups")
      privateDirectory(path);
    else {
      check(
        [databaseName, databaseName + "-wal", databaseName + "-shm"].includes(
          entry,
        ),
      );
      const stat = privateFile(path);
      if (entry === databaseName) check(stat.size > 0);
    }
  }
  return found;
}

export function openDatabase(
  root: string,
  migrations: readonly string[],
  backup: (db: Database, version: number) => void,
) {
  return guard("Invalid vault database", () => {
    const path = join(root, databaseName);
    if (!hasDatabase(root)) initialize(path, migrations);
    const db = new Database(path, { readwrite: true, strict: true });
    try {
      db.exec(
        "PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=2500",
      );
      const current = inspectDatabase(db, migrations);
      check(db.query("PRAGMA journal_mode=WAL").values()[0][0] === "wal");
      db.exec("PRAGMA synchronous=FULL");
      if (current < migrations.length) {
        backup(db, current);
        migrate(db, migrations, current);
      }
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  });
}
