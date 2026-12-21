import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ledger, ledgerSql, type Claim } from "./index";

const now = 1_796_400_000_000;
const shiftId = "disk";
const task = {
  shiftId,
  jobId: "scan",
  digest: "d",
  now,
  deadline: now + 50_000,
};
const charge = {
  ...task,
  jobId: "plan",
  charge: "meta",
  maxTokens: 500,
} as const;
function open(path: string) {
  const db = new Database(path, { create: true, strict: true });
  db.exec(
    "PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=50;",
  );
  db.exec(ledgerSql);
  return db;
}

test("a lost writer leaves committed references and interrupted intent, never a half-settled charge", () => {
  const root = mkdtempSync(join(tmpdir(), "nibbles-ledger-"));
  const path = join(root, "ledger.db");
  try {
    const stale = interruptedWriter(path);
    {
      using db = open(path);
      const ledger = new Ledger(db);
      expect(ledger.ref(shiftId, "baseline")).toBe("verified");
      expect(ledger.ref(shiftId, charge.jobId)).toBeUndefined();
      expect(ledger.recover(shiftId, now + 5)).toBe(2);
      expect(ledger.begin({ ...charge, now: now + 10 })).toEqual({
        kind: "held",
      });
      expect(ledger.totals(shiftId)).toMatchObject({
        requests: 0,
        reservedRequests: 1,
        reservedTokens: 500,
        tokens: 0,
        unknown: 1,
      });
      const retry = ledger.begin({ ...task, now: now + 10 });
      if (retry.kind !== "claimed") throw Error("Expected safe retry");
      expect(retry.claim.attempt).toBe(2);
      expect(retry.claim.generation).toBeGreaterThan(stale.generation);
      expect(() => ledger.finish(stale, now + 20, "old")).toThrow();
      ledger.finish(retry.claim, now + 20, "new");
      ledger.reconcile(shiftId, charge.jobId, charge.digest, "confirmed", {
        totalTokens: 31,
      });
    }
    using db = open(path);
    const ledger = new Ledger(db);
    expect(ledger.recover(shiftId, now + 30)).toBe(0);
    expect(ledger.begin({ ...charge, now: now + 30 })).toEqual({
      kind: "cached",
      ref: "confirmed",
    });
    expect(ledger.ref(shiftId, task.jobId)).toBe("new");
    expect(ledger.totals(shiftId)).toMatchObject({
      requests: 1,
      tokens: 31,
      reservedTokens: 0,
      unknown: 0,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function interruptedWriter(path: string): Claim {
  const child = Bun.spawnSync(
    [
      process.execPath,
      "--eval",
      `
    import {Database} from "bun:sqlite";
    import {writeSync} from "node:fs";
    import {Ledger,ledgerSql} from "./index.ts";
    const db=new Database(process.env.LEDGER_FILE,{create:true,strict:true});
    db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;");
    db.exec(ledgerSql);
    const ledger=new Ledger(db);
    const task=${JSON.stringify(task)};
    ledger.configure(task.shiftId,{requests:1,tokens:500,prs:0});
    ledger.finish(ledger.begin({...task,jobId:"baseline"}).claim,task.now,"verified");
    const stale=ledger.begin(task).claim;
    const external=ledger.begin(${JSON.stringify(charge)}).claim;
    db.transaction(()=>{
      ledger.finish(external,task.now+1,"uncommitted",{totalTokens:80});
      writeSync(1,JSON.stringify(stale));
      process.kill(process.pid,"SIGKILL");
    }).immediate();
 `,
    ],
    {
      env: { LEDGER_FILE: path },
      cwd: import.meta.dir,
      stdout: "pipe",
      stderr: "pipe",
      timeout: 5000,
    },
  );
  expect(child.signalCode).toBe("SIGKILL");
  return JSON.parse(child.stdout.toString());
}

test("one connection cannot reserve the final allowance twice across readers", () => {
  const root = mkdtempSync(join(tmpdir(), "nibbles-ledger-"));
  try {
    const path = join(root, "ledger.db");
    using writer = open(path);
    const ledger = new Ledger(writer);
    ledger.configure(shiftId, { requests: 1, tokens: 500, prs: 0 });
    using other = open(path);
    const observer = new Ledger(other);
    writer
      .transaction(() => {
        expect(ledger.begin(charge).kind).toBe("claimed");
        expect(observer.totals(shiftId).reservedRequests).toBe(0);
        expect(() => observer.begin({ ...charge, jobId: "second" })).toThrow();
      })
      .immediate();
    expect(observer.totals(shiftId).reservedRequests).toBe(1);
    expect(observer.begin({ ...charge, jobId: "second" })).toEqual({
      kind: "limited",
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
