import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type Installation } from "../../../adapters/src/host";
import { isBindSource } from "../../../adapters/src/host/mount";
import { validateOwner } from "../../../adapters/src/host/workers";
import {
  baseSchema,
  digest,
  parseAppend,
  target,
  type Base,
} from "../../../contracts/src";
import type { Study } from "../bundle";
import type { TrialTest } from "../proof";
import { appendDiff, check, checkFormat, group, regenerate } from "./candidate";
import type { format, WorkerOptions } from "./format";
import type { OfflineGit } from "./git";
import { replay } from "./replay";
import { headSchema } from "../../../adapters/src/fork/identity";
import { changeSchema, type Change } from "./schema";

type Repository = Pick<OfflineGit, "file" | "commit" | "verify">;
type Options = WorkerOptions & { at: number; base?: Base; parent?: string };
type Ports = {
  open: (
    install: Installation,
    base: Base,
    signal?: AbortSignal,
  ) => Promise<Repository>;
  format: typeof format;
  lab: (
    install: Installation,
    timezone: string,
    options: WorkerOptions,
  ) => TrialTest;
};

async function pinned(db: Repository, install: Installation, path: string) {
  const value = await db.file(path);
  const file = join(install.targetDir, path);
  check(
    isBindSource(file, "file") &&
      (await readFile(file)).equals(Buffer.from(value)),
  );
  return value;
}

export function pipeline(ports: Ports) {
  async function prepareChange(
    install: Installation,
    studies: Study[],
    options: Options,
  ): Promise<Change> {
    const { owner, signal, at, exec } = options;
    let stage = "validation";
    try {
      signal?.throwIfAborted();
      validateOwner(owner);
      check(Number.isSafeInteger(at) && at >= 0 && typeof exec === "function");
      const base = baseSchema.default(target.baseSha).parse(options.base);
      const { parent = base } = options;
      if (parent !== base) headSchema.parse(parent);
      const entries = group(studies);
      const {
        study: { module, timezone },
        patch: { path },
      } = entries[0];
      stage = "source verification";
      const db = await ports.open(install, base, signal);
      const original = await pinned(db, install, path);
      const source = await pinned(
        db,
        install,
        `pkgs/core/src/${module}/index.ts`,
      );
      const config = await db.file(".oxfmtrc.json");
      const expected = regenerate(entries, original, source);
      stage = "formatting";
      const candidate = await ports.format(
        install,
        module,
        expected,
        config,
        options,
      );
      checkFormat(original, expected, candidate);
      const diff = appendDiff(path, original, candidate);
      stage = "proof replay";
      const test = ports.lab(install, timezone, options);
      const proofs = await replay(entries, original, candidate, test);
      signal?.throwIfAborted();
      stage = "commit";
      const record = {
        version: 1,
        base,
        parent,
        module,
        timezone,
        path,
        diff,
        titles: entries.map((e) => e.patch.title),
        mutationIds: entries.map((e) => e.mutation.id),
        beforeDigest: digest(original),
        afterDigest: digest(candidate),
        proofs,
      };
      const head = await db.commit(record, original, candidate, parent, at);
      return changeSchema.parse({ ...record, head });
    } catch {
      throw Error("Change " + stage + " failed");
    }
  }
  async function verifyChange(
    install: Installation,
    input: Change,
    { signal }: { signal?: AbortSignal } = {},
  ): Promise<void> {
    try {
      signal?.throwIfAborted();
      const record = changeSchema.parse(input);
      const db = await ports.open(install, record.base, signal);
      const original = await db.file(record.path);
      const addition = parseAppend(record.diff, record.path);
      check(addition && record.beforeDigest === digest(original));
      const candidate = original + addition.block;
      check(
        record.afterDigest === digest(candidate) &&
          appendDiff(record.path, original, candidate) === record.diff,
      );
      await db.verify(record, original, candidate, record.parent, record.head);
    } catch {
      throw Error("Change verification failed");
    }
  }
  return { prepareChange, verifyChange };
}
