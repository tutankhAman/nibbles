import { constants, type Stats } from "node:fs";
import {
  access,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  rename,
  rm,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { image } from "../../../adapters/src/host";
import { pins } from "../../../adapters/src/host/sources";
import { fingerprint, shiftSchema, target } from "../../../contracts/src";
import { parseStudy, type Study } from "./study";

const profile = {
  target,
  pins: { ...pins },
  image,
  workflow: 1,
  bun: "1.5.0",
  node: "26.15.1",
  pnpm: "12.30.1",
  "@stryker-mutator/core": "10.2.0",
  "@stryker-mutator/vitest-runner": "10.2.0",
  vitest: "5.0.1",
  "fast-check": "5.0.0",
  seed: 1729,
  omega: "1.9.0",
  muse: "Muse Ember 1.1",
  model: "muse-ember-1.1",
  engineer: "gpt-6.3-astra",
  effort: "medium",
  workers: {
    stryker: "/tools/node_modules/@stryker-mutator/core/bin/stryker.js run",
    vitest:
      "/tools/node_modules/vitest/vitest.mjs run --reporter=json --outputFile=report.json",
    tsc: "/target/node_modules/typescript/bin/tsc -p tsconfig.json --pretty false",
    oxlint:
      "/target/node_modules/oxlint/bin/oxlint -c .oxlintrc.json --deny-warnings src/<module>/test.ts",
  },
} as const;

function bundle(value: unknown) {
  const body = { version: 1, profile, study: parseStudy(value) };
  return { ...body, fingerprint: fingerprint(body) };
}

const limit = 4 * 1024 * 1024;
type Files = Map<string, Buffer>;

function check(valid: boolean): asserts valid {
  if (!valid) throw new Error("Invalid study bundle");
}

function privateMode(info: Stats, mode: number) {
  check(info.uid === process.getuid?.() && (info.mode & 0o7777) === mode);
}

function absolute(path: string) {
  const full = resolve(path);
  // macOS exposes its system temporary directories through these two aliases.
  return process.platform === "darwin"
    ? full.replace(/^\/(var|tmp)(?=\/|$)/, "/private/$1")
    : full;
}

async function directory(path: string, create: boolean) {
  let info = await lstat(path, { throwIfNoEntry: false });
  if (!info && create) {
    await mkdir(path, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
    info = await lstat(path);
  }
  check(!!info?.isDirectory());
  return info;
}

async function directories(path: string, create: boolean) {
  let current = "/";
  for (const part of path.split("/").filter(Boolean)) {
    current = join(current, part);
    const info = await directory(current, create);
    if (create && current === path) privateMode(info, 0o700);
  }
}

export async function createRunDirectory(home: string, runId: string) {
  try {
    const root = absolute(home);
    check(!!home.trim() && root !== "/");
    const runs = join(root, "runs");
    const dir = join(runs, shiftSchema.shape.shiftId.parse(runId));
    await directories(root, true);
    privateMode(await directory(runs, true), 0o700);
    // Only the parent directories can be shared with another invocation.
    await mkdir(dir, { mode: 0o700 });
    privateMode(await directory(dir, false), 0o700);
    await access(dir, constants.W_OK | constants.X_OK);
    return dir;
  } catch {
    throw new Error("Invalid study destination");
  }
}

async function read(path: string, max: number, owned: boolean) {
  const before = await lstat(path);
  check(before.isFile());
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const info = await file.stat();
    check(
      info.isFile() &&
        info.dev === before.dev &&
        info.ino === before.ino &&
        info.nlink === 1 &&
        info.size <= max,
    );
    if (owned) privateMode(info, 0o600);
    else check((info.mode & 0o022) === 0);
    const bytes = Buffer.alloc(info.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(
        bytes,
        offset,
        bytes.length - offset,
      );
      if (!bytesRead) break;
      offset += bytesRead;
    }
    check(offset === info.size);
    return bytes.subarray(0, offset);
  } finally {
    await file.close();
  }
}

async function write(path: string, bytes: Buffer) {
  const file = await open(path, "wx", 0o600);
  try {
    await file.writeFile(bytes);
    await file.sync();
  } finally {
    await file.close();
  }
}

async function compare(folder: string, files: Files) {
  const info = await lstat(folder);
  check(info.isDirectory());
  privateMode(info, 0o700);
  const names = await readdir(folder);
  check(names.length === files.size && names.every((name) => files.has(name)));
  for (const [name, bytes] of files) {
    check((await read(join(folder, name), bytes.length, true)).equals(bytes));
  }
}

async function syncDirectory(path: string) {
  const handle = await open(
    path,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  );
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function publish(root: string, folder: string, files: Files) {
  if (await lstat(folder, { throwIfNoEntry: false }))
    return compare(folder, files);
  const temp = await mkdtemp(join(root, ".bundle-"));
  try {
    for (const [name, bytes] of files) await write(join(temp, name), bytes);
    await syncDirectory(temp);
    try {
      await rename(temp, folder);
    } catch {
      await compare(folder, files);
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

export async function saveStudy(root: string, study: Study): Promise<string> {
  try {
    check(!!root && resolve(root) !== "/");
    const data = bundle(study);
    const folder = join(absolute(root), data.fingerprint);
    const json = Buffer.from(JSON.stringify(data));
    check(json.length <= limit);
    const files: Files = new Map([["study.json", json]]);
    const { finding } = data.study;
    if (finding?.proof.verdict === "verified")
      files.set("test.patch", Buffer.from(finding.patch.diff));
    await directories(dirname(folder), true);
    await publish(dirname(folder), folder, files);
    await syncDirectory(dirname(folder));
    return join(folder, "study.json");
  } catch {
    throw new Error("Invalid study bundle");
  }
}

export async function readStudy(file: string): Promise<Study> {
  try {
    const path = absolute(file);
    await directories(dirname(path), false);
    const bytes = await read(path, limit, false);
    const text = new TextDecoder("utf-8", {
      fatal: true,
      ignoreBOM: true,
    }).decode(bytes);
    const expected = bundle(JSON.parse(text).study);
    check(text === JSON.stringify(expected));
    return expected.study;
  } catch {
    throw new Error("Invalid study bundle");
  }
}
