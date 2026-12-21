import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { Ledger, ledgerSql, LeaseLostError, type Claim } from "./index";

const shiftId = "shift-A";
const limits = { requests: 2, tokens: 1_000, prs: 1 };
const now = 1_796_400_000_000;
const work = {
  shiftId,
  jobId: "isWithinInterval.scan",
  digest: "source-v1",
  now,
  deadline: now + 180_000,
};

function setup(db: Database) {
  db.exec("PRAGMA foreign_keys=ON");
  db.exec(ledgerSql);
  const ledger = new Ledger(db);
  ledger.configure(shiftId, limits);
  return ledger;
}
function claim(ledger: Ledger, job = work): Claim {
  const result = ledger.begin(job);
  if (result.kind !== "claimed") throw Error("Expected new claim");
  return result.claim;
}

test("configure is immutable per shift and works inside a larger transaction", () => {
  using db = new Database(":memory:", { strict: true });
  const ledger = setup(db);
  db.exec(ledgerSql);
  ledger.configure(shiftId, { ...limits });
  for (const changes of [{ requests: 1 }, { tokens: 0 }, { prs: 0 }]) {
    expect(() =>
      ledger.configure(shiftId, { ...limits, ...changes }),
    ).toThrow();
  }
  for (const count of [-1, NaN, 1.25, Number.MAX_SAFE_INTEGER + 1]) {
    expect(() =>
      ledger.configure("other", { ...limits, tokens: count }),
    ).toThrow();
  }
  expect(() => ledger.begin({ ...work, shiftId: "other" })).toThrow();
  const outer = db.transaction(() => {
    ledger.configure("other", { requests: 0, tokens: 0, prs: 0 });
    claim(ledger, { ...work, shiftId: "other" });
    throw Error("event append failed");
  });
  expect(() => outer.immediate()).toThrow("event append failed");
  expect(() => ledger.begin({ ...work, shiftId: "other" })).toThrow();
});

test("fences mismatched completions, accepts renewable leases and returns cached results after deadline", () => {
  using db = new Database(":memory:");
  const ledger = setup(db);
  const first = claim(ledger);
  expect(first.attempt).toBe(1);
  expect(ledger.ref(shiftId, work.jobId)).toBeUndefined();
  expect(ledger.begin(work)).toEqual({ kind: "busy" });
  expect(() => ledger.begin({ ...work, digest: "changed" })).toThrow();
  expect(() =>
    ledger.begin({ ...work, deadline: work.deadline + 1 }),
  ).toThrow();
  expect(ledger.heartbeat(first, now + 29_000)).toBe(true);
  expect(ledger.heartbeat(first, now + 28_999)).toBe(false);
  for (const changed of [
    { jobId: "other" },
    { shiftId: "other" },
    { generation: first.generation + 1 },
    { attempt: first.attempt + 1 },
  ]) {
    const mismatch = { ...first, ...changed };
    expect(ledger.heartbeat(mismatch, now + 30_000)).toBe(false);
    expect(() => ledger.fail(mismatch, now + 30_000)).toThrow();
    expect(() => ledger.finish(mismatch, now + 30_000, "stale")).toThrow();
  }
  ledger.finish(first, now + 58_999, "artifact");
  expect(ledger.ref(shiftId, work.jobId)).toBe("artifact");
  expect(ledger.begin({ ...work, now: work.deadline })).toEqual({
    kind: "cached",
    ref: "artifact",
  });
  expect(() => ledger.begin({ ...work, digest: "other" })).toThrow();
  expect(ledger.heartbeat(first, now + 59_000)).toBe(false);
  expect(() => ledger.fail(first, now + 59_000)).toThrow();
  expect(() => ledger.finish(first, now + 59_000, "artifact")).toThrow();
});

test("expires at the earlier of 30 seconds and the absolute deadline", () => {
  using db = new Database(":memory:");
  const ledger = setup(db);
  const short = { ...work, deadline: now + 250 };
  const first = claim(ledger, short);
  expect(ledger.heartbeat(first, now + 240)).toBe(true);
  expect(ledger.heartbeat(first, now + 250)).toBe(false);
  expect(() => ledger.finish(first, now + 250, "late")).toThrow();
  expect(ledger.begin({ ...short, now: short.deadline })).toEqual({
    kind: "expired",
  });
  const second = claim(ledger, { ...work, jobId: "other" });
  expect(() => ledger.fail(second, now + 30_000)).toThrow(LeaseLostError);
  expect(() => ledger.finish(second, now + 30_000, "late")).toThrow(
    LeaseLostError,
  );
  expect(
    ledger.begin({ ...work, jobId: "unstarted", now: work.deadline }),
  ).toEqual({ kind: "expired" });
});

test("failed or expired ordinary work can be reclaimed at most twice", () => {
  using db = new Database(":memory:", { safeIntegers: true });
  const ledger = setup(db);
  const first = claim(ledger);
  const second = claim(ledger, { ...work, now: now + 30_000 });
  expect(second.generation).toBeGreaterThan(first.generation);
  expect(second.attempt).toBe(2);
  expect(() => ledger.finish(first, now + 30_001, "late")).toThrow();
  ledger.fail(second, now + 31_000);
  const third = claim(ledger, { ...work, now: now + 32_000 });
  expect(third.generation).toBeGreaterThan(second.generation);
  expect(third.attempt).toBe(3);
  ledger.fail(third, now + 33_000);
  expect(ledger.begin({ ...work, now: now + 34_000 })).toEqual({
    kind: "exhausted",
  });
});

test("restart fences only the requested shift, including active nonexpired claims", () => {
  using db = new Database(":memory:");
  const ledger = setup(db);
  const first = claim(ledger);
  ledger.configure("B", limits);
  const other = claim(ledger, { ...work, shiftId: "B" });
  const owner = new Ledger(db);
  expect(owner.recover(shiftId, now + 10)).toBe(1);
  expect(owner.recover(shiftId, now + 20)).toBe(0);
  const retry = claim(owner, { ...work, now: now + 25 });
  expect(ledger.heartbeat(first, now + 30)).toBe(false);
  expect(() => ledger.finish(first, now + 30, "late")).toThrow();
  expect(() =>
    ledger.finish({ ...other, shiftId }, now + 30, "wrong shift"),
  ).toThrow();
  owner.finish(retry, now + 40, "new");
  owner.finish(other, now + 50, "other");
  expect(ledger.ref("B", work.jobId)).toBe("other");
  expect(ledger.ref(shiftId, work.jobId)).toBe("new");
});

test("rejects malformed identifiers, references and times before storing anything", () => {
  using db = new Database(":memory:");
  const ledger = setup(db);
  const unpaired = [0xd800, 0xdc00].map((unit) => String.fromCharCode(unit));
  for (const bad of ["", " ", "\0", "x\ny", ...unpaired]) {
    expect(() => ledger.begin({ ...work, jobId: bad })).toThrow();
    expect(() => ledger.begin({ ...work, digest: bad })).toThrow();
  }
  for (const time of [-1, NaN, Infinity, 0.1, Number.MAX_SAFE_INTEGER + 1]) {
    expect(() => ledger.begin({ ...work, now: time })).toThrow();
    expect(() => ledger.begin({ ...work, deadline: time })).toThrow();
    expect(() => ledger.recover(shiftId, time)).toThrow();
  }
  const first = claim(ledger);
  expect(() => ledger.finish(first, now, "")).toThrow();
  expect(ledger.begin(work)).toEqual({ kind: "busy" });
});
