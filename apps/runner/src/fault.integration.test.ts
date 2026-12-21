import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fingerprint, trialPlan } from "../../../packages/contracts/src";
import { Queue } from "../../../packages/storage/src/shifts/queue";
import { openVault, restoreBackup } from "../../../packages/storage/src/vault";
import { fixture } from "./fixtures/fault";
import { migrations } from "./scope";

let home: string, seed: string, id: string, reference: string;
const full = ["planner", "scan", "investigator", "engineer"];
const charges = {
  requests: 3,
  tokens: 50,
  reservedRequests: 0,
  reservedTokens: 0,
  unknown: 0,
};

function copy() {
  const dir = join(home, crypto.randomUUID());
  restoreBackup(seed, dir);
  return dir;
}

beforeAll(async () => {
  home = mkdtempSync(join(import.meta.dir, ".fault-"));
  const vault = openVault(join(home, "seed"), migrations);
  try {
    id = new Queue(vault.db).start(
      "demo",
      trialPlan("isWithinInterval"),
      Date.now(),
    ).shiftId;
    seed = vault.backup();
  } finally {
    vault.close();
  }
  const control = fixture(copy());
  try {
    const study = await control.run(control.prepare());
    expect(study?.finding?.proof.verdict).toBe("verified");
    expect(control.calls).toEqual(full);
    expect(control.queue.ledger.totals(id)).toMatchObject(charges);
    reference = fingerprint(study);
  } finally {
    control.vault.close();
  }
});
afterAll(() => rmSync(home, { recursive: true, force: true }));

function killAt(root: string, body: string) {
  const script = `
    import { writeSync } from "node:fs";
    import { fixture } from ${JSON.stringify(import.meta.resolve("./fixtures/fault"))};
    const root = ${JSON.stringify(root)};
    function stop(calls) {
      writeSync(1, JSON.stringify(calls));
      process.kill(process.pid, "SIGKILL");
    }
    ${body}`;
  const child = Bun.spawnSync(
    [process.execPath, "--no-env-file", "--no-install", "-e", script],
    { env: {}, timeout: 4000, stderr: "inherit" },
  );
  expect(child.signalCode).toBe("SIGKILL");
  return JSON.parse(child.stdout.toString());
}

function interrupt(point: string, stage: string) {
  const root = copy();
  const calls = killAt(
    root,
    `
    const child = fixture(root, (at, calls) => {
      if (at === ${JSON.stringify(point)} && calls.at(-1) === ${JSON.stringify(stage)})
        stop(calls);
    });
    await child.run(child.prepare());`,
  );
  expect(calls).toEqual(full.slice(0, full.indexOf(stage) + 1));
  return fixture(root);
}

test("SIGKILL after a failed engineer fork check resumes without repeating earlier charges", async () => {
  const root = copy();
  const prior = killAt(
    root,
    `
    const child = fixture(root);
    const work = child.prepare();
    let checks = 0;
    try {
      await child.run(work, undefined, async () => {
        if (++checks === 3) throw Error("Fork unavailable");
      });
    } catch (error) {
      if (work.failure !== "preflight") throw error;
      stop(child.calls);
    }`,
  );
  expect(prior).toEqual(full.slice(0, 3));
  const { queue, vault, prepare, run, calls } = fixture(root);
  try {
    expect(queue.get(id).state).toBe("running");
    expect(queue.ledger.totals(id)).toMatchObject({
      ...charges,
      requests: 2,
      tokens: 14,
    });
    expect(queue.ledger.intent(id, "0.engineer")).toBeUndefined();
    const journal = vault.db.query(
      "SELECT status FROM omega_journal WHERE node='engineer'",
    );
    expect(journal.values()).toEqual([["started"]]);
    expect(queue.restart(Date.now())).toMatchObject({
      shiftId: id,
      state: "recovering",
    });
    const work = prepare();
    let checks = 0;
    const study = await run(work, undefined, async () => {
      checks++;
    });
    expect(checks).toBe(1);
    expect(calls).toEqual(["engineer"]);
    expect(journal.values()).toEqual([["succeeded"]]);
    expect(fingerprint(study)).toBe(reference);
    expect(work.ref("publish")).toBe(reference);
    expect(queue.ledger.totals(id)).toMatchObject(charges);
  } finally {
    vault.close();
  }
});

