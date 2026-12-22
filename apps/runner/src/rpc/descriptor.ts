import { randomBytes } from "node:crypto";
import { lstatSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { runnerPort } from "./endpoint";
import {
  ensureDirectory,
  location,
  persist,
  privateDirectory,
  privateFile,
  readPrivate,
  syncDirectory,
} from "../../../../packages/storage/src/owner";

const legacy = z.strictObject({
  port: runnerPort,
  token: z.string().regex(/^[a-f0-9]{64}$/),
});
// A v3 reader cannot display per-zone plans or distinguish a scan from a generated test.
const version = 4;
const v2 = legacy.extend({ version: z.literal(2) });
const v3 = legacy.extend({ version: z.literal(3) });
const descriptor = legacy.extend({ version: z.literal(version) });
function read(path: string): unknown {
  return JSON.parse(readPrivate(path, 512));
}
export function discover(home: string) {
  const root = location(home);
  privateDirectory(root);
  return descriptor.parse(read(join(root, "runner.json")));
}

// The runner holds the sole owner lock for this directory until close.
export function advertisement(home: string) {
  const root = location(home);
  const directory = ensureDirectory(root);
  const path = join(root, "runner.json");
  const token = randomBytes(32).toString("hex");
  function stillOwned() {
    const current = privateDirectory(root);
    return current.dev === directory.dev && current.ino === directory.ino;
  }
  function publish(port: number) {
    if (!stillOwned()) throw Error();
    if (lstatSync(path, { throwIfNoEntry: false })) {
      // Only the lock holder may replace a recognized stale descriptor.
      z.union([descriptor, v3, v2, legacy]).parse(read(path));
      unlinkSync(path);
    }
    persist(path, JSON.stringify(descriptor.parse({ version, port, token })));
    const original = privateFile(path);
    return () => {
      if (!stillOwned() || !lstatSync(path, { throwIfNoEntry: false })) return;
      const current = privateFile(path);
      if (
        current.dev !== original.dev ||
        current.ino !== original.ino ||
        descriptor.parse(read(path)).token !== token
      )
        return;
      unlinkSync(path);
      syncDirectory(root);
    };
  }
  return { token, publish };
}
