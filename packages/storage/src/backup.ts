import { Database } from "bun:sqlite";
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  copyFileSync,
  fchmodSync,
  fsyncSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readSync,
  readdirSync,
  realpathSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { canonicalJson } from "../../contracts/src";
import { inspectArtifacts } from "./artifacts";
import { databaseName, inspectDatabase } from "./database";
import {
  check,
  ensureDirectory,
  guard,
  location,
  persist,
  privateDirectory,
  privateFile,
  publish,
  readPrivate,
  syncDirectory,
} from "./owner";

const manifestName = "manifest.json";
const manifestLimit = 16 * 1024 * 1024;
type Boundary = (at: "before-backup" | "after-backup") => void;

function seal(file: string) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    fchmodSync(fd, 0o600);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function databaseIdentity(file: string) {
  const { size } = privateFile(file);
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const hash = createHash("sha256");
    const buf = Buffer.alloc(64 * 1024);
    let bytes = 0;
    while (bytes < size) {
      const count = readSync(
        fd,
        buf,
        0,
        Math.min(size - bytes, buf.length),
        bytes,
      );
      check(count > 0);
      hash.update(buf.subarray(0, count));
      bytes += count;
    }
    return { bytes, digest: hash.digest("hex") };
  } finally {
    closeSync(fd);
  }
}

function manifest(root: string) {
  const file = join(root, databaseName);
  const database = databaseIdentity(file);
  const db = new Database(file, { readonly: true, strict: true });
  try {
    db.exec("PRAGMA trusted_schema=OFF");
    const schemaVersion = inspectDatabase(db);
    const artifacts = inspectArtifacts(root, db, { exact: true });
    const text = canonicalJson({
      version: 1,
      workflow: 1,
      schemaVersion,
      database,
      artifacts,
    });
    check(Buffer.byteLength(text) <= manifestLimit);
    return text;
  } finally {
    db.close();
  }
}

function collect(root: string, stage: string, db: Database, exact: boolean) {
  const copyTo = join(stage, "artifacts");
  ensureDirectory(copyTo);
  inspectArtifacts(root, db, { copyTo, exact });
}

export function snapshot(root: string, db: Database, boundary?: Boundary) {
  return guard("Vault backup failed", () => {
    check(!db.inTransaction);
    privateDirectory(root);
    inspectDatabase(db);
    boundary?.("before-backup");
    const backups = join(root, "backups");
    ensureDirectory(backups);
    const stage = mkdtempSync(join(backups, ".stage-"));
    const file = join(stage, databaseName);
    db.run("VACUUM INTO ?", [file]);
    seal(file);
    collect(root, stage, db, false);
    persist(join(stage, manifestName), manifest(stage));
    const target = join(backups, randomUUID());
    publish(stage, target);
    boundary?.("after-backup");
    return target;
  });
}

function validate(path: string) {
  return guard("Invalid vault backup", () => {
    const root = location(path);
    privateDirectory(root);
    const names = readdirSync(root);
    check(
      names.length === 3 &&
        [databaseName, manifestName, "artifacts"].every((file) =>
          names.includes(file),
        ),
    );
    const text = readPrivate(join(root, manifestName), manifestLimit);
    check(text === manifest(root));
    return { root, text };
  });
}

function destination(root: string, path: string) {
  const target = location(path);
  const base = dirname(root);
  const source = basename(base) === "backups" ? dirname(base) : root;
  check(
    !target.startsWith(source + "/") &&
      !lstatSync(target, { throwIfNoEntry: false }),
  );
  const parent = dirname(target);
  if (!lstatSync(parent, { throwIfNoEntry: false })) ensureDirectory(parent);
  check(realpathSync(parent) === parent);
  return target;
}

export function restoreBackup(
  snapshotDir: string,
  destinationRoot: string,
): void {
  const { root, text } = validate(snapshotDir);
  guard("Restore destination unavailable", () => {
    const target = destination(root, destinationRoot);
    const stage = mkdtempSync(join(dirname(target), ".restore-"));
    const file = join(stage, databaseName);
    copyFileSync(join(root, databaseName), file, constants.COPYFILE_EXCL);
    seal(file);
    const db = new Database(file, { readonly: true, strict: true });
    try {
      collect(root, stage, db, true);
    } finally {
      db.close();
    }
    check(manifest(stage) === text);
    syncDirectory(stage);
    publish(stage, target);
  });
}
