import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  chmodSync,
  lstatSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { CacheLockError, ensureInstalled } from "./ownership";

let root: string, installed: string, lock: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "ownership-")));
  installed = join(root, "installed");
  lock = join(root, ".lock");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
const mode = (path: string) => statSync(path).mode & 0o7777;
const unexpected = async () => {
  throw Error("unexpected build");
};
async function rejects(result: Promise<boolean>, message = "Invalid cache") {
  await expect(result).rejects.toBeInstanceOf(CacheLockError);
  await expect(result).rejects.toHaveProperty("message", message);
}
test("offline miss and legacy reuse do not create files", async () => {
  await rejects(
    ensureInstalled(root, true, unexpected),
    "Offline cache unavailable",
  );
  expect(readdirSync(root)).toEqual([]);
  mkdirSync(installed, { mode: 0o700 });
  for (const offline of [true, false])
    expect(await ensureInstalled(root, offline, unexpected)).toBe(false);
  expect(readdirSync(root)).toEqual(["installed"]);
});
test("live process excludes writers and SIGKILL releases the lock", async () => {
  const source = `import {ensureInstalled} from ${JSON.stringify(import.meta.resolve("./ownership"))};
 await ensureInstalled(${JSON.stringify(root)},false,async stage=>{
 await Bun.write(stage+'/partial','keep'); console.log(stage); await Bun.sleep(10000);
 });`;
  const child = Bun.spawn([process.execPath, "-e", source], {
    env: {},
    stdout: "pipe",
    stderr: "inherit",
  });
  let failed: string;
  try {
    failed = new TextDecoder()
      .decode((await child.stdout.getReader().read()).value)
      .trim();
    expect(failed).toBeTruthy();
    await rejects(
      ensureInstalled(root, false, unexpected),
      "Cache preparation already running",
    );
  } finally {
    child.kill("SIGKILL");
    await child.exited;
  }
  expect(child.signalCode).toBe("SIGKILL");
  await retry(failed);
});
async function retry(failed: string) {
  const before = readdirSync(root);
  await rejects(
    ensureInstalled(root, true, unexpected),
    "Offline cache unavailable",
  );
  expect(readdirSync(root)).toEqual(before);
  expect(
    await ensureInstalled(root, false, async (stage) => {
      expect(stage).not.toBe(failed);
      expect(readdirSync(stage)).toEqual([]);
    }),
  ).toBe(true);
  const quarantine = readdirSync(root).find((n) =>
    n.startsWith(".quarantine-"),
  );
  expect(
    readFileSync(join(root, quarantine!, "stage", "partial"), "utf8"),
  ).toBe("keep");
  expect(await ensureInstalled(root, true, unexpected)).toBe(false);
}
test("callback failure survives unchanged and retry preserves partial data", async () => {
  const error = Error("private");
  let failed = "";
  await expect(
    ensureInstalled(root, false, async (stage) => {
      failed = stage;
      writeFileSync(join(stage, "partial"), "keep");
      throw error;
    }),
  ).rejects.toBe(error);
  await retry(failed);
});
test("private paths and diagnostics cannot become lock messages", async () => {
  await rejects(ensureInstalled(join(root, "missing"), false, unexpected));
  expect(new CacheLockError(root as never).message).toBe("Invalid cache");
});

