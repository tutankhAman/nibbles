import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fingerprint } from "../../contracts/src";
import { openVault, restoreBackup } from "./vault";

let home: string, root: string;
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(import.meta.dir, ".vault-")));
  root = join(home, "state");
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

test("one active handle owns all writes through close", () => {
  const vault = openVault(root);
  const ref = vault.write({ job: 1 });
  try {
    expect(vault.root).toBe(root);
    expect(() => openVault(root)).toThrow(/^Vault already in use$/);
  } finally {
    vault.close();
    vault.close();
  }
  const next = openVault(root);
  try {
    expect(next.read(ref)).toEqual({ job: 1 });
    for (const op of [
      () => vault.read(ref),
      () => vault.write(null),
      () => vault.backup(),
    ])
      expect(op).toThrow(/^Vault closed$/);
  } finally {
    next.close();
  }
});

const initial =
  "CREATE TABLE jobs(id INTEGER PRIMARY KEY); INSERT INTO jobs VALUES(7);";
const change = "UPDATE jobs SET id = id + 1;";
test("failed backup releases ownership without applying pending migrations", () => {
  openVault(root, [initial]).close();
  expect(() =>
    openVault(root, [initial, change], {
      boundary: () => {
        throw Error("private");
      },
    }),
  ).toThrow(/^Vault backup failed$/);
  const old = openVault(root, [initial]);
  try {
    expect(old.db.query("SELECT id FROM jobs").values()).toEqual([[7]]);
  } finally {
    old.close();
  }
});

test("upgrades save the exact prior schema and evidence once", () => {
  const original = openVault(root, [initial]);
  const ref = original.write({ ready: true });
  original.close();
  const upgraded = openVault(root, [initial, change]);
  try {
    expect(upgraded.db.query("SELECT id FROM jobs").values()).toEqual([[8]]);
    expect(upgraded.read(ref)).toEqual({ ready: true });
  } finally {
    upgraded.close();
  }
  openVault(root, [initial, change]).close();
  const backups = join(root, "backups");
  const names = readdirSync(backups);
  expect(names).toHaveLength(1);
  const destination = join(home, "copy", "state");
  restoreBackup(join(backups, names[0]), destination);
  const previous = openVault(destination, [initial]);
  try {
    expect(previous.db.query("SELECT id FROM jobs").values()).toEqual([[7]]);
    expect(previous.read(ref)).toEqual({ ready: true });
  } finally {
    previous.close();
  }
});

test("broken referenced evidence blocks further writes and releases the owner", () => {
  const vault = openVault(root);
  const ref = vault.write({ value: 5 });
  vault.close();
  writeFileSync(join(root, "artifacts", ref + ".json"), "changed");
  for (let i = 0; i < 2; i++)
    expect(() => openVault(root)).toThrow(/^Invalid artifact store$/);
});

test.each([
  "before-artifact-flush",
  "after-artifact-flush",
  "before-backup",
  "after-backup",
])(
  "SIGKILL at %s keeps previously committed evidence and permits an idempotent restart",
  (point) => {
    const vault = openVault(root);
    const prior = vault.write("finished");
    vault.close();
    const script = `import { openVault } from ${JSON.stringify(import.meta.resolve("./vault"))};
    const vault=openVault(${JSON.stringify(root)},[],{boundary(at) {
      if(at===${JSON.stringify(point)}) process.kill(process.pid,"SIGKILL");
    }});
    vault.write("next");
    vault.backup();`;
    const child = Bun.spawnSync(
      [process.execPath, "--no-env-file", "-e", script],
      { env: {}, timeout: 5000, stderr: "inherit" },
    );
    expect(child.signalCode).toBe("SIGKILL");
    const recovered = openVault(root);
    try {
      expect(recovered.read(prior)).toBe("finished");
      const ref = fingerprint("next");
      if (point.endsWith("flush"))
        expect(() => recovered.read(ref)).toThrow(/^Invalid artifact$/);
      else expect(recovered.read(ref)).toBe("next");
      expect(existsSync(join(root, "backups"))).toBe(point === "after-backup");
      expect(recovered.write("next")).toBe(ref);
      expect(
        recovered.db.query("SELECT COUNT(*) FROM artifacts").values(),
      ).toEqual([[2]]);
      expect(recovered.read(ref)).toBe("next");
    } finally {
      recovered.close();
    }
  },
);
