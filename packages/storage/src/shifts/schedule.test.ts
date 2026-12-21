import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { fingerprint, trialPlan, workAt } from "../../../contracts/src";
import { ledgerSql } from "../ledger";
import { Registry, shiftSql } from "./registry";
import { scheduleSql, scheduledWork } from "./schedule";

const plan = {
  ...trialPlan("getMonth"),
  mode: "shift" as const,
  modules: ["getMonth", "addDays", "isWithinInterval"],
  regionalModules: ["getMonth", "isWithinInterval"],
  timezones: ["UTC", "Asia/Kolkata", "America/New_York"],
};
const schedule = {
  ref: fingerprint("ranking"),
  order: plan.modules.toReversed(),
};

test("rank only the requested functions in a shorter zone and retain the same rows after reopening", () => {
  using db = new Database(":memory:", { strict: true });
  db.exec(ledgerSql + shiftSql + scheduleSql);
  const registry = new Registry(db);
  const custom = { ...plan, zoneModules: { "Asia/Kolkata": ["getMonth"] } };
  const { shiftId } = registry.start("zones", custom, 1000);
  const saved = registry.pinSchedule(registry.get(shiftId), schedule, 1001);
  expect(saved.planned).toBe(6);
  expect(saved.digest).toBe(fingerprint(custom));
  const resumed = new Registry(db).get(shiftId);
  expect(resumed).toEqual(saved);
  expect(
    Array.from({ length: resumed.planned }, (_, i) =>
      scheduledWork(resumed, i),
    ),
  ).toEqual([
    ...schedule.order.map((module) => ({ module, timezone: "UTC" })),
    { module: "getMonth", timezone: "Asia/Kolkata" },
    { module: "isWithinInterval", timezone: "America/New_York" },
    { module: "getMonth", timezone: "America/New_York" },
  ]);
  expect(() => scheduledWork(resumed, 6)).toThrow();
});
function setup(db: Database) {
  db.exec(ledgerSql + shiftSql);
  const registry = new Registry(db);
  const { shiftId } = registry.start("a", plan, 1000);
  const old = registry.get(shiftId);
  expect(old.schedule).toBeUndefined();
  db.exec(scheduleSql);
  expect(registry.get(shiftId)).toEqual(old);
  return { registry, old };
}

test("preserve the approved plan and start identity while ordering each regional subset by rank", () => {
  using db = new Database(":memory:", { strict: true });
  const { registry: r, old } = setup(db);
  const current = r.pinSchedule(old, schedule, 1001);
  expect(current).toMatchObject({ schedule, plan, digest: fingerprint(plan) });
  expect(r.active()).toEqual(current);
  expect(r.start("a", plan, 1010).shiftId).toBe(old.shiftId);
  expect(r.start("b", plan, 1010).kind).toBe("existing");
  expect(
    Array.from({ length: current.planned }, (_, slot) =>
      scheduledWork(current, slot),
    ),
  ).toEqual([
    ...schedule.order.map((module) => ({ module, timezone: "UTC" })),
    ...plan.timezones.slice(1).flatMap((timezone) =>
      ["isWithinInterval", "getMonth"].map((module) => ({
        module,
        timezone,
      })),
    ),
  ]);
  expect(
    scheduledWork(
      { ...current, plan: { ...plan, regionalModules: undefined } },
      4,
    ),
  ).toEqual({ module: "addDays", timezone: "Asia/Kolkata" });
  expect(() => scheduledWork(current, current.planned)).toThrow();
  expect(scheduledWork(old, 3)).toEqual(workAt(plan, 3));
  expect(r.events(old.shiftId)).toMatchObject([
    { kind: "command", module: "getMonth" },
    {
      kind: "step",
      role: "planner",
      module: "isWithinInterval",
      resultRef: schedule.ref,
    },
  ]);
  expect(() => r.pinSchedule(old, schedule, 1011)).toThrow();
  expect(() => db.run("UPDATE shifts SET schedule=NULL")).toThrow(
    "Immutable schedule",
  );
});

test("reject invalid permutations, mismatched generations and expired or paused leases before committing a schedule", () => {
  using db = new Database(":memory:", { strict: true });
  const { registry: r, old } = setup(db);
  for (const order of [
    ["getMonth"],
    ["getMonth", "addDays", "other"],
    ["getMonth", "getMonth", "addDays"],
  ]) {
    expect(() => r.pinSchedule(old, { ...schedule, order }, 1100)).toThrow();
  }
  expect(() => r.pinSchedule({ ...old, epoch: 2 }, schedule, 1100)).toThrow();
  expect(() => r.pinSchedule(old, schedule, old.deadline)).toThrow();
  expect(() => r.pinSchedule(old, schedule, 999)).toThrow();
  db.run("UPDATE shifts SET state='pausing',desired='pause'");
  expect(() => r.pinSchedule(old, schedule, 1100)).toThrow();
  expect(r.get(old.shiftId).schedule).toBeUndefined();
});

test("old interrupted work keeps its original order and event failure rolls back publication", () => {
  using db = new Database(":memory:", { strict: true });
  const { registry: r, old } = setup(db);
  db.run(
    "CREATE TRIGGER broken BEFORE INSERT ON shift_events BEGIN SELECT RAISE(ABORT,'event lost'); END",
  );
  expect(() => r.pinSchedule(old, schedule, 1001)).toThrow("event lost");
  expect(r.get(old.shiftId)).toEqual(old);
  db.run("DROP TRIGGER broken");
  r.atomic(() =>
    r.append(old, 1003, {
      kind: "checkpoint",
      message: "Omega pending",
      checkpoint: 1,
    }),
  );
  expect(r.canSchedule(old)).toBeFalse();
  expect(() => r.pinSchedule(old, schedule, 1004)).toThrow();
});

test("invalid schedule data in storage fails decoding even when its hash is valid", () => {
  using db = new Database(":memory:", { strict: true });
  const { registry, old } = setup(db);
  db.query("UPDATE shifts SET schedule=?").run(
    JSON.stringify({ ...schedule, order: ["x", "y", "z"] }),
  );
  expect(() => registry.get(old.shiftId)).toThrow("Invalid shift");
});
