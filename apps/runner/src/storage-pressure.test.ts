import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fingerprint, trialPlan } from "../../../packages/contracts/src";
import { ledgerSql } from "../../../packages/storage/src/ledger";
import { Queue, resultSql } from "../../../packages/storage/src/shifts/queue";
import { shiftSql } from "../../../packages/storage/src/shifts/registry";
import { openVault } from "../../../packages/storage/src/vault";
import { Work } from "./work";

const migrations = [
  shiftSql,
  ledgerSql,
  resultSql,
  "CREATE TABLE pressure (payload BLOB NOT NULL) STRICT",
];
const planner = {
  role: "planner",
  key: "planner",
  charge: "meta",
  input: {},
  summary: "Choose focus",
} as const;

test("SQLITE_FULL rolls back a charged result and holds the reservation after reopen", async () => {
  const dir = mkdtempSync(join(import.meta.dir, ".storage-pressure-"));
  let vault = openVault(dir, migrations);
  try {
    const { db } = vault;
    const queue = new Queue(db);
    const { shiftId } = queue.start("start", trialPlan("isLeapYear"), 1000);
    const lease = queue.move(shiftId, "prepared", 1010);
    const output = { content: "calendar", usage: { totalTokens: 51 } };
    let calls = 0;
    const invoke = async () => {
      calls++;
      return output;
    };

    let fault: unknown;
    const work = new Work(queue, vault, lease, {
      now: () => 1020,
      boundary(at, key) {
        if (at !== "before-result" || key !== planner.key) return;
        expect(db.inTransaction).toBeTrue();
        expect(queue.status(shiftId)?.latest).toMatchObject({
          outcome: "succeeded",
          resultRef: fingerprint(output),
        });
        // Pin this connection to its current allocation only at the commit boundary.
        const pages = db.query("PRAGMA page_count").values()[0][0];
        expect(db.query(`PRAGMA max_page_count=${pages}`).values()).toEqual([
          [pages],
        ]);
        try {
          db.run("INSERT INTO pressure VALUES (zeroblob(131072))");
        } catch (error) {
          fault = error;
          throw error;
        }
      },
    });
    const scan = {
      role: "investigator",
      key: "scan",
      summary: "Scan",
      input: {},
    } as const;
    await work.perform(scan, async () => "prior evidence");
    await expect(work.perform(planner, invoke)).rejects.toThrow("Job storage");
    expect(fault).toMatchObject({ code: "SQLITE_FULL", errno: 13 });
    expect(work.failure).toBe("storage");
    expect(db.inTransaction).toBeFalse();
    const reserved = {
      requests: 0,
      tokens: 0,
      reservedRequests: 1,
      reservedTokens: 8192,
    };
    expect(queue.status(shiftId)).toMatchObject({
      activeJob: "0.planner",
      latest: { kind: "step", outcome: "started" },
      totals: reserved,
    });
    expect(work.ref(planner.key)).toBeUndefined();

    vault.close();
    vault = openVault(dir, migrations);
    const restored = new Queue(vault.db);
    expect(restored.restart(1030)?.shiftId).toBe(shiftId);
    const next = new Work(
      restored,
      vault,
      restored.move(shiftId, "prepared", 1040),
      { now: () => 1050 },
    );
    expect(await next.perform(scan, async () => "unexpected retry")).toBe(
      "prior evidence",
    );
    await expect(next.perform(planner, invoke)).rejects.toThrow("Job held");
    expect(calls).toBe(1);
    expect(next.ref(planner.key)).toBeUndefined();
    expect(restored.status(shiftId)).toMatchObject({
      activeJob: null,
      accepted: 0,
      totals: { ...reserved, unknown: 1 },
    });
    expect(restored.results(shiftId)).toBeEmpty();
    expect(
      restored
        .events(shiftId)
        .filter((event) => event.jobId === "0.planner")
        .map((event) => event.outcome),
    ).toEqual(["started"]);
  } finally {
    vault.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
