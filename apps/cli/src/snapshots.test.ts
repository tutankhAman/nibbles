import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { trialPlan } from "../../../packages/contracts/src";
import { databaseName } from "../../../packages/storage/src/database";
import { Registry } from "../../../packages/storage/src/shifts/registry";
import { openVault, type Vault } from "../../../packages/storage/src/vault";
import { migrations } from "../../runner/src/scope";
import { snapshots, snapshotHelp } from "./snapshots";

let root: string, home: string, state: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(import.meta.dir, ".snapshot-cli-")));
  home = join(root, "my private home");
  state = join(home, "state");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
async function run(...args: string[]) {
  const out: string[] = [],
    errors: string[] = [];
  const code = await snapshots(args, {
    dataRoot: home,
    out: (s) => out.push(s),
    progress: (s) => errors.push(s),
  });
  return { code, out, errors };
}
function withVault<T>(fn: (v: Vault) => T) {
  const vault = openVault(state, migrations);
  try {
    return fn(vault);
  } finally {
    vault.close();
  }
}

test("manual backups print actual private paths and release the lock on each call", async () => {
  withVault((v) => v.write({ proof: "private content" }));
  const plain = await run("backup");
  expect(plain.code).toBe(0);
  expect(plain.out).toHaveLength(1);
  expect(plain.out[0]).toStartWith(join(state, "backups") + "/");
  expect(existsSync(join(plain.out[0], "manifest.json"))).toBe(true);
  const json = await run("--json", "backup");
  expect(json.code).toBe(0);
  expect(json.errors).toEqual([]);
  expect(json.out).toHaveLength(1);
  const { snapshot, restorable } = JSON.parse(json.out[0]);
  expect(restorable).toBe(true);
  expect(snapshot).not.toBe(plain.out[0]);
  expect(existsSync(join(snapshot, databaseName))).toBe(true);
  expect(JSON.stringify([plain, json])).not.toContain("private content");
  expect(snapshotHelp.join(" ")).toContain("backup");
});

test("the live vault owner blocks manual backups without exposing database paths", async () => {
  const vault = openVault(state, migrations);
  try {
    const json = await run("backup", "--json");
    expect(json.code).toBe(1);
    expect(json.errors).toEqual([]);
    expect(JSON.parse(json.out[0]).error).toMatch(/stop the runner/i);
    expect(json.out.join(" ")).not.toContain(home);
    expect(existsSync(join(state, "backups"))).toBe(false);
  } finally {
    vault.close();
  }
  expect((await run("backup")).code).toBe(0);
});

test("missing, public, empty, linked and malformed vaults are never initialized by backup", async () => {
  async function denied() {
    const result = await run("backup");
    expect(result.code).toBe(1);
    expect(result.out).toEqual([]);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).not.toContain(root);
  }
  await denied();
  expect(existsSync(home)).toBe(false);
  mkdirSync(state, { recursive: true, mode: 0o700 });
  await denied();
  expect(readdirSync(state)).toEqual([]);
  const file = join(state, databaseName);
  symlinkSync(join(root, "elsewhere"), file);
  await denied();
  rmSync(file);
  writeFileSync(file, "", { mode: 0o600 });
  await denied();
  writeFileSync(file, "private raw data");
  await denied();
  rmSync(file);
  withVault((v) => v.write("private"));
  chmodSync(home, 0o755);
  await denied();
  chmodSync(home, 0o700);
  chmodSync(state, 0o755);
  await denied();
  chmodSync(state, 0o700);
  chmodSync(file, 0o644);
  await denied();
  expect(existsSync(join(state, "backups"))).toBe(false);
});

test("active shifts can be archived while stopped but not advertised as restorable", async () => {
  withVault((v) =>
    new Registry(v.db).start("start", trialPlan("isLeapYear"), 1000),
  );
  const archived = await run("backup", "--json");
  expect(archived.code).toBe(0);
  expect(JSON.parse(archived.out[0]).restorable).toBe(false);
  expect((await run("backup")).errors.join(" ")).toMatch(/archive/i);
});

test("reject extra arguments, unknown commands and duplicate JSON flags before any access", async () => {
  for (const args of [
    [],
    ["backup", "--live"],
    ["restore"],
    ["restore", "snapshot"],
    ["backup", "--json", "--json"],
    ["stop"],
  ]) {
    const result = await run(...args);
    expect(result.code).toBe(1);
    if (args.includes("--json"))
      expect(JSON.parse(result.out[0]).error).toBeString();
    else expect(result.errors).toHaveLength(1);
  }
  expect(existsSync(home)).toBe(false);
});
