import type { Database } from "bun:sqlite";
import { join } from "node:path";
import { databaseName } from "../../../packages/storage/src/database";
import {
  location,
  privateDirectory,
  privateFile,
} from "../../../packages/storage/src/owner";
import { activeFilter } from "../../../packages/storage/src/shifts/schema";
import { openVault } from "../../../packages/storage/src/vault";
import { migrations } from "../../runner/src/scope";

type Io = {
  dataRoot: string;
  out: (line: string) => void;
  progress: (line: string) => void;
};
export const snapshotHelp = ["  backup [--json]   (stop the runner first)"];

class SnapshotError extends Error {}

function absolute(path: string) {
  if (!path.isWellFormed() || /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(path))
    throw Error();
  return location(path);
}

function restorable(db: Database) {
  return (
    !db.query(`SELECT 1 FROM shifts WHERE ${activeFilter} LIMIT 1`).get() &&
    !db
      .query(
        "SELECT 1 FROM ledger_attempts WHERE state IN ('active','held') LIMIT 1",
      )
      .get()
  );
}

function backup(path: string) {
  const home = absolute(path);
  privateDirectory(home);
  const state = join(home, "state");
  privateDirectory(state);
  if (!privateFile(join(state, databaseName)).size) throw Error();
  const vault = openVault(state, migrations);
  try {
    return { snapshot: vault.backup(), restorable: restorable(vault.db) };
  } finally {
    vault.close();
  }
}

function diagnostic(error: unknown) {
  if (error instanceof SnapshotError) return error.message;
  if (error instanceof Error && error.message === "Vault already in use")
    return "Stop the runner before creating a manual backup.";
  return "Backup failed. Check that NIBBLES_HOME contains a private, valid vault.";
}

export async function snapshots(args: string[], io: Io): Promise<number> {
  const argv = args.filter((a) => a !== "--json");
  const json = argv.length !== args.length;
  try {
    if (
      args.length - argv.length > 1 ||
      argv[0] !== "backup" ||
      argv.length !== 1
    )
      throw new SnapshotError("Invalid snapshot arguments. See --help.");
    const result = backup(io.dataRoot);
    if (json) io.out(JSON.stringify(result));
    else {
      io.out(result.snapshot);
      if (!result.restorable)
        io.progress(
          "Archive only. Resolve unfinished work before restoring a backup.",
        );
    }
    return 0;
  } catch (error) {
    const message = diagnostic(error);
    if (json) io.out(JSON.stringify({ error: message }));
    else io.progress("Nibbles · " + message);
    return 1;
  }
}
