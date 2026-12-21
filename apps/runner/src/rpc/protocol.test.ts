import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { fingerprint, trialPlan } from "../../../../packages/contracts/src";
import { ledgerSql } from "../../../../packages/storage/src/ledger";
import { Queue } from "../../../../packages/storage/src/shifts/queue";
import { shiftSql } from "../../../../packages/storage/src/shifts/registry";
import { scheduleSql } from "../../../../packages/storage/src/shifts/schedule";
import { parseRequest, reply } from "./protocol";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { openRunner } from "../service";
import { sendRunner } from "./index";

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

test("checks RPC is a strict snapshot request for one shift", () => {
  const shiftId = crypto.randomUUID();
  const request = { op: "checks", shiftId } as const;
  const response = { shiftId, output: "local" as const, publications: [] };
  expect(parseRequest(request)).toEqual(request);
  expect(reply(request, response)).toEqual(response);
  expect(() => parseRequest({ ...request, refresh: true })).toThrow();
  expect(() => parseRequest({ op: "checks" })).toThrow();
  expect(() =>
    reply(request, { ...response, shiftId: crypto.randomUUID() }),
  ).toThrow();
  expect(() => reply(request, { ...response, current: "ready" })).toThrow();
});

test("the runner serves a local checks snapshot and continues handling status without a publisher", async () => {
  const root = mkdtempSync(join(import.meta.dir, ".checks-"));
  const server = await openRunner(root, {
    async prepare() {
      throw Error("local fixture");
    },
    async reap() {
      return 0;
    },
    async save() {
      throw Error("unexpected");
    },
  });
  try {
    const { shiftId } = await sendRunner(root, {
      op: "start",
      plan: trialPlan("getMonth"),
      key: "start",
    });
    expect(await sendRunner(root, { op: "checks", shiftId })).toEqual({
      shiftId,
      output: "local",
      publications: [],
    });
    expect((await sendRunner(root, { op: "status", shiftId }))?.shiftId).toBe(
      shiftId,
    );
    await expect(
      sendRunner(root, { op: "checks", shiftId: crypto.randomUUID() }),
    ).rejects.toThrow("Runner operation failed");
  } finally {
    await server.close();
    rmSync(root, { recursive: true, force: true });
  }
});
