import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  statSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  digest,
  fingerprint,
  target,
  trialPlan,
} from "../../../packages/contracts/src";
import {
  databaseName,
  inspectDatabase,
} from "../../../packages/storage/src/database";
import { Control } from "../../../packages/storage/src/shifts/control";
import { Registry } from "../../../packages/storage/src/shifts/registry";
import { openVault, type Vault } from "../../../packages/storage/src/vault";
import { migrations } from "../../runner/src/scope";
import { openRunner } from "../../runner/src/service";
import { reconcile } from "./reconcile";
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
  expect(plain.errors.join(" ")).toContain("project-*");
  expect(plain.out[0]).toStartWith(join(state, "backups") + "/");
  expect(existsSync(join(plain.out[0], "manifest.json"))).toBe(true);
  const json = await run("--json", "backup");
  expect(json.code).toBe(0);
  expect(json.errors).toEqual([]);
  expect(json.out).toHaveLength(1);
  expect(JSON.parse(json.out[0]).repositoryRunsIncluded).toBe(false);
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

function stopped(v: Vault, plan = trialPlan("isWithinInterval")) {
  const r = new Control(v.db);
  const { shiftId, revision } = r.start("trial", plan, 1000);
  r.act("stop", shiftId, "end", revision, 1001);
  r.move(shiftId, "finish", 1002);
  return shiftId;
}

test("restore a verified snapshot into a new private offline home, including history and artifacts", async () => {
  const { ref, id } = withVault((v) => ({
    ref: v.write({ note: "private body" }),
    id: stopped(v),
  }));
  const snapshot = (await run("backup")).out[0];
  const dest = join(root, "new location");
  const result = await run("restore", snapshot, dest, "--json");
  expect(result).toEqual({
    code: 0,
    out: [JSON.stringify({ restored: dest, runnerStarted: false })],
    errors: [],
  });
  expect(readdirSync(dest)).toEqual(["state"]);
  const restored = join(dest, "state");
  for (const path of [dest, restored])
    expect(statSync(path).mode & 0o7777).toBe(0o700);
  const v = openVault(restored, migrations);
  try {
    expect(v.read(ref)).toEqual({ note: "private body" });
    const r = new Registry(v.db);
    expect(r.active()).toBeNull();
    expect(r.get(id).state).toBe("partial");
    expect(r.events(id)).toHaveLength(3);
  } finally {
    v.close();
  }
  const second = join(root, "second");
  const plain = await run("restore", snapshot, second);
  expect(plain.code).toBe(0);
  expect(plain.out).toEqual([second]);
  expect(plain.errors.join(" ")).toMatch(/runner.*stopped/i);
  expect(snapshotHelp.join(" ")).toContain("restore");
});

test.each(["active", "reserved", "held"])(
  "unfinished work (%s) cannot become an operational home",
  async (problem) => {
    const snapshot = withVault((v) => {
      const r = new Registry(v.db);
      if (problem === "active") {
        r.start("trial", trialPlan("isLeapYear"), 1000);
      } else {
        const shiftId = stopped(v);
        const job = r.ledger.begin({
          shiftId,
          jobId: "draft",
          digest: "request",
          charge: "push",
          now: 1003,
          deadline: 3000,
        });
        if (job.kind !== "claimed") throw Error("Expected pending operation");
        if (problem === "held") r.ledger.fail(job.claim, 1004);
      }
      return v.backup();
    });
    const dest = join(root, "private-destination");
    const result = await run("restore", snapshot, dest, "--json");
    expect(result.code).toBe(1);
    expect(JSON.parse(result.out[0]).error).toMatch(/unfinished/i);
    expect(JSON.stringify(result)).not.toContain(root);
    expect(readdirSync(root)).toEqual(["my private home"]);
  },
);

test("bad manifests, changed evidence and incompatible schemas leave no destination", async () => {
  const malformed = withVault((v) => v.backup());
  writeFileSync(join(malformed, "manifest.json"), "private raw data");
  const damaged = withVault((v) => {
    const ref = v.write({ x: 2 });
    const backup = v.backup();
    writeFileSync(join(backup, "artifacts", ref + ".json"), "private evidence");
    return backup;
  });
  const old = openVault(join(root, "older"), []);
  const incompatible = old.backup();
  old.close();
  for (const dir of [malformed, damaged, incompatible]) {
    const result = await run("restore", dir, join(root, "target"));
    expect(result.code).toBe(1);
    expect(result.out).toEqual([]);
    expect(result.errors.join(" ")).toMatch(/restore/i);
    expect(result.errors.join(" ")).not.toContain(root);
    expect(result.errors.join(" ")).not.toContain("private");
    expect(readdirSync(root).sort()).toEqual(["my private home", "older"]);
  }
});

