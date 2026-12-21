import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  chmodSync,
  linkSync,
  mkdirSync,
  renameSync,
  symlinkSync,
  writeFileSync,
  copyFileSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fingerprint, makeMutation, target } from "../../../contracts/src";
import { image } from "../../../adapters/src/host";
import { pins } from "../../../adapters/src/host/sources";
import { verifyTest } from "../proof";
import { example } from "./example";
import { createRunDirectory, readStudy, saveStudy } from "./files";

let home: string, root: string;
beforeEach(() => {
  home = mkdtempSync(join(realpathSync(tmpdir()), "bundle-"));
  root = join(home, "results");
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

async function zero() {
  const { study } = await example();
  return { ...study, proposal: null, finding: null };
}

test("a new run reserves private directories and never reopens an existing run", async () => {
  const id = crypto.randomUUID();
  const invalidDestination = /^Invalid study destination$/;
  await expect(createRunDirectory(root, "../escape")).rejects.toThrow(
    invalidDestination,
  );
  expect(readdirSync(home)).toEqual([]);
  const dir = await createRunDirectory(root, id);
  const runs = join(root, "runs");
  expect(dir).toBe(join(runs, id));
  for (const path of [root, runs, dir])
    expect(statSync(path).mode & 0o777).toBe(0o700);
  writeFileSync(join(dir, "events.jsonl"), "existing", { mode: 0o600 });
  await expect(createRunDirectory(root, id)).rejects.toThrow(
    invalidDestination,
  );
  expect(readFileSync(join(dir, "events.jsonl"), "utf8")).toBe("existing");
});

test("zero findings produce only a portable private checksummed study", async () => {
  const study = await zero();
  const file = await saveStudy(root, study);
  const { fingerprint: id, ...body } = JSON.parse(readFileSync(file, "utf8"));
  expect(id).toBe(fingerprint(body));
  expect(body).toEqual({
    version: 1,
    study,
    profile: expect.objectContaining({ target, image, pins, workflow: 1 }),
  });
  expect(file).toBe(join(root, id, "study.json"));
  expect(readdirSync(dirname(file))).toEqual(["study.json"]);
  for (const path of [root, dirname(file)])
    expect(statSync(path).mode & 0o777).toBe(0o700);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  const copy = join(home, "copy.json");
  copyFileSync(file, copy);
  expect(await readStudy(copy)).toEqual(study);
});

test("only verified findings export the exact private patch", async () => {
  const { study, patch, originalTest, testSource } = await example();
  const file = await saveStudy(root, study);
  const diff = join(dirname(file), "test.patch");
  expect(readFileSync(diff, "utf8")).toBe(patch.diff);
  expect(statSync(diff).mode & 0o777).toBe(0o600);
  expect(await readStudy(file)).toEqual(study);
  const finding = await verifyTest(
    async (_, options) => ({
      ...study.baseline,
      passed: options?.testSource ? 2 : 1,
    }),
    study.mutations[0],
    patch,
    originalTest,
    testSource,
  );
  expect(finding.proof.verdict).toBe("rejected");
  const rejected = { ...study, finding };
  const other = await saveStudy(root, rejected);
  expect(readdirSync(dirname(other))).toEqual(["study.json"]);
  expect(await readStudy(other)).toEqual(rejected);
});

test("concurrent publishers and retries converge without replacing files or leaving staging directories", async () => {
  const { study } = await example();
  const files = await Promise.all(
    Array.from({ length: 6 }, () => saveStudy(root, study)),
  );
  const file = files[0];
  const { ino } = statSync(file);
  expect(new Set(files).size).toBe(1);
  expect(await saveStudy(root, study)).toBe(file);
  expect(statSync(file).ino).toBe(ino);
  expect(readdirSync(root)).toHaveLength(1);
});

const invalid = /^Invalid study bundle$/;

test("rejects profile and evidence changes even with a new checksum", async () => {
  const file = await saveStudy(root, await zero());
  const { profile, study, version } = JSON.parse(readFileSync(file, "utf8"));
  const body = { version, profile, study };
  for (const changed of [
    { ...body, version: 2 },
    { ...body, extra: true },
    { ...body, profile: { ...profile, seed: 42 } },
    {
      ...body,
      profile: { ...profile, workers: { ...profile.workers, tsc: "other" } },
    },
    { ...body, study: { ...study, reportDigest: "bad" } },
    { ...body, study: { ...study, extra: true } },
  ]) {
    writeFileSync(
      file,
      JSON.stringify({ ...changed, fingerprint: fingerprint(changed) }),
    );
    await expect(readStudy(file)).rejects.toThrow(invalid);
  }
  for (const text of [
    "null",
    "{private",
    JSON.stringify({ ...body, fingerprint: "0".repeat(64) }),
  ]) {
    writeFileSync(file, text);
    await expect(readStudy(file)).rejects.toThrow(invalid);
  }
});

test("rejects duplicate keys that would hide an altered execution profile", async () => {
  const file = await saveStudy(root, await zero());
  const text = readFileSync(file, "utf8");
  writeFileSync(file, text.replace('"seed":1729', '"seed":42,"seed":1729'));
  await expect(readStudy(file)).rejects.toThrow(invalid);
});

test("rejects invalid UTF-8 rather than decoding as a replacement character", async () => {
  const study = await zero();
  study.mutations[0] = makeMutation({
    ...study.mutations[0],
    replacement: `'${String.fromCodePoint(0xfffd)}'`,
  });
  const file = await saveStudy(root, study);
  const bytes = readFileSync(file);
  const i = bytes.indexOf(Buffer.from([0xef, 0xbf, 0xbd]));
  expect(i).toBeGreaterThan(0);
  writeFileSync(
    file,
    Buffer.concat([
      bytes.subarray(0, i),
      Buffer.from([255]),
      bytes.subarray(i + 3),
    ]),
  );
  await expect(readStudy(file)).rejects.toThrow(invalid);
});

test("bounds serialized bytes on read and save, including embedded patch", async () => {
  const { study } = await example();
  const file = await saveStudy(root, study);
  writeFileSync(file, " ".repeat(4 * 1024 * 1024), { flag: "a" });
  await expect(readStudy(file)).rejects.toThrow(invalid);
  study.finding!.patch.diff = "é".repeat(16385);
  await expect(saveStudy(root, study)).rejects.toThrow(invalid);
  const large = await zero();
  large.mutations[0].reportId = "é".repeat(2097152);
  await expect(saveStudy(root, large)).rejects.toThrow(invalid);
  expect(readdirSync(root)).toHaveLength(1);
});

test("rejects extra, changed, missing or public files without repairing them", async () => {
  const { study } = await example();
  const file = await saveStudy(root, study);
  const folder = dirname(file),
    patch = join(folder, "test.patch"),
    extra = join(folder, "unexpected");
  writeFileSync(extra, "private");
  await expect(saveStudy(root, study)).rejects.toThrow(invalid);
  rmSync(extra);
  chmodSync(file, 0o644);
  await expect(saveStudy(root, study)).rejects.toThrow(invalid);
  chmodSync(file, 0o600);
  writeFileSync(patch, "private");
  await expect(saveStudy(root, study)).rejects.toThrow(invalid);
  expect(readFileSync(patch, "utf8")).toBe("private");
  rmSync(patch);
  await expect(saveStudy(root, study)).rejects.toThrow(invalid);
  rmSync(file);
  await expect(saveStudy(root, study)).rejects.toThrow(invalid);
  expect(readdirSync(folder)).toEqual([]);
});

test("rejects linked files and directories on retry and read", async () => {
  const study = await zero();
  const file = await saveStudy(root, study);
  const copy = join(home, "original");
  renameSync(file, copy);
  for (const link of [symlinkSync, linkSync]) {
    link(copy, file);
    await expect(readStudy(file)).rejects.toThrow(invalid);
    await expect(saveStudy(root, study)).rejects.toThrow(invalid);
    rmSync(file);
  }
  renameSync(copy, file);
  renameSync(dirname(file), copy);
  symlinkSync(copy, dirname(file));
  await expect(saveStudy(root, study)).rejects.toThrow(invalid);
  await expect(readStudy(file)).rejects.toThrow(invalid);
  const alias = join(home, "alias");
  symlinkSync(root, alias);
  await expect(saveStudy(join(alias, "nested"), study)).rejects.toThrow(
    invalid,
  );
  expect(readdirSync(root)).toHaveLength(1);
  await expect(readStudy(root)).rejects.toThrow(invalid);
  mkdirSync(join(home, "public"));
  chmodSync(join(home, "public"), 0o755);
  await expect(saveStudy(join(home, "public"), study)).rejects.toThrow(invalid);
});

test("supports OS temporary paths and a read-only copy on a new machine", async () => {
  const directory = mkdtempSync(join(tmpdir(), "nibbles-transfer-"));
  try {
    const { study } = await example();
    const dir = await createRunDirectory(directory, study.shiftId);
    const file = await saveStudy(dir, study);
    expect(await readStudy(file)).toEqual(study);
    const copied = join(home, "transferred.json");
    copyFileSync(file, copied);
    chmodSync(copied, 0o444);
    expect(await readStudy(copied)).toEqual(study);
    chmodSync(copied, 0o666);
    await expect(readStudy(copied)).rejects.toThrow(invalid);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
