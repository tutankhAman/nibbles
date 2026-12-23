import { randomUUID } from "node:crypto";
import { lstatSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  location,
  persist,
  privateDirectory,
  privateFile,
  readPrivate,
  syncDirectory,
} from "../../../packages/storage/src/owner";

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const records = z
  .array(
    z.strictObject({
      token: hash,
      csrf: hash,
      expires: z.number().int().positive(),
    }),
  )
  .max(32);
export type TrustedBrowser = z.infer<typeof records>[number];

// One listener owns each port. Only digests are persisted, never the cookie
// or the browser's matching origin-specific proof.
export function browserTrust(path: string, port: number) {
  const home = location(path);
  const file = join(home, `dashboard-browsers-${port}.json`);
  return {
    load(): TrustedBrowser[] {
      privateDirectory(home);
      if (!lstatSync(file, { throwIfNoEntry: false })) return [];
      return records.parse(JSON.parse(readPrivate(file, 16384)));
    },
    save(entries: TrustedBrowser[]) {
      privateDirectory(home);
      if (lstatSync(file, { throwIfNoEntry: false })) privateFile(file);
      const stage = join(home, ".browsers-" + randomUUID());
      persist(stage, JSON.stringify(records.parse(entries)));
      try {
        renameSync(stage, file);
      } finally {
        rmSync(stage, { force: true });
      }
      syncDirectory(home);
    },
  };
}
