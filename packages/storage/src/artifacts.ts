import type { Database } from "bun:sqlite";
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, digest, fingerprint } from "../../contracts/src";
import {
  check,
  ensureDirectory,
  guard,
  partial,
  persist,
  privateDirectory,
  privateFile,
  readPrivate,
  syncDirectory,
} from "./owner";

const limit = 16 * 1024 * 1024;
const identity = /^[a-f0-9]{64}$/;
type Artifact = { digest: string; bytes: number };
type Boundary = (
  name: "before-artifact-flush" | "after-artifact-flush",
) => void;

function load(path: string, ref: string, length?: number) {
  const text = readPrivate(path, limit);
  check(length === undefined || Buffer.byteLength(text) === length);
  check(digest(text) === ref);
  const value: unknown = JSON.parse(text);
  check(fingerprint(value) === ref);
  return { text, value };
}

export function inspectArtifacts(
  root: string,
  db: Database,
  { exact = false, copyTo }: { exact?: boolean; copyTo?: string } = {},
) {
  const dir = join(root, "artifacts");
  const rows = db
    .query<Artifact, []>("SELECT digest, bytes FROM artifacts ORDER BY digest")
    .all();
  const pending = new Map(rows.map((row) => [row.digest, row.bytes]));
  if (exact || rows.length) privateDirectory(dir);
  else ensureDirectory(dir);
  for (const entry of readdirSync(dir)) {
    const file = join(dir, entry);
    if (!exact && partial.test(entry)) {
      privateFile(file);
      continue;
    }
    const ref = entry.slice(0, -5);
    check(entry.endsWith(".json") && identity.test(ref));
    const length = pending.get(ref);
    check(!exact || length !== undefined);
    const { text } = load(file, ref, length);
    if (pending.delete(ref) && copyTo) persist(join(copyTo, entry), text);
  }
  check(!pending.size);
  return rows;
}

export function artifacts(root: string, db: Database, boundary?: Boundary) {
  const dir = join(root, "artifacts");
  guard("Invalid artifact store", () => inspectArtifacts(root, db));
  const lookup = db.query<Artifact, [string]>(
    "SELECT digest, bytes FROM artifacts WHERE digest=?",
  );
  const insert = db.query("INSERT INTO artifacts (digest,bytes) VALUES (?,?)");
  function write(value: unknown) {
    return guard("Artifact write failed", () => {
      const text = canonicalJson(value);
      const bytes = Buffer.byteLength(text);
      check(bytes <= limit);
      const ref = digest(text);
      privateDirectory(dir);
      const path = join(dir, ref + ".json");
      const known = lookup.get(ref);
      if (!known && !lstatSync(path, { throwIfNoEntry: false })) {
        persist(path, text, () => boundary?.("before-artifact-flush"));
        boundary?.("after-artifact-flush");
      } else if (!known) syncDirectory(dir);
      check(!known || known.bytes === bytes);
      load(path, ref, bytes);
      if (!known) insert.run(ref, bytes);
      return ref;
    });
  }
  function read<T>(ref: string): T {
    return guard("Invalid artifact", () => {
      check(typeof ref === "string" && identity.test(ref));
      privateDirectory(dir);
      const row = lookup.get(ref);
      check(row);
      return load(join(dir, ref + ".json"), ref, row.bytes).value as T;
    });
  }
  return { write, read };
}