test.each([
  ["before-artifact-flush", false],
  ["after-artifact-flush", false],
  ["before-result", false],
  ["after-result", true],
  ["before-checkpoint", true],
  ["after-checkpoint", true],
] as const)(
  "scan interrupted at %s restores the same study with no repeated charge",
  async (point, committed) => {
    const { queue, vault, prepare, run, calls } = interrupt(point, "scan");
    try {
      const planner = queue.ledger.ref(id, "0.planner");
      expect(planner).toBeDefined();
      const scan = queue.ledger.ref(id, "0.scan") ?? null;
      expect(Boolean(scan)).toBe(committed);
      expect(queue.ledger.totals(id)).toMatchObject({ requests: 1, tokens: 7 });
      const latest = vault.db.query(
        "SELECT json_extract(refs, '$.scan') FROM omega_checkpoints ORDER BY seq DESC LIMIT 1",
      );
      expect(latest.values()).toEqual([
        [point === "after-checkpoint" ? scan : null],
      ]);
      const journal = vault.db.query(
        "SELECT status FROM omega_journal WHERE node='scan'",
      );
      expect(journal.values()).toEqual([
        [point.endsWith("checkpoint") ? "succeeded" : "started"],
      ]);
      expect(queue.restart(Date.now())).toMatchObject({
        shiftId: id,
        state: "recovering",
      });
      const work = prepare();
      const study = await run(work);
      expect(journal.values()).toEqual([["succeeded"]]);
      expect(fingerprint(study)).toBe(reference);
      expect(work.ref("publish")).toBe(reference);
      expect(work.ref("planner")).toBe(planner);
      expect(calls).toEqual(full.slice(committed ? 2 : 1));
      expect(queue.ledger.totals(id)).toMatchObject(charges);
      const events = queue.events(id);
      for (const jobId of ["0.planner", "0.scan", "0.publish"])
        expect(
          events.filter((e) => e.jobId === jobId && e.outcome === "succeeded"),
        ).toHaveLength(1);
      queue.settle(work.lease, Date.now(), { ref: reference });
      expect(queue.results(id)).toEqual([
        expect.objectContaining({ slot: 0, ref: reference }),
      ]);
    } finally {
      vault.close();
    }
  },
);

test.each(["after-artifact-flush", "before-result"])(
  "a planner killed at %s stays reserved without redispatch",
  async (point) => {
    const { queue, vault, prepare, run, calls } = interrupt(point, "planner");
    try {
      const cost = {
        requests: 0,
        tokens: 0,
        reservedRequests: 1,
        reservedTokens: 8192,
      };
      expect(queue.ledger.totals(id)).toMatchObject({ ...cost, unknown: 0 });
      queue.restart(Date.now());
      const held = { ...cost, unknown: 1 };
      expect(queue.ledger.totals(id)).toMatchObject(held);
      const work = prepare();
      await expect(run(work)).rejects.toThrow();
      expect(work.failure).toBe("held");
      expect(work.ref("planner")).toBeUndefined();
      expect(work.ref("scan")).toBeUndefined();
      expect(calls).toEqual([]);
      expect(queue.ledger.totals(id)).toMatchObject(held);
    } finally {
      vault.close();
    }
  },
);

test("a committed planner response survives a missing Omega checkpoint", async () => {
  const { queue, vault, prepare, run, calls } = interrupt(
    "after-result",
    "planner",
  );
  try {
    const ref = queue.ledger.ref(id, "0.planner");
    expect(ref).toBeDefined();
    expect(queue.ledger.totals(id)).toMatchObject({
      requests: 1,
      tokens: 7,
      unknown: 0,
    });
    queue.restart(Date.now());
    const study = await run(prepare());
    expect(fingerprint(study)).toBe(reference);
    expect(calls).toEqual(full.slice(1));
    expect(queue.ledger.totals(id)).toMatchObject(charges);
    expect(queue.events(id)).toContainEqual(
      expect.objectContaining({
        jobId: "0.planner",
        outcome: "skipped",
        resultRef: ref,
      }),
    );
  } finally {
    vault.close();
  }
});
