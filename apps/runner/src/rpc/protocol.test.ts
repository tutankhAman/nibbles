import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { fingerprint, trialPlan } from "../../../../packages/contracts/src";
import { ledgerSql } from "../../../../packages/storage/src/ledger";
import { Queue } from "../../../../packages/storage/src/shifts/queue";
import { shiftSql } from "../../../../packages/storage/src/shifts/registry";
import { scheduleSql } from "../../../../packages/storage/src/shifts/schedule";
import { reply } from "./protocol";

test("status and history expose the pinned order and reject schedules outside the requested plan", () => {
  using db = new Database(":memory:", { strict: true });
  db.exec(ledgerSql + shiftSql + scheduleSql);
  const queue = new Queue(db);
  const modules = ["getMonth", "isWithinInterval"];
  const { shiftId } = queue.start(
    "setup",
    { ...trialPlan(modules[0]), modules, mode: "shift" },
    1000,
  );
  const schedule = { ref: fingerprint("ranking"), order: modules.toReversed() };
  const snapshot = queue.pinSchedule(queue.get(shiftId), schedule, 1001);
  const status = queue.status(shiftId)!;
  const read = { op: "status", shiftId } as const;
  const page = { op: "history", limit: 1, offset: 0 } as const;
  expect(reply(read, status)).toEqual(status);
  expect(reply(page, [snapshot])).toEqual([snapshot]);
  for (const invalid of [
    { ref: "bad", order: modules },
    { ...schedule, order: ["other", modules[0]] },
    { ...schedule, order: [modules[0], modules[0]] },
    { ...schedule, order: modules.slice(0, 1) },
  ]) {
    expect(() => reply(read, { ...status, schedule: invalid })).toThrow();
    expect(() => reply(page, [{ ...snapshot, schedule: invalid }])).toThrow();
  }
});
