import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { target, trialPlan, fingerprint } from "../../../contracts/src";
import { ledgerSql } from "../ledger";
import { Registry, shiftSql } from "./registry";
const at = Date.parse("2026-12-20T10:00:00Z");
const plan = trialPlan("isLeapYear");
function setup() {
  const db = new Database(":memory:", { strict: true });
  db.exec("PRAGMA foreign_keys=ON;" + ledgerSql + shiftSql);
  const registry = new Registry(db);
  return { db, registry };
}
test("concurrent clients share one start, budget, stable receipt and bounded timeline", () => {
  const { db, registry: r } = setup();
  const first = r.start("request-a", plan, at);
  const { shiftId: id } = first;
  expect(first).toMatchObject({
    kind: "accepted",
    state: "preparing",
    revision: 1,
  });
  const next = new Registry(db);
  expect(next.start("request-a", { ...plan }, at + 4)).toEqual(first);
  expect(next.start("request-b", plan, at + 6)).toEqual({
    ...first,
    kind: "existing",
  });
  expect(() => next.start("request-b", trialPlan("other"), at + 7)).toThrow(
    "key",
  );
  expect(next.start("request-c", trialPlan("other"), at + 8)).toEqual({
    ...first,
    kind: "conflict",
  });
  expect(next.active()).toMatchObject({
    shiftId: id,
    plan,
    digest: fingerprint(plan),
    created: at,
    deadline: at + 300000,
    slot: 0,
    epoch: 1,
    planned: 1,
    accepted: 0,
    blocked: 0,
  });
  expect(next.page()).toEqual([r.get(id)]);
  expect(r.ledger.totals(id).requests).toBe(0);
  expect(db.query("SELECT count(*) FROM ledger_limits").values()).toEqual([
    [1],
  ]);
  expect(r.events(id)).toMatchObject([
    {
      seq: 1,
      kind: "command",
      at: "2026-12-20T10:00:00.000Z",
      message: "Shift requested",
      module: "isLeapYear",
      timezone: "UTC",
      inputDigest: fingerprint(plan),
    },
  ]);
  expect(next.events(id, 1)).toHaveLength(0);
  expect(() => db.run("DELETE FROM shift_events")).toThrow();
  expect(() => db.run("UPDATE shift_events SET seq=2")).toThrow();
  expect(() =>
    db.run(
      "INSERT INTO shifts SELECT '00000000-0000-4000-8000-000000000000',repo,plan,digest,state,desired,reason,revision,created,deadline,updated,heartbeat,ended,slot,epoch,planned,accepted,blocked FROM shifts",
    ),
  ).toThrow(/UNIQUE.*repo/);
  db.close();
});
test("rolls back the job when its event cannot commit and refuses tampered snapshots", () => {
  const { registry: r, db } = setup();
  db.run(
    "CREATE TRIGGER broken BEFORE INSERT ON shift_events BEGIN SELECT RAISE(ABORT,'event lost'); END",
  );
  expect(() => r.start("a", plan, at)).toThrow("event lost");
  expect(r.active()).toBeNull();
  db.run("DROP TRIGGER broken");
  const { shiftId: id } = r.start("a", plan, at);
  expect(() => r.get("missing")).toThrow("Unknown shift");
  db.query("UPDATE shifts SET plan=?").run(
    JSON.stringify(trialPlan("newTarget")),
  );
  expect(() => r.active()).toThrow("Invalid shift");
  db.query("UPDATE shifts SET plan=?").run(JSON.stringify(plan));
  db.run("UPDATE shifts SET deadline=deadline+1");
  expect(() => r.get(id)).toThrow("Invalid shift");
  db.close();
});
test("rejects malformed starts and limits reads", () => {
  const { registry: r, db } = setup();
  expect(() => r.start(" ", plan, at)).toThrow();
  expect(() => r.start("k", plan, -1)).toThrow();
  expect(() =>
    r.start("y", { ...plan, target: { ...target, repo: "other" } }, at),
  ).toThrow();
  expect(() =>
    r.start("w", { ...plan, mode: "shift", output: "draft", prLimit: 1 }, at),
  ).toThrow("disabled");
  expect(() => r.events("x", -1)).toThrow();
  expect(() => r.events("x", 0, 301)).toThrow();
  expect(() => r.page(-1)).toThrow();
  expect(() => r.page(0, 0)).toThrow();
  expect(r.page()).toHaveLength(0);
  db.close();
});

test("a wall clock rollback cannot reorder the cleanup timeline", () => {
  const { db, registry: r } = setup();
  const { shiftId: id } = r.start("a", plan, at);
  const s = r.get(id);
  for (const time of [at + 4400, at - 5, at + 4, at + 4700]) {
    r.atomic(() =>
      r.append(s, time, { kind: "recovery", message: "Cleanup verified" }),
    );
  }
  expect(r.events(id).map((e) => Date.parse(e.at) - at)).toEqual([
    0, 4400, 4400, 4400, 4700,
  ]);
  db.close();
});

test("old receipts still resolve, but no fresh shift can use the historical source as its live base", () => {
  const { db, registry: r } = setup();
  try {
    const legacy = { ...plan, target };
    const reply = {
      kind: "accepted" as const,
      shiftId: crypto.randomUUID(),
      revision: 1,
      state: "preparing" as const,
    };
    r.once("prior", { start: fingerprint(legacy) }, () => reply);
    expect(r.start("prior", legacy, at)).toEqual(reply);
    expect(() => r.start("local", legacy, at)).toThrow("fork base");
    expect(() =>
      r.start(
        "draft",
        { ...legacy, output: "draft", mode: "shift", prLimit: 1 },
        at,
        true,
      ),
    ).toThrow("fork base");
    expect(r.active()).toBeNull();
    expect(r.start("local", plan, at).kind).toBe("accepted");
  } finally {
    db.close();
  }
});
