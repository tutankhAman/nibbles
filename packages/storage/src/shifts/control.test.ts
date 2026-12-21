import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { trialPlan } from "../../../contracts/src";
import { ledgerSql } from "../ledger";
import { shiftSql } from "./registry";
import { Control } from "./control";
function setup() {
  const db = new Database(":memory:", { strict: true });
  db.exec("PRAGMA foreign_keys=ON;" + ledgerSql + shiftSql);
  const control = new Control(db);
  const { shiftId: id } = control.start("start", trialPlan("getMonth"), 1000);
  return { db, id, c: control };
}
test("commands use expected revision, persist before reply and replay without another intervention", () => {
  const { db, id, c } = setup();
  expect(c.get(id).state).toBe("preparing");
  const started = c.move(id, "prepared", 1010);
  expect(started.revision).toEqual(2);
  expect(c.act("old", id, "pause", 1, 1020).kind).toBe("conflict");
  expect(c.act("bad-order", id, "resume", 2, 1040).kind).toBe("conflict");
  const receipt = c.act("once", id, "pause", 2, 1060);
  expect(receipt).toEqual({
    kind: "accepted",
    state: "pausing",
    revision: 3,
    shiftId: id,
  });
  expect(c.move(id, "boundary", 1070).state).toBe("paused");
  expect(c.act("once", id, "pause", 2, 1090)).toEqual(receipt);
  expect(() => c.act("once", id, "end", 2, 1100)).toThrow("key");
  expect(c.active()?.state).toBe("paused");
  expect(c.start("another", trialPlan("getMonth"), 1120).kind).toBe("existing");
  expect(c.act("continue", id, "resume", 4, 1140).state).toBe("recovering");
  expect(c.move(id, "prepared", 1150)).toMatchObject({
    epoch: 2,
    state: "running",
    deadline: 301000,
  });
  expect(c.events(id, 1, 2).map((e) => e.seq)).toEqual([2, 3]);
  expect(
    c
      .events(id)
      .filter((e) => e.kind === "command")
      .map((e) => e.message),
  ).toEqual(["Shift requested", "Pause requested", "Resume requested"]);
  expect(() => c.move(id, "prepared", 1160)).toThrow();
  expect(() =>
    c.append(started, 1160, { kind: "state", message: "No transaction" }),
  ).toThrow(/transaction/);
  db.close();
});
test("a corrupt checkpoint suspends without counting a user intervention", () => {
  const { db, id, c } = setup();
  c.move(id, "prepared", 1010);
  expect(c.move(id, "incompatible", 1030).state).toBe("paused");
  expect(c.events(id).at(-1)).toMatchObject({
    kind: "state",
    message: "Incompatible checkpoint, shift paused",
  });
  expect(() => c.move(id, "incompatible", 1040)).toThrow();
  db.close();
});
test("a restart recovers leases, accounts for silence and maintains a stop from pause", () => {
  const { db, id, c } = setup();
  const user = c.act("pausing", id, "pause", 1, 1010);
  expect(user.state).toBe("pausing");
  c.ledger.begin({
    shiftId: id,
    jobId: "0.planner",
    digest: "x",
    charge: "meta",
    maxTokens: 1000,
    now: 1001,
    deadline: 301000,
  });
  expect(c.restart(42000)).toMatchObject({
    desired: "pause",
    state: "paused",
    epoch: 2,
    heartbeat: 42000,
  });
  expect(c.ledger.totals(id).unknown).toBe(1);
  expect(c.act("end", id, "end", 3, 43000).state).toBe("draining");
  expect(c.restart(43001)).toMatchObject({ state: "draining", reason: "user" });
  expect(c.move(id, "finish", 43009)).toMatchObject({
    state: "partial",
    ended: 43009,
  });
  expect(c.restart(50000)).toBeNull();
  expect(c.act("stale", id, "resume", 6, 51000).kind).toBe("conflict");
  expect(
    c
      .events(id)
      .filter((e) => e.kind === "interruption")
      .map((e) => e.gapMs),
  ).toEqual([40990, 1]);
  expect(c.events(id).filter((e) => e.kind === "recovery")).toHaveLength(2);
  expect(c.start("new", trialPlan("getDate"), 52000).kind).toBe("accepted");
  expect(c.page(1, 1)[0].shiftId).toEqual(id);
  db.close();
});
test("liveness persists, includes observed gaps, and never extends a deadline by rolling clocks back", () => {
  const { db, id, c } = setup();
  expect(c.move(id, "prepared", 1010).state).toBe("running");
  expect(c.pulse(6010)?.state).toBe("running");
  expect(c.pulse(46010)?.state).toBe("running");
  expect(c.events(id).filter((e) => e.kind === "heartbeat")).toHaveLength(2);
  expect(c.events(id).find((e) => e.kind === "interruption")?.gapMs).toBe(
    40000,
  );
  expect(c.pulse(41000)).toMatchObject({ state: "draining", reason: "clock" });
  expect(c.move(id, "finish", 45000, true).state).toBe("failed");
  expect(c.pulse(46000)).toBeNull();
  db.close();
});
test("stop beats preflight and timeout survives a restart or paused state", () => {
  for (const state of ["live", "paused", "end", "restart", "control"]) {
    const { db, id, c } = setup();
    if (state === "paused") {
      c.act("pausing", id, "pause", 1, 1040);
      c.move(id, "boundary", 1050);
    }
    if (state === "end") c.act("end", id, "end", 1, 1010);
    if (state === "control")
      expect(c.act("late", id, "pause", 1, 301000).kind).toBe("conflict");
    else if (state === "restart") c.restart(301000);
    else c.pulse(301000);
    expect(c.active()).toMatchObject({
      state: "draining",
      reason: state === "end" ? "user" : "deadline",
      deadline: 301000,
    });
    expect(() => c.move(id, "prepared", 301001)).toThrow();
    expect(c.move(id, "finish", 301100).state).toBe("partial");
    db.close();
  }
});
