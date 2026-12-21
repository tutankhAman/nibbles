import { dlopen } from "bun:ffi";
import { randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  realpathSync,
  readSync,
  writeFileSync,
} from "node:fs";
import { join, dirname, isAbsolute, resolve } from "node:path";

const mac = process.platform === "darwin";
const rename = mac ? "renameatx_np" : "renameat2";
const libc = dlopen(mac ? "/usr/lib/libSystem.B.dylib" : "libc.so.6", {
  flock: { args: ["i32", "i32"], returns: "i32" },
  [rename]: { args: ["i32", "ptr", "i32", "ptr", "u32"], returns: "i32" },
}).symbols;
const directoryFlags =
  constants.O_DIRECTORY | constants.O_NOFOLLOW | constants.O_RDONLY;

class VaultError extends Error {}
export function guard<T>(message: string, run: () => T): T {
  try {
    return run();
  } catch (error) {
    if (error instanceof VaultError) throw error;
    throw new VaultError(message);
  }
}

export function check(valid: unknown, reason?: string): asserts valid {
  if (valid) return;
  if (reason) throw new VaultError(reason);
  throw Error("Invalid vault storage");
}

export function syncDirectory(path: string) {
  const fd = openSync(path, directoryFlags);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

// fs.rename can replace existing files and even empty directories.
export function publish(stage: string, destination: string) {
  const cwd = mac ? -2 : -100; // AT_FDCWD
  const exclusive = mac ? 4 : 1; // RENAME_EXCL / RENAME_NOREPLACE
  check(
    libc[rename](
      cwd,
      Buffer.from(stage + "\0"),
      cwd,
      Buffer.from(destination + "\0"),
      exclusive,
    ) === 0,
  );
  syncDirectory(dirname(destination));
}

export function location(path: string) {
  check(
    isAbsolute(path) && !path.split("/").includes("..") && !path.includes("\0"),
  );
  const root = resolve(path);
  check(root !== "/");
  return mac ? root.replace(/^\/(var|tmp)(?=\/|$)/, "/private/$1") : root;
}

export function privateDirectory(path: string) {
  const stat = lstatSync(path);
  check(stat.isDirectory() && stat.uid === process.getuid?.());
  check((stat.mode & 0o7777) === 0o700 && realpathSync(path) === path);
  return stat;
}

export function ensureDirectory(path: string) {
  if (!lstatSync(path, { throwIfNoEntry: false })) {
    const parent = dirname(path);
    if (!lstatSync(parent, { throwIfNoEntry: false })) ensureDirectory(parent);
    check(realpathSync(parent) === parent);
    mkdirSync(path, { recursive: true, mode: 0o700 });
    syncDirectory(parent);
  }
  return privateDirectory(path);
}

export function acquireOwner(path: string) {
  return guard("Invalid vault path", () => {
    const root = location(path);
    const stat = ensureDirectory(root);
    const fd = openSync(root, directoryFlags);
    let owned = true;
    function close() {
      if (owned) closeSync(fd);
      owned = false;
    }
    try {
      check(libc.flock(fd, 2 | 4) === 0, "Vault already in use"); // LOCK_EX | LOCK_NB
      const held = fstatSync(fd);
      check(stat.dev === held.dev && stat.ino === held.ino);
      return { root, close };
    } catch (error) {
      close();
      throw error;
    }
  });
}

export function privateFile(path: string) {
  const stat = lstatSync(path);
  check(stat.isFile() && stat.nlink === 1 && stat.uid === process.getuid?.());
  check((stat.mode & 0o7777) === 0o600);
  return stat;
}

export const partial = /^\.part-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export function persist(
  path: string,
  bytes: string | Uint8Array,
  beforeFlush?: () => void,
) {
  const stage = join(dirname(path), ".part-" + randomUUID());
  const fd = openSync(stage, "wx", 0o600);
  try {
    writeFileSync(fd, bytes);
    beforeFlush?.();
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  publish(stage, path);
}

export function readPrivate(path: string, maximum: number) {
  const { size, ino, dev } = privateFile(path);
  check(size > 0 && size <= maximum);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    check(stat.ino === ino && stat.dev === dev && stat.size === size);
    const bytes = Buffer.alloc(size);
    let offset = 0;
    while (offset < size) {
      const count = readSync(fd, bytes, offset, size - offset, offset);
      check(count > 0);
      offset += count;
    }
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      bytes,
    );
  } finally {
    closeSync(fd);
  }
}
