import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  location,
  privateDirectory,
  readPrivate,
} from "../../storage/src/owner";
import type { Binding } from "../../credentials/src";
import { roles } from "../../setup/src/types";

const id = z.uuid();
const run = z.object({ id, ended: z.int().positive().nullable() });
const reference = z.object({ id, credential: z.string().min(1) });
const checkpoint = z.object({
  run,
  bindings: z.record(z.enum(roles), reference).optional(),
});

function read(path: string) {
  return JSON.parse(readPrivate(path, 32 * 1024 * 1024));
}

// Called under the same setup lock used to publish the first workflow. The
// dashboard's recent-run list is capped, so it cannot be used for this check.
export function referenced(home: string, profile: Binding) {
  if (!profile.hasKey) return false;
  const root = location(home);
  privateDirectory(root);
  for (const entry of readdirSync(root)) {
    if (!entry.startsWith("project-")) continue;
    const runId = entry.slice("project-".length);
    if (!id.safeParse(runId).success) continue;
    const dir = join(root, entry);
    privateDirectory(dir);
    const report = join(dir, "status.json"),
      workflow = join(dir, "workflow.json");
    if (lstatSync(report, { throwIfNoEntry: false })) {
      const status = run.parse(read(report));
      if (status.id !== runId) throw Error();
      if (status.ended !== null) continue;
    } else if (!lstatSync(workflow, { throwIfNoEntry: false })) continue;
    // A checkpoint may have been published just before its status.
    const snapshot = checkpoint.parse(read(workflow));
    if (snapshot.run.id !== runId) throw Error();
    if (
      Object.values(snapshot.bindings ?? {}).some(
        (b) => b.id === profile.id && b.credential === profile.credential,
      )
    )
      return true;
  }
  return false;
}
