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

test.if(process.platform === "linux")(
  "ENOSPC during the manifest write cannot publish or replace a backup",
  () => {
    const vault = openVault(root);
    const saved = vault.write("saved");
    const prior = vault.backup();
    const later = vault.write("later");
    vault.close();

    // Isolate the write fault from every other test and scope it to the staged manifest.
    const script = `
      import { mock } from "bun:test";
      import fs from "node:fs";
      import { basename, dirname, join } from "node:path";
      const root = process.env.TEST_ROOT;
      const original = { ...fs };
      let fault;
      function manifest(fd) {
        if (typeof fd !== "number") return false;
        const file = original.readlinkSync("/proc/self/fd/" + fd);
        return dirname(dirname(file)) === join(root, "backups")
          && basename(dirname(file)).startsWith(".stage-")
          && basename(file).startsWith(".part-");
      }
      function checkFull(stat) {
        // Linux /dev/full is character device 1:7. Never create or truncate it.
        if (!stat.isCharacterDevice() || stat.rdev !== 0x107)
          throw Error("Expected Linux full device");
      }
      mock.module("node:fs", () => ({
        ...original,
        writeFileSync(fd, bytes, ...options) {
          if (!manifest(fd)) return original.writeFileSync(fd, bytes, ...options);
          original.writeFileSync(fd, bytes.slice(0, 1));
          const { O_WRONLY, O_NOFOLLOW, O_NONBLOCK } = original.constants;
          checkFull(original.lstatSync("/dev/full"));
          const full = original.openSync("/dev/full", O_WRONLY | O_NOFOLLOW | O_NONBLOCK);
          try {
            checkFull(original.fstatSync(full));
            original.writeFileSync(full, bytes.slice(1, 2));
          } catch (error) {
            fault = { code: error.code, errno: error.errno, prefix: original.fstatSync(fd).size };
            throw error;
          } finally {
            original.closeSync(full);
          }
        }
      }));
      const { openVault } = await import("./vault.ts");
      const vault = openVault(root);
      let message;
      try { vault.backup(); }
      catch (error) { message = error.message; }
      finally { vault.close(); }
      console.log(JSON.stringify({ fault, message }));`;
    const child = Bun.spawnSync(
      [process.execPath, "--no-env-file", "-e", script],
      {
        env: { TEST_ROOT: root },
        cwd: import.meta.dir,
        timeout: 5000,
        stderr: "inherit",
      },
    );
    expect(child.exitCode).toBe(0);
    expect(JSON.parse(child.stdout.toString())).toEqual({
      fault: { code: "ENOSPC", errno: -28, prefix: 1 },
      message: "Vault backup failed",
    });

    const backups = join(root, "backups");
    const entries = readdirSync(backups);
    expect(
      entries
        .filter((name) => !name.startsWith("."))
        .map((name) => join(backups, name)),
    ).toEqual([prior]);
    for (const stage of entries.filter((name) => name.startsWith(".stage-"))) {
      expect(() =>
        restoreBackup(join(backups, stage), join(home, "invalid")),
      ).toThrow(/^Invalid vault backup$/);
      expect(existsSync(join(home, "invalid"))).toBeFalse();
    }
    const recovered = openVault(root);
    const retry = recovered.backup();
    recovered.close();
    for (const [name, src] of [
      ["old", prior],
      ["new", retry],
    ]) {
      const destination = join(home, name);
      restoreBackup(src, destination);
      const restored = openVault(destination);
      try {
        expect(restored.read(saved)).toBe("saved");
        if (name === "new") expect(restored.read(later)).toBe("later");
        else expect(() => restored.read(later)).toThrow(/^Invalid artifact$/);
      } finally {
        restored.close();
      }
    }
  },
);
