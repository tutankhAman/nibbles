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
import { appendDiff, group } from "./candidate";
import { renderTest } from "../../../adapters/src/engineer";
import { verifyTest } from "../proof";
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
    git,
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

async function repair(value: number) {
  const { study, originalTest, patch, test: run } = await example();
  const proposal = study.proposal!.proposal;
  proposal.args[0] = value;
  const { testSource } = renderTest(study.module, originalTest, proposal);
  const diff = appendDiff(patch.path, originalTest, testSource);
  const enhanced = {
    ...patch,
    diff,
    id: digest(diff),
    afterDigest: digest(testSource),
    testId: digest(testSource.slice(originalTest.length)),
  };
  study.finding = await verifyTest(
    run,
    study.finding!.mutation,
    enhanced,
    originalTest,
    testSource,
  );
  const proofs = await replay(group([study]), originalTest, testSource, run);
  return {
    record: {
      module: study.module,
      path: patch.path,
      proofs,
      afterDigest: digest(testSource),
    },
    testSource,
  };
}

test("an initial commit and two successive repairs may address the same mutation", async () => {
  const { db, base, originalTest, inspect } = await fixture();
  let parent = base;
  for (const value of [6, 7, 8]) {
    const { record, testSource } = await repair(value);
    const head = await db.commit(
      record,
      originalTest,
      testSource,
      parent,
      at + 1000 * value,
    );
    await db.verify(record, originalTest, testSource, parent, head);
    expect(inspect("rev-parse", head + "^")).toBe(parent);
    expect(inspect("show", head + ":" + record.path)).toBe(
      testSource.trimEnd(),
    );
    await expect(
      db.commit(record, originalTest, testSource, head, at + 10000),
    ).rejects.toThrow();
    parent = head;
  }
  const third = await repair(9);
  await expect(
    db.commit(third.record, originalTest, third.testSource, parent, at + 10000),
  ).rejects.toThrow();
});

test("a repair cannot silently change mutation identity", async () => {
  const { db, record, base, originalTest, testSource, run } = await fixture();
  const parent = await db.commit(record, originalTest, testSource, base, at);
  const {
    studies: [, second],
  } = await pair();
  const source = renderTest(
    second.module,
    originalTest,
    second.proposal!.proposal,
  ).testSource;
  const proofs = await replay(group([second]), originalTest, source, run);
  const next = { ...record, proofs, afterDigest: digest(source) };
  await expect(
    db.commit(next, originalTest, source, parent, at + 1000),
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

test("neither a merge nor a second path can hide in a repair ancestor", async () => {
  const {
    db,
    record,
    base,
    originalTest,
    testSource,
    inspect,
    file,
    install,
    git,
  } = await fixture();
  const first = await db.commit(record, originalTest, testSource, base, at);
  const tree = inspect("rev-parse", first + "^{tree}");
  const message = inspect("show", "--format=%B", "--no-patch", first);
  const make = (tree: string, ...extra: string[]) =>
    inspect(
      "-c",
      "user.name=Nibbles",
      "-c",
      "user.email=noreply@users.noreply.github.com",
      "commit-tree",
      tree,
      "-p",
      base,
      ...extra,
      "-m",
      message,
    );
  const merge = make(tree, "-p", first);
  writeFileSync(file, testSource);
  writeFileSync(join(install.root, ".oxfmtrc.json"), "changed");
  git("add", "--", record.path, ".oxfmtrc.json");
  const changed = git("write-tree");
  cpSync(join(install.root, ".git/objects"), join(install.gitDir, "objects"), {
    recursive: true,
  });
  const unrelated = make(changed);
  const next = await repair(7);
  for (const parent of [merge, unrelated]) {
    await expect(
      db.commit(next.record, originalTest, next.testSource, parent, at + 1000),
    ).rejects.toThrow();
  }
});

test("bringing the workflow update into the original draft cannot authorize an automatic repair", async () => {
  const { db, record, base, originalTest, testSource, git, inspect, install } =
    await fixture();
  const draft = await db.commit(record, originalTest, testSource, base, at);
  const workflow = ".github/workflows/browser_tests.yaml";
  mkdirSync(dirname(join(install.root, workflow)), { recursive: true });
  writeFileSync(join(install.root, workflow), "runs-on: ubuntu-24.04\n");
  git("add", "--", workflow);
  const tree = git("write-tree");
  cpSync(join(install.root, ".git/objects"), join(install.gitDir, "objects"), {
    recursive: true,
  });
  const make = (...args: string[]) =>
    inspect(
      "-c",
      "user.name=Nibbles",
      "-c",
      "user.email=noreply@users.noreply.github.com",
      "commit-tree",
      ...args,
    );
  const fork = make(tree, "-p", base, "-m", "Update workflow");
  const current = new OfflineGit(install, fork);
  const fresh = await current.commit(
    record,
    originalTest,
    testSource,
    fork,
    at,
  );
  const merged = make(
    inspect("rev-parse", fresh + "^{tree}"),
    "-p",
    draft,
    "-p",
    fork,
    "-m",
    inspect("show", "--format=%B", "--no-patch", fresh),
  );
  expect(inspect("diff", fresh, merged)).toBe("");
  expect(inspect("show", "-s", "--format=%P", merged)).toBe(draft + " " + fork);
  await db.verify(record, originalTest, testSource, base, draft);
  await current.verify(record, originalTest, testSource, fork, fresh);
  await expect(
    current.verify(record, originalTest, testSource, draft, merged),
  ).rejects.toThrow();
  const next = await repair(7);
  await expect(
    current.commit(
      next.record,
      originalTest,
      next.testSource,
      merged,
      at + 1000,
    ),
  ).rejects.toThrow();
});
