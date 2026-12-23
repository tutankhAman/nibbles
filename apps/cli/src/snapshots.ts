import { Database } from "bun:sqlite";
import { lstatSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  databaseName,
  inspectDatabase,
} from "../../../packages/storage/src/database";
import {
  location,
  privateDirectory,
  privateFile,
  publish,
} from "../../../packages/storage/src/owner";
import { activeFilter } from "../../../packages/storage/src/shifts/schema";
import { openVault, restoreBackup } from "../../../packages/storage/src/vault";
import { migrations } from "../../runner/src/scope";
import { openRunnerVault, vaultDiagnostic } from "../../runner/src/vault";

type Io = {
  dataRoot: string;
  out: (line: string) => void;
  progress: (line: string) => void;
};
export const snapshotHelp = [
  "  reconcile <id> [--json]   (stop the runner first)",
  "  backup [--json]   (vault only, excludes project directories, stop the runner first)",
  "  restore <absolute-snapshot> <absolute-new-home> [--json]",
];

class SnapshotError extends Error {}

function absolute(path: string) {
  if (!path.isWellFormed() || /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(path))
    throw Error();
  return location(path);
}

function safety(db: Database) {
  const { unsettled, held } = db
    .query<{ unsettled: number; held: number }, []>(
      `SELECT COUNT(*) AS unsettled,
      COUNT(*) FILTER (WHERE a.state='held' AND a.charge IN ('meta','tirion') AND s.ended IS NOT NULL) AS held
    FROM ledger_attempts a LEFT JOIN shifts s ON s.shiftId=a.shift_id
    WHERE a.state IN ('active','held')`,
    )
    .get()!;
  const restorable =
    unsettled === held &&
    !db.query("SELECT 1 FROM shift_cleanup LIMIT 1").get() &&
    !db.query(`SELECT 1 FROM shifts WHERE ${activeFilter} LIMIT 1`).get();
  return { restorable, heldModelRequests: held };
}

export function openExisting(path: string) {
  const home = absolute(path);
  privateDirectory(home);
  const state = join(home, "state");
  privateDirectory(state);
  if (!privateFile(join(state, databaseName)).size) throw Error();
  return openRunnerVault(state);
}

function backup(path: string) {
  const vault = openExisting(path);
  try {
    return {
      repositoryRunsIncluded: false,
      snapshot: vault.backup(),
      ...safety(vault.db),
    };
  } finally {
    vault.close();
  }
}

function compatibleVersion(state: string) {
  using db = new Database(join(state, databaseName), {
    readonly: true,
    strict: true,
  });
  db.exec("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON");
  return inspectDatabase(db, migrations);
}
function verifyCopy(state: string) {
  // Version 4 first included all shift, ledger and workflow tables.
  if (compatibleVersion(state) < 4) throw Error();
  const copy = openVault(state, migrations);
  try {
    const { restorable, heldModelRequests } = safety(copy.db);
    if (!restorable)
      throw new SnapshotError(
        "Restore blocked by unfinished work. Reconcile it in the original vault and create a fresh snapshot.",
      );
    return heldModelRequests;
  } finally {
    copy.close();
  }
}

function destination(source: string, input: string, current: string) {
  const dest = absolute(input);
  const base = dirname(source);
  const archivedHome =
    basename(base) === "backups" && basename(dirname(base)) === "state"
      ? dirname(dirname(base))
      : source;
  if (
    lstatSync(dest, { throwIfNoEntry: false }) ||
    realpathSync(dirname(dest)) !== dirname(dest) ||
    dest.startsWith(archivedHome + "/") ||
    dest.startsWith(absolute(current) + "/")
  )
    throw new SnapshotError(
      "Restore requires a new home outside the existing vault.",
    );
  return dest;
}

function restore(input: string, target: string, current: string) {
  const source = absolute(input);
  const dest = destination(source, target, current);
  const stage = mkdtempSync(join(dirname(dest), ".nibbles-restore-"));
  const original = privateDirectory(stage);
  function owned() {
    const dir = lstatSync(stage, { throwIfNoEntry: false });
    return (
      dir?.isDirectory() && dir.dev === original.dev && dir.ino === original.ino
    );
  }
  try {
    const state = join(stage, "state");
    restoreBackup(source, state);
    const heldModelRequests = verifyCopy(state);
    if (!owned()) throw Error();
    publish(stage, dest);
    return {
      restored: dest,
      runnerStarted: false,
      ...(heldModelRequests ? { heldModelRequests } : {}),
    };
  } catch (error) {
    if (owned()) rmSync(stage, { recursive: true });
    throw error;
  }
}

function diagnostic(error: unknown, restoring: boolean) {
  if (error instanceof SnapshotError) return error.message;
  if (restoring)
    return "Restore failed. Verify the snapshot, current schema and destination parent.";
  return vaultDiagnostic(
    error,
    "Stop the runner before creating a manual backup.",
    "Backup failed. Check that NIBBLES_HOME contains a private, valid vault.",
  );
}

function run(args: string[], home: string) {
  const [command, source, target] = args;
  if (command === "backup" && args.length === 1) return backup(home);
  if (command === "restore" && args.length === 3)
    return restore(source, target, home);
  throw new SnapshotError("Invalid snapshot arguments. See --help.");
}

export async function snapshots(args: string[], io: Io): Promise<number> {
  const argv = args.filter((a) => a !== "--json");
  const json = argv.length !== args.length;
  try {
    if (args.length - argv.length > 1)
      throw new SnapshotError("Use --json only once.");
    const result = run(argv, io.dataRoot);
    if (json) io.out(JSON.stringify(result));
    else if ("restored" in result) {
      io.out(result.restored);
      io.progress(
        "Runner remains stopped. Check newer shifts and remote changes before starting again.",
      );
    } else {
      io.out(result.snapshot);
      io.progress(
        "Vault only. Back up project-* directories separately to retain repository reports, usage and checkpoints.",
      );
      if (!result.restorable)
        io.progress(
          "Archive only. Reconcile unfinished work and create a fresh snapshot before restoring.",
        );
    }
    if (!json && result.heldModelRequests)
      io.progress(
        "Unknown model charges remain reserved on closed shifts. Those requests cannot be retried.",
      );
    return 0;
  } catch (error) {
    const message = diagnostic(error, argv[0] === "restore");
    if (json) io.out(JSON.stringify({ error: message }));
    else io.progress("Nibbles · " + message);
    return 1;
  }
}
