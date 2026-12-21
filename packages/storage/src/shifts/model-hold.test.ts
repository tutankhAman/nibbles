import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { fingerprint, trialPlan } from "../../../contracts/src";
import { modelReserve } from "../../../contracts/src/model-window";
import { ledgerSql } from "../ledger";
import { shiftSql } from "./registry";
import { Queue, resultSql } from "./queue";
import { scheduleSql } from "./schedule";
import { modelRoute, blockHeldSlot } from "./model-hold";

function setup(db: Database, enabled = true, ranked = true) {
  db.exec(ledgerSql + shiftSql + resultSql + scheduleSql);
  const queue = new Queue(db);
  const modules = ["setMonth", "getMonth", "addDays"];
  const { shiftId: id } = queue.start(
    "a",
    {
      ...trialPlan("setMonth"),
      mode: "shift",
      modules,
      ...(enabled ? { onUncertainModel: "scan" } : {}),
    },
    1000,
  );
  if (ranked)
    queue.pinSchedule(
      queue.get(id),
      { ref: fingerprint("rank"), order: modules },
      1001,
    );
  const first = queue.move(id, "prepared", 1002);
  const hold = (
    jobId: string,
    charge: "meta" | "tirion" = "meta",
    maxTokens: number = modelReserve[charge],
  ) => {
    const billing = queue.ledger.begin({
      jobId,
      charge,
      maxTokens,
      shiftId: id,
      now: 1010,
      digest: "x",
      deadline: first.deadline,
    });
    if (billing.kind !== "claimed") throw Error("No claim");
    queue.ledger.fail(billing.claim, 1020);
  };
  return { queue, first, id, hold };
}

test.each(["planner", "investigator", "engineer"])(
  "the %s hold blocks its slot once and permits only later scans",
  (role) => {
    using db = new Database(":memory:", { strict: true });
    const { queue, first, id, hold } = setup(db);
    expect(modelRoute(queue, first)).toBe("normal");
    const charge = role === "engineer" ? "tirion" : "meta";
    hold("0." + role, charge);
    expect(modelRoute(queue, first)).toBe("block");
    blockHeldSlot(queue, first, 1040);
    expect(queue.events(id, 0).slice(-2)).toMatchObject([
      {
        kind: "state",
        jobId: "0.hold",
        outcome: "inconclusive",
        message: "Model charge uncertain, further requests disabled",
      },
      {
        kind: "scope",
        jobId: "0.scope",
        outcome: "inconclusive",
        message: "Study blocked (uncertain)",
      },
    ]);
    expect(() => blockHeldSlot(queue, first, 1050)).toThrow();
    const next = queue.get(id);
    expect(modelRoute(queue, next)).toBe("scan");
    expect(next.slot).toBe(1);
    expect(queue.ledger.totals(id)).toMatchObject({
      requests: 0,
      reservedRequests: 1,
      reservedTokens: modelReserve[charge],
      unknown: 1,
    });
  },
);

test("a failed settlement rolls its hold marker back", () => {
  using db = new Database(":memory:", { strict: true });
  const { queue, first, id, hold } = setup(db);
  expect(() => blockHeldSlot(queue, first, 1005)).toThrow();
  hold("0.engineer", "tirion");
  const before = queue.events(id, 0);
  db.exec(
    "CREATE TRIGGER no_result BEFORE INSERT ON shift_results BEGIN SELECT RAISE(ABORT,'disk full'); END",
  );
  expect(() => blockHeldSlot(queue, first, 1040)).toThrow("disk full");
  expect(queue.events(id, 0)).toEqual(before);
  expect(modelRoute(queue, first)).toBe("block");
});

test("continuation requires an opted-in ranked local plan", () => {
  using old = new Database(":memory:", { strict: true });
  const a = setup(old, false);
  a.hold("0.planner");
  expect(modelRoute(a.queue, a.first)).toBe("normal");
  using db = new Database(":memory:", { strict: true });
  const b = setup(db, true, false);
  b.hold("0.planner");
  expect(modelRoute(b.queue, b.first)).toBe("stop");
});

test.each([
  "01.planner",
  "1.investigator",
  "0.unknown",
  "0.engineer",
  "0.repair.1.engineer",
  "9007199254740993.planner",
])("rejects a mismatched hold %s", (job) => {
  using db = new Database(":memory:", { strict: true });
  const { queue, first, hold } = setup(db);
  hold(job);
  expect(modelRoute(queue, first)).toBe("stop");
});

test("inconsistent, missing or duplicate reservations cannot authorize a scan", () => {
  using db = new Database(":memory:", { strict: true });
  const { queue, first, hold } = setup(db);
  hold("0.planner", "meta", 1);
  expect(modelRoute(queue, first)).toBe("stop");
  hold("0.investigator");
  expect(modelRoute(queue, first)).toBe("stop");
  using other = new Database(":memory:", { strict: true });
  const x = setup(other);
  const next = x.queue.settle(x.first, 1030, { reason: "uncertain" });
  expect(modelRoute(x.queue, next)).toBe("stop");
  using third = new Database(":memory:", { strict: true });
  const y = setup(third);
  y.hold("0.planner");
  const later = y.queue.settle(y.first, 1030, { reason: "worker" });
  expect(modelRoute(y.queue, later)).toBe("stop");
});
