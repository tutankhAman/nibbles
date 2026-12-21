import { expect, test, afterEach } from "bun:test";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { digest } from "../../../contracts/src";
import { example } from "../bundle/example";
import { group } from "./candidate";
import { replay } from "./replay";
import { pair } from "./fixtures";
import { OfflineGit } from "./git";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { force: true, recursive: true });
});
const at = 1_800_000_000_123;
async function fixture() {
  const { study, patch, originalTest, testSource, test: run } = await example();
  const root = realpathSync(mkdtempSync(join(import.meta.dir, ".git-test-")));
  roots.push(root);
  const install = {
    root,
    gitDir: join(root, "target.git"),
    targetDir: join(root, "target"),
    toolsDir: join(root, "tools"),
  };
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(
      ["git", "-c", "core.hooksPath=/dev/null", ...args],
      {
        cwd: root,
        env: {
          PATH: process.env.PATH,
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_ALLOW_PROTOCOL: "",
          TZ: "UTC",
        },
      },
    );
    if (result.exitCode) throw Error("Fixture setup failed");
    return result.stdout.toString().trimEnd();
  };
  git("init", "--quiet", "--template=", "--initial-branch=main");
  const file = join(root, patch.path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, originalTest);
  writeFileSync(join(root, ".oxfmtrc.json"), "{}");
  writeFileSync(join(dirname(file), "index.ts"), "t <= end");
  git("add", "--", ".oxfmtrc.json", dirname(patch.path));
  git(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "-qm",
    "Base",
  );
  const base = git("rev-parse", "HEAD");
  // Copy objects into a bare repo without any transport or inherited config.
  git("init", "--quiet", "--bare", "--template=", install.gitDir);
  cpSync(join(root, ".git/objects"), join(install.gitDir, "objects"), {
    recursive: true,
  });
  const inspect = (...args: string[]) =>
    git("--git-dir", install.gitDir, ...args);
  inspect("update-ref", "refs/heads/main", base);
  const db = new OfflineGit(install, base);
  const proofs = await replay(group([study]), originalTest, testSource, run);
  const record = {
    module: study.module,
    path: patch.path,
    proofs,
    afterDigest: digest(testSource),
  };
  return {
    install,
    db,
    base,
    originalTest,
    testSource,
    inspect,
    file,
    record,
    run,
  };
}

test("plumbing writes one deterministic test commit without a checkout, index, or refs", async () => {
  const { db, record, base, originalTest, testSource, inspect, file, install } =
    await fixture();
  expect(await db.file(".oxfmtrc.json")).toBe("{}");
  const refs = inspect("show-ref");
  const head = await db.commit(record, originalTest, testSource, base, at);
  expect(await db.commit(record, originalTest, testSource, base, at)).toBe(
    head,
  );
  await db.verify(record, originalTest, testSource, base, head);
  expect(inspect("rev-parse", head + "^")).toBe(base);
  expect(inspect("show", head + ":" + record.path)).toBe(testSource.trimEnd());
  expect(inspect("show", "--format=%an <%ae> %at", "--no-patch", head)).toBe(
    "Nibbles <noreply@users.noreply.github.com> 1800000000",
  );
  const body = inspect("show", "--format=%B", "--no-patch", head);
  const [proof] = record.proofs;
  for (const text of [
    proof.studyDigest,
    proof.proofDigest,
    proof.mutationId,
    "2 tests",
    "assertion",
  ])
    expect(body).toContain(text);
  expect(inspect("show-ref")).toBe(refs);
  expect(existsSync(join(install.gitDir, "index"))).toBeFalse();
  expect(existsSync(join(install.gitDir, "worktrees"))).toBeFalse();
  expect(readFileSync(file, "utf8")).toBe(originalTest);
});

test("a repair replaces only the verified test addition on one previous commit", async () => {
  const { db, record, base, originalTest, testSource, inspect, run } =
    await fixture();
  const parent = await db.commit(record, originalTest, testSource, base, at);
  const {
    studies: [, second],
  } = await pair();
  const source = testSource
    .replace(record.proofs[0].proposal.title, second.proposal!.proposal.title)
    .replace("(6,", "(5,")
    .replace("false", "true");
  const proofs = await replay(group([second]), originalTest, source, run);
  const next = { ...record, proofs, afterDigest: digest(source) };
  const head = await db.commit(next, originalTest, source, parent, at + 1000);
  await db.verify(next, originalTest, source, parent, head);
  expect(inspect("rev-parse", head + "^")).toBe(parent);
  expect(inspect("show", head + ":" + record.path)).toBe(source.trimEnd());
  await expect(
    db.commit(next, originalTest, source, parent, at + 1000),
  ).resolves.toBe(head);
  await expect(
    db.commit(record, originalTest, testSource, head, at + 2000),
  ).rejects.toThrow();
  await expect(
    db.commit(record, originalTest, testSource, parent, at + 1000),
  ).rejects.toThrow();
});

test("invalid parent, unrelated objects, altered bytes, proof drift and cancellation cannot verify", async () => {
  const { db, record, base, originalTest, testSource, install } =
    await fixture();
  const head = await db.commit(record, originalTest, testSource, base, at);
  for (const id of ["HEAD", "--help", "0".repeat(40), base])
    await expect(
      db.verify(record, originalTest, testSource, base, id),
    ).rejects.toThrow();
  await expect(
    db.verify(record, originalTest, testSource + " ", base, head),
  ).rejects.toThrow();
  const proof = { ...record.proofs[0], proofDigest: digest("different") };
  await expect(
    db.verify(
      { ...record, proofs: [proof] },
      originalTest,
      testSource,
      base,
      head,
    ),
  ).rejects.toThrow();
  await expect(
    new OfflineGit(install, base, AbortSignal.abort()).file(record.path),
  ).rejects.toThrow();
});

test("a lookalike commit with an unrelated message is not an eligible repair parent", async () => {
  const { db, record, base, originalTest, testSource, inspect } =
    await fixture();
  const head = await db.commit(record, originalTest, testSource, base, at);
  const tree = inspect("rev-parse", head + "^{tree}");
  const message = inspect("show", "--format=%B", "--no-patch", head);
  const forged = inspect(
    "-c",
    "user.name=Nibbles",
    "-c",
    "user.email=noreply@users.noreply.github.com",
    "commit-tree",
    tree,
    "-p",
    base,
    "-m",
    message.replace(/Detected mutation .+/, "Other message"),
  );
  const source = testSource + "\n";
  await expect(
    db.commit(
      { ...record, afterDigest: digest(source) },
      originalTest,
      source,
      forged,
      at,
    ),
  ).rejects.toThrow();
});