test("publishes the private child only after success", async () => {
  expect(
    await ensureInstalled(root, false, async (stage) => {
      expect(dirname(dirname(stage))).toBe(root);
      expect([mode(stage), mode(dirname(stage)), mode(lock)]).toEqual([
        0o700, 0o700, 0o600,
      ]);
      expect(readdirSync(stage)).toEqual([]);
      await rejects(
        ensureInstalled(root, false, unexpected),
        "Cache preparation already running",
      );
      writeFileSync(join(stage, "data"), "ready");
    }),
  ).toBe(true);
  expect(readdirSync(root).sort()).toEqual([".lock", "installed"]);
  expect(statSync(lock).size).toBe(0);
  expect(readFileSync(join(installed, "data"), "utf8")).toBe("ready");
});
for (const change of [
  "stage",
  "wrapper",
  "owner",
  "foreign",
  "installed",
  "lock",
  "root file",
]) {
  test(`refuses publication after replacing ${change}`, async () => {
    let existing: number | undefined;
    await rejects(
      ensureInstalled(root, false, async (stage) => {
        const dir = dirname(stage),
          owner = join(dir, "owner");
        if (change === "stage") {
          renameSync(stage, join(dir, "old"));
          mkdirSync(stage, { mode: 0o700 });
          rmSync(join(dir, "old"), { recursive: true });
        }
        if (change === "wrapper") {
          const old = dir + "-old";
          renameSync(dir, old);
          mkdirSync(dir, { mode: 0o700 });
          renameSync(join(old, "stage"), stage);
          renameSync(join(old, "owner"), owner);
          rmSync(old, { recursive: true });
        }
        if (change === "owner") writeFileSync(owner, "foreign");
        if (change === "foreign") writeFileSync(join(dir, "note"), "keep");
        if (change === "installed") {
          mkdirSync(installed, { mode: 0o700 });
          existing = statSync(installed).ino;
        }
        if (change === "lock") {
          rmSync(lock);
          writeFileSync(lock, "", { mode: 0o600 });
        }
        if (change === "root file") writeFileSync(join(root, "notes"), "keep");
      }),
    );
    expect(lstatSync(installed, { throwIfNoEntry: false })?.ino).toBe(existing);
  });
}
for (const change of [
  "wrong id",
  "marker link",
  "public marker",
  "missing marker",
  "child link",
  "public wrapper",
  "extra file",
  "forged quarantine",
]) {
  test(`does not recover ${change}`, async () => {
    let dir = "";
    await expect(
      ensureInstalled(root, false, async (stage) => {
        dir = dirname(stage);
        throw Error("stop");
      }),
    ).rejects.toThrow("stop");
    const owner = join(dir, "owner");
    if (change === "wrong id")
      writeFileSync(owner, `nibbles-v1:${crypto.randomUUID()}`);
    if (change === "marker link") {
      rmSync(owner);
      symlinkSync(lock, owner);
    }
    if (change === "public marker") chmodSync(owner, 0o644);
    if (change === "missing marker") rmSync(owner);
    if (change === "child link") {
      rmSync(join(dir, "stage"), { recursive: true });
      symlinkSync(root, join(dir, "stage"));
    }
    if (change === "public wrapper") chmodSync(dir, 0o755);
    if (change === "extra file") writeFileSync(join(dir, "note"), "keep");
    if (change === "forged quarantine")
      renameSync(dir, join(root, `.quarantine-${crypto.randomUUID()}`));
    const before = readdirSync(root);
    await rejects(ensureInstalled(root, false, unexpected));
    expect(readdirSync(root)).toEqual(before);
  });
}
test("reuse after publish interrupted before cleanup", async () => {
  await expect(
    ensureInstalled(root, false, async (stage) => {
      renameSync(stage, installed);
      throw Error("stop");
    }),
  ).rejects.toThrow("stop");
  for (const offline of [true, false])
    expect(await ensureInstalled(root, offline, unexpected)).toBe(false);
});
test("never lets SQLite recover an unrelated journal", async () => {
  writeFileSync(lock, "", { mode: 0o600 });
  const path = lock + "-journal";
  writeFileSync(path, "keep");
  await rejects(ensureInstalled(root, false, unexpected));
  expect(readFileSync(path, "utf8")).toBe("keep");
});
for (const bad of [
  "staging",
  ".quarantine-fake",
  "installed link",
  "public installed",
  "lock link",
  "public lock",
  "nonempty lock",
  "linked lock",
]) {
  test(`refuses ${bad} without modifying root`, async () => {
    if (bad === "installed link") symlinkSync(root, installed);
    else if (bad === "public installed") {
      mkdirSync(installed);
      chmodSync(installed, 0o755);
    } else if (bad === "lock link") symlinkSync(root, lock);
    else if (bad.endsWith("lock")) {
      writeFileSync(lock, bad === "nonempty lock" ? "keep" : "", {
        mode: 0o600,
      });
      if (bad === "public lock") chmodSync(lock, 0o644);
      if (bad === "linked lock") linkSync(lock, join(root, "alias"));
    } else mkdirSync(join(root, bad), { mode: 0o700 });
    const before = readdirSync(root);
    await rejects(ensureInstalled(root, false, unexpected));
    expect(readdirSync(root)).toEqual(before);
  });
}
