import { dlopen } from "bun:ffi";
import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

export class CacheLockError extends Error {
  constructor(
    message:
      | "Invalid cache"
      | "Offline cache unavailable"
      | "Cache preparation already running" = "Invalid cache",
  ) {
    super(
      message === "Offline cache unavailable" ||
        message === "Cache preparation already running"
        ? message
        : "Invalid cache",
    );
  }
}

function check(ok: unknown): asserts ok {
  if (!ok) throw new CacheLockError();
}

function privateEntry(path: string, size?: number) {
  const s = lstatSync(path);
  check(
    s.uid === process.getuid?.() &&
      (s.mode & 0o7777) === (size === undefined ? 0o700 : 0o600),
  );
  check(
    size === undefined
      ? s.isDirectory()
      : s.isFile() && s.nlink === 1 && s.size === size,
  );
  return s.ino;
}

const wrapper =
  /^\.(staging|quarantine)-([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/;
const marker = (id: string) => `nibbles-v1:${id}`;
const create = { flag: "wx", mode: 0o600 };

// fs.rename can replace an empty directory even after an absence check.
function move(from: string, to: string) {
  const mac = process.platform === "darwin";
  const fn = mac ? "renameatx_np" : "renameat2";
  const libc = dlopen(mac ? "/usr/lib/libSystem.B.dylib" : "libc.so.6", {
    [fn]: { args: ["i32", "ptr", "i32", "ptr", "u32"], returns: "i32" },
  });
  try {
    const cwd = mac ? -2 : -100; // AT_FDCWD
    const exclusive = mac ? 4 : 1; // RENAME_EXCL / RENAME_NOREPLACE
    check(
      libc.symbols[fn](
        cwd,
        Buffer.from(from + "\0"),
        cwd,
        Buffer.from(to + "\0"),
        exclusive,
      ) === 0,
    );
  } finally {
    libc.close();
  }
}

function inspect(root: string) {
  const names = readdirSync(root);
  const stale: string[] = [];
  for (const name of names) {
    const path = join(root, name);
    if (name === "installed") privateEntry(path);
    else if (name === ".lock") privateEntry(path, 0);
    else {
      const match = wrapper.exec(name);
      check(match);
      privateEntry(path);
      const owner = join(path, "owner"),
        expected = marker(match[2]);
      privateEntry(owner, expected.length);
      check(readFileSync(owner, "utf8") === expected);
      for (const file of readdirSync(path)) {
        if (file === "owner") continue;
        check(file === "stage");
        privateEntry(join(path, file));
      }
      if (match[1] === "staging") stale.push(match[2]);
    }
  }
  return { installed: names.includes("installed"), stale };
}

function openLock(root: string) {
  const path = join(root, ".lock");
  const entries = readdirSync(root);
  check(
    entries.every(
      (name) => name === "installed" || name === ".lock" || wrapper.test(name),
    ),
  );
  if (!entries.includes(".lock")) {
    if (inspect(root).installed) return;
    try {
      writeFileSync(path, "", create);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  const inode = privateEntry(path, 0);
  return { db: new Database(path, { readwrite: true }), inode };
}

function createStage(root: string) {
  const id = randomUUID();
  const dir = join(root, `.staging-${id}`);
  const owner = join(dir, "owner");
  const stage = join(dir, "stage");
  mkdirSync(dir, { mode: 0o700 });
  writeFileSync(owner, marker(id), create);
  mkdirSync(stage, { mode: 0o700 });
  const wrapperInode = privateEntry(dir);
  const ownerInode = privateEntry(owner, marker(id).length);
  const stageInode = privateEntry(stage);
  return {
    stage,
    publish() {
      const { stale } = inspect(root);
      check(stale.length === 1 && stale[0] === id);
      check(
        privateEntry(dir) === wrapperInode &&
          privateEntry(owner, marker(id).length) === ownerInode &&
          privateEntry(stage) === stageInode,
      );
      move(stage, join(root, "installed"));
      unlinkSync(owner);
      rmdirSync(dir);
    },
  };
}

export async function ensureInstalled(
  root: string,
  offline: boolean,
  build: (stage: string) => Promise<void>,
): Promise<boolean> {
  let db: Database | undefined;
  let building = false;
  try {
    if (offline) {
      if (inspect(root).installed) return false;
      throw new CacheLockError("Offline cache unavailable");
    }
    const lock = openLock(root);
    if (!lock) return false;
    db = lock.db;
    db.exec(
      "PRAGMA busy_timeout=0; PRAGMA journal_mode=MEMORY; BEGIN EXCLUSIVE",
    );
    check(privateEntry(join(root, ".lock"), 0) === lock.inode);
    const { installed, stale } = inspect(root);
    if (installed) return false;
    for (const id of stale)
      move(join(root, `.staging-${id}`), join(root, `.quarantine-${id}`));

    const { stage, publish } = createStage(root);
    building = true;
    await build(stage);
    building = false;
    check(privateEntry(join(root, ".lock"), 0) === lock.inode);
    publish();
    return true;
  } catch (error) {
    if (building || error instanceof CacheLockError) throw error;
    if ((error as NodeJS.ErrnoException).code === "SQLITE_BUSY")
      throw new CacheLockError("Cache preparation already running");
    throw new CacheLockError();
  } finally {
    db?.close();
  }
}
