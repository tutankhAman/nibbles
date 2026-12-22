import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  readdirSync,
  realpathSync,
} from "node:fs";
import { join } from "node:path";
import { fingerprint } from "../../../../packages/contracts/src";
import { readStudy } from "../../../../packages/workflows/src/bundle/files";
import { parseJson } from "../../../runner/src/rpc/protocol";

export class InvalidRun extends Error {
  constructor(
    readonly code: string,
    readonly seq?: number,
  ) {
    super(code);
  }
}

export function check(ok: unknown, code: string, seq?: number): asserts ok {
  if (!ok) throw new InvalidRun(code, seq);
}
export function same(a: unknown, b: unknown) {
  return fingerprint(a) === fingerprint(b);
}
export function directory(path: string) {
  check(
    lstatSync(path).isDirectory() && realpathSync(path) === path,
    "directory",
  );
}

const MiB = 1024 * 1024;
// Read a static checkout. Bound allocation before decoding and reject links,
// special files and a file changed while its descriptor was open.
function* chunks(path: string, limit: number) {
  const entry = lstatSync(path);
  check(entry.isFile() && entry.nlink === 1 && entry.size <= limit, "file");
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const opened = fstatSync(fd);
    check(
      opened.isFile() &&
        opened.nlink === 1 &&
        opened.dev === entry.dev &&
        opened.ino === entry.ino,
      "file_changed",
    );
    const buffer = Buffer.alloc(64 * 1024);
    const decoder = new TextDecoder("utf8", { fatal: true, ignoreBOM: true });
    let total = 0;
    for (;;) {
      const n = readSync(fd, buffer);
      if (!n) break;
      total += n;
      check(total <= entry.size, "file_size");
      yield decoder.decode(buffer.subarray(0, n), { stream: true });
    }
    yield decoder.decode();
    const end = fstatSync(fd);
    check(
      end.isFile() &&
        end.dev === entry.dev &&
        end.ino === entry.ino &&
        end.nlink === 1 &&
        end.size === total &&
        total === entry.size &&
        end.ctimeMs === entry.ctimeMs,
      "file_changed",
    );
  } finally {
    closeSync(fd);
  }
}
function parse(raw: string, seq?: number) {
  const value = parseJson(raw);
  check(
    raw === JSON.stringify(value) ||
      (!seq && raw === JSON.stringify(value, null, 2)),
    "json_encoding",
    seq,
  );
  return value;
}
export function json(root: string, name: string) {
  return parse(
    [...chunks(join(root, name + ".json"), 4 * MiB)]
      .join("")
      .replace(/\n$/, ""),
  );
}
export function* events(root: string) {
  let tail = "",
    seq = 0;
  for (const chunk of chunks(join(root, "events.jsonl"), 256 * MiB)) {
    const lines = (tail + chunk).split("\n");
    tail = lines.pop()!;
    check(tail.length <= 16384, "line_length");
    for (const raw of lines) {
      check(raw.length && raw.length <= 16384, "line_length", seq + 1);
      yield parse(raw, ++seq);
    }
  }
  check(seq && !tail, "truncated_log");
}

// A scope points to the inner study. Folder names identify the complete
// envelope. Index paths first, then verify one pinned bundle at a time.
export function findings(root: string, accepted: number) {
  const base = join(root, "findings");
  const byStudy = new Map<string, string>();
  if (accepted || lstatSync(base, { throwIfNoEntry: false })) {
    directory(base);
    const names = readdirSync(base);
    check(names.length === accepted, "bundle_count");
    for (const key of names) {
      check(/^[0-9a-f]{64}$/.test(key), "bundle_name");
      const folder = join(base, key);
      directory(folder);
      const body = json(folder, "study") as {
        study: unknown;
        fingerprint: string;
      };
      const ref = fingerprint(body.study);
      check(key === body.fingerprint && !byStudy.has(ref), "bundle_identity");
      byStudy.set(ref, folder);
    }
  }
  return async (ref: string) => {
    const folder = byStudy.get(ref);
    check(folder, "missing_study");
    byStudy.delete(ref);
    const study = await readStudy(join(folder, "study.json"));
    check(fingerprint(study) === ref, "study_identity");
    const verified = study.finding?.proof.verdict === "verified";
    check(readdirSync(folder).length === (verified ? 2 : 1), "bundle_files");
    if (verified)
      check(
        [...chunks(join(folder, "test.patch"), 32768)].join("") ===
          study.finding!.patch.diff,
        "patch",
      );
    return study;
  };
}
