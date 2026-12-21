import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { digest, trialPlan, target } from "../../../contracts/src";
import { ledgerSql } from "../ledger";
import { shiftSql } from "./registry";
import { Queue, resultSql } from "./queue";
import { Publications, publicationSql } from "./publications";
const plan = {
  ...trialPlan("isWithinInterval"),
  mode: "shift",
  output: "draft",
  prLimit: 1,
  modules: ["isWithinInterval", "addDays"],
};
const change = {
  key: digest("one"),
  head: "f".repeat(40),
  parent: target.baseSha,
  round: 0,
  studyRef: digest("study"),
  changeRef: digest("diff"),
};
function fixture(local = false) {
  const db = new Database(":memory:", { strict: true });
  db.exec(ledgerSql + shiftSql + resultSql + publicationSql);
  const q = new Queue(db);
  const { shiftId } = q.start(
    "test",
    local ? trialPlan("isWithinInterval") : plan,
    1000,
    true,
  );
  const lease = q.move(shiftId, "prepared", 1100);
  return { q, db, s: new Publications(q), lease, shiftId };
}
test("publication pins a stable expected commit and event before dispatch and rejects any drift", () => {
  const { s, q, db, lease, shiftId } = fixture();
  expect(s.available(lease, change.key)).toBeTrue();
  const first = s.pin(lease, change, 1200);
  expect(first).toMatchObject({
    ...change,
    slot: 0,
    shiftId,
    state: "prepared",
    pr: null,
    gateRef: null,
    updated: 1200,
  });
  expect(s.pin(lease, change, 1210)).toEqual(first);
  expect(s.entries(shiftId)).toEqual([first]);
  expect(
    q.events(shiftId).filter((e) => e.kind === "publication"),
  ).toHaveLength(1);
  expect(q.events(shiftId).at(-1)).toMatchObject({
    role: "publisher",
    resultRef: change.changeRef,
    outcome: "started",
  });
  for (const override of [
    { head: "e".repeat(40) },
    { changeRef: digest("else") },
    { studyRef: digest("other") },
    { key: digest("other") },
    { round: 1 },
    { round: 3 },
    { parent: change.head },
  ])
    expect(() => s.pin(lease, { ...change, ...override }, 1300)).toThrow();
  const next = q.settle(lease, 1350, { reason: "worker" });
  expect(s.available(next, change.key)).toBeFalse();
  expect(s.available(next, digest("two"))).toBeFalse();
  expect(() => s.pin(next, { ...change, key: digest("two") }, 1360)).toThrow();
  expect(() => s.mark(lease, first, 1370, { state: "pushed" })).toThrow();
  db.close();
});
test("only an observed failure on the same draft can authorize up to two new verified revisions", () => {
  const { s, db, lease, shiftId } = fixture();
  const first = s.pin(lease, change, 1200);
  const second = {
    ...change,
    parent: change.head,
    head: "e".repeat(40),
    round: 1,
    studyRef: digest("2"),
    changeRef: digest("diff2"),
  };
  expect(() => s.pin(lease, second, 1210)).toThrow();
  const linked = s.mark(lease, first, 1250, { state: "draft", pr: 12 });
  expect(() =>
    s.mark(lease, first, 1251, { state: "draft", pr: 13 }),
  ).toThrow();
  expect(() => s.mark(lease, linked, 1252, { state: "failed" })).toThrow();
  expect(() => s.pin(lease, second, 1260)).toThrow();
  s.mark(lease, linked, 1261, { state: "failed", gateRef: digest("failed") });
  expect(() =>
    s.pin(lease, { ...second, parent: "a".repeat(40) }, 1262),
  ).toThrow();
  const repair = s.pin(lease, second, 1270);
  expect(repair).toMatchObject({ pr: 12, round: 1, state: "prepared" });
  s.mark(lease, repair, 1275, { state: "failed", gateRef: digest("failed2") });
  const third = s.pin(
    lease,
    { ...second, head: "d".repeat(40), parent: second.head, round: 2 },
    1280,
  );
  expect(() =>
    s.mark(lease, repair, 1281, { state: "stale", gateRef: digest("old") }),
  ).toThrow();
  s.mark(lease, third, 1290, { state: "ready", gateRef: digest("accepted") });
  expect(() =>
    s.pin(
      lease,
      { ...second, head: "b".repeat(40), parent: third.head, round: 3 },
      1295,
    ),
  ).toThrow();
  expect(s.entries(shiftId).map((r) => r.state)).toEqual([
    "failed",
    "failed",
    "ready",
  ]);
  db.close();
});
test("local-only output, unapproved registries and missing event durability block publication", () => {
  const { lease, s, q, db } = fixture(true);
  expect(() => q.start("no", plan, 1140)).toThrow("disabled");
  expect(s.available(lease, change.key)).toBeFalse();
  expect(() => s.pin(lease, change, 1200)).toThrow();
  db.close();
  const f = fixture();
  f.db.exec(
    "CREATE TRIGGER lost BEFORE INSERT ON shift_events BEGIN SELECT RAISE(ABORT,'lost');END",
  );
  expect(() => f.s.pin(f.lease, change, 1250)).toThrow("lost");
  expect(f.s.entries(f.shiftId)).toHaveLength(0);
  f.db.close();
});