test("never replace a destination or write into a snapshot, the source vault, or an alias", async () => {
  const snapshot = withVault((v) => v.backup());
  const empty = join(root, "empty");
  const file = join(root, "file");
  const linked = join(root, "alias");
  const broken = join(root, "dangling");
  mkdirSync(empty);
  writeFileSync(file, "precious");
  symlinkSync(empty, linked);
  symlinkSync(join(root, "missing"), broken);
  const entries = readdirSync(root);
  for (const dest of [
    home,
    empty,
    file,
    linked,
    broken,
    join(linked, "child"),
    join(snapshot, "child"),
    join(state, "child"),
    join(home, "child"),
    join(root, "missing", "child"),
    root + "/empty/../other",
    root + "/bad\nname",
    root + "/bad\u0000name",
    "../../elsewhere",
    "relative",
    "/",
  ]) {
    const result = await run("restore", snapshot, dest, "--json");
    expect(result.code).toBe(1);
    expect(JSON.stringify(result)).not.toContain(root);
  }
  expect((await run("restore", "relative", join(root, "other"))).code).toBe(1);
  expect(readdirSync(root)).toEqual(entries);
  expect(readdirSync(empty)).toEqual([]);
  expect(await Bun.file(file).text()).toBe("precious");
  expect(readdirSync(home)).toEqual(["state"]);
});

test("a failed shift with unresolved cleanup cannot be moved away from its owner", async () => {
  withVault((v) => {
    const c = new Control(v.db);
    const { shiftId: id } = c.start("a", trialPlan("isLeapYear"), 1000);
    c.move(id, "worker", 1050);
    c.move(id, "finish", 1060, true);
    v.db.query("INSERT INTO shift_cleanup(shiftId) VALUES(?)").run(id);
  });
  const result = await run("backup", "--json");
  expect(JSON.parse(result.out[0]).restorable).toBeFalse();
  const dest = join(root, "other");
  expect(
    (await run("restore", JSON.parse(result.out[0]).snapshot, dest)).code,
  ).toBe(1);
  expect(existsSync(dest)).toBeFalse();
});

function schemaVersion(directory: string) {
  const db = new Database(join(directory, databaseName), { readonly: true });
  try {
    return db.query("PRAGMA user_version").values()[0][0];
  } finally {
    db.close();
  }
}

test("a fork plan archive rejects the original reader before publishing a home", async () => {
  const id = withVault(stopped);
  const snapshot = (await run("backup")).out[0];
  using db = new Database(join(snapshot, databaseName), { readonly: true });
  expect(() => inspectDatabase(db, migrations.slice(0, 13))).toThrow(
    "Incompatible vault schema",
  );
  expect(inspectDatabase(db, migrations)).toBe(migrations.length);
  expect(withVault((v) => new Registry(v.db).get(id).state)).toBe("partial");
});

test("a paused original plan stays readable by its owner until explicitly finished", async () => {
  const legacy = migrations.slice(0, 13);
  const old = openVault(state, legacy);
  const control = new Control(old.db);
  const plan = trialPlan("isLeapYear");
  const { shiftId } = control.start("old", plan, 1000);
  const original = { ...plan, target };
  old.db
    .query("UPDATE shifts SET plan=?,digest=? WHERE shiftId=?")
    .run(JSON.stringify(original), fingerprint(original), shiftId);
  control.act("pause", shiftId, "pause", 1, 1001);
  const paused = control.move(shiftId, "boundary", 1002);
  const events = control.events(shiftId);
  old.close();
  const result = await run("backup", "--json");
  expect(result.code).toBe(1);
  expect(JSON.parse(result.out[0]).error).toMatch(/original runner/i);
  await expect(
    openRunner(home, {
      reap: async () => 0,
      prepare: async () => {
        throw Error("Unexpected work");
      },
      save: async () => {},
    }),
  ).rejects.toThrow(/original runner/i);
  const diagnostics: string[] = [];
  const io = {
    dataRoot: home,
    signal: new AbortController().signal,
    progress: (message: string) => diagnostics.push(message),
    out: (message: string) => diagnostics.push(message),
  };
  expect(
    await reconcile(["reconcile", shiftId], io, () => {
      throw Error("Unexpected GitHub access");
    }),
  ).toBe(1);
  expect(diagnostics.join(" ")).toMatch(/original runner/i);
  expect(existsSync(join(home, "runner.json"))).toBeFalse();
  expect(existsSync(join(state, "backups"))).toBeFalse();
  expect(schemaVersion(state)).toBe(13);
  const previous = openVault(state, legacy);
  const owner = new Control(previous.db);
  expect(owner.get(shiftId)).toEqual(paused);
  expect(owner.events(shiftId)).toEqual(events);
  owner.act("stop", shiftId, "end", paused.revision, 1003);
  const done = owner.move(shiftId, "finish", 1004);
  previous.close();
  expect((await run("backup")).code).toBe(0);
  expect(schemaVersion(state)).toBe(migrations.length);
  expect(withVault((v) => new Registry(v.db).get(shiftId))).toEqual(done);
  expect(() => openVault(state, legacy)).toThrow("Incompatible vault schema");
});

test("a scan-enabled snapshot cannot resume under a reader without the hold policy", async () => {
  const id = withVault((v) =>
    stopped(v, {
      ...trialPlan("isWithinInterval"),
      mode: "shift",
      onUncertainModel: "scan",
    }),
  );
  const snapshot = (await run("backup")).out[0];
  using db = new Database(join(snapshot, databaseName), { readonly: true });
  expect(() => inspectDatabase(db, migrations.slice(0, 14))).toThrow(
    "Incompatible vault schema",
  );
  expect(new Registry(db).get(id).plan.onUncertainModel).toBe("scan");
});

test("an offline-enabled plan requires the offline marker index and its own reader", async () => {
  expect(digest(migrations[14])).toBe(
    "7277077f63efe6a4ab00cf8e00abb24a880168748f8286be676e275bdd2ea8a9",
  );
  const id = withVault((v) =>
    stopped(v, {
      ...trialPlan("isWithinInterval"),
      mode: "shift",
      onForkUnavailable: "scan",
    }),
  );
  const snapshot = (await run("backup")).out[0];
  using db = new Database(join(snapshot, databaseName), { readonly: true });
  expect(() => inspectDatabase(db, migrations.slice(0, 15))).toThrow(
    "Incompatible vault schema",
  );
  expect(new Registry(db).get(id).plan.onForkUnavailable).toBe("scan");
  expect(
    db
      .query("SELECT sql FROM sqlite_schema WHERE name='uncertain_by_shift'")
      .values()[0][0],
  ).toContain("'offline'");
});

test.each([4, 5, 6, 7, 8, 13, 14, 15])(
  "a closed runner snapshot from schema %d upgrades only in the staging copy",
  async (version) => {
    const old = openVault(state, migrations.slice(0, version));
    const id = stopped(old);
    const backup = old.backup();
    old.close();
    const dest = join(root, "next-home");
    expect((await run("restore", backup, dest)).code).toBe(0);
    const restoredPath = join(dest, "state");
    expect(schemaVersion(restoredPath)).toBe(migrations.length);
    expect(schemaVersion(backup)).toBe(version);
    expect(schemaVersion(state)).toBe(version);
    const restored = openVault(restoredPath, migrations);
    try {
      expect(new Registry(restored.db).get(id).shiftId).toBe(id);
    } finally {
      restored.close();
    }
  },
);

test.each(["meta", "tirion"] as const)(
  "preserve a closed %s reservation without losing later history or allowing a retry",
  async (charge) => {
    const { id, next, ref } = withVault((v) => {
      const control = new Control(v.db);
      const { shiftId: id } = control.start(
        "uncertain",
        trialPlan("isAfter"),
        100,
      );
      control.move(id, "prepared", 110);
      const result = control.ledger.begin({
        shiftId: id,
        jobId: "0.model",
        digest: "input",
        deadline: 500,
        charge,
        maxTokens: 1024,
        now: 120,
      });
      if (result.kind !== "claimed") throw Error("Expected claim");
      control.restart(150);
      control.move(id, "budget", 160);
      control.move(id, "finish", 165);
      return { id, next: stopped(v), ref: v.write({ study: "subsequent" }) };
    });
    const data = JSON.parse((await run("backup", "--json")).out[0]);
    expect(data).toMatchObject({ restorable: true, heldModelRequests: 1 });
    const dest = join(root, "new home");
    const result = await run("restore", data.snapshot, dest);
    expect(result.code).toBe(0);
    expect(result.errors.join(" ")).toContain("reserved");
    const copy = openVault(join(dest, "state"), migrations);
    try {
      const r = new Control(copy.db);
      expect(r.restart(2000)).toBeNull();
      expect(r.get(id).state).toBe("failed");
      expect(r.get(next).state).toBe("partial");
      expect(copy.read(ref)).toEqual({ study: "subsequent" });
      expect(r.ledger.totals(id)).toMatchObject({
        unknown: 1,
        reservedRequests: 1,
        reservedTokens: 1024,
        requests: 0,
      });
      expect(
        r.ledger.begin({
          shiftId: id,
          jobId: "0.model",
          digest: "input",
          deadline: 500,
          charge,
          maxTokens: 1024,
          now: 2100,
        }),
      ).toEqual({ kind: "held" });
    } finally {
      copy.close();
    }
  },
);
