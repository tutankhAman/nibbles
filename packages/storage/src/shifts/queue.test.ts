import { expect, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { fingerprint, trialPlan } from "../../../contracts/src";
import { ledgerSql } from "../ledger";
import { shiftSql } from "./registry";
import { Queue, resultSql } from "./queue";

function setup(indexed = true) {
  const db = new Database(":memory:", { strict: true });
  db.exec(
    "PRAGMA foreign_keys=ON;PRAGMA trusted_schema=OFF;" +
      ledgerSql +
      shiftSql +
      (indexed ? resultSql : ""),
  );
  const q = new Queue(db);
  expect(q.status()).toBeNull();
  const plan = {
    ...trialPlan("getMonth"),
    mode: "shift",
    modules: ["getMonth", "getDate"],
  };
  const { shiftId: id } = q.start("start", plan, 1000);
  return { db, q, id, first: q.move(id, "prepared", 1100) };
}
test.each([true, false])(
  "status reads the latest checkpoint with shift_cp installed = %s",
  (indexed) => {
    const { db, q, id, first } = setup(indexed);
    try {
      q.atomic(() => {
        for (const checkpoint of [2, 5]) {
          q.append(first, 1100 + checkpoint, {
            message: "Saved checkpoint",
            kind: "checkpoint",
            checkpoint,
          });
        }
      });
      q.pulse(1200);
      const queries = spyOn(db, "query");
      expect(q.status(id)?.checkpoint).toBe(5);
      const statement = queries.mock.calls.find(([sql]) =>
        sql.includes("$.checkpoint"),
      )![0];
      const plan = db
        .query<{ detail: string }, [string, number]>(
          "EXPLAIN QUERY PLAN " + statement,
        )
        .all(id, 0)
        .map((r) => r.detail)
        .join("\n");
      if (indexed) expect(plan).toContain("USING INDEX shift_cp");
      else expect(plan).not.toContain("shift_cp");
      expect(plan).not.toContain("TEMP B-TREE");
    } finally {
      db.close();
    }
  },
);

test("advances a single bounded queue only on a matching committed study", () => {
  const { db, q, id, first } = setup();
  const ref = fingerprint(["verified"]);
  expect(q.status(id)).toMatchObject({
    checkpoint: 0,
    activeJob: null,
    latest: { kind: "state" },
    totals: { tokens: 0 },
  });
  expect(() => q.settle(first, 1140, { ref })).toThrow();
  const admission = q.ledger.begin({
    shiftId: id,
    jobId: "0.publish",
    now: 1150,
    deadline: first.deadline,
    digest: "d",
  });
  if (admission.kind !== "claimed") throw Error();
  expect(q.status()?.activeJob).toBe("0.publish");
  q.ledger.finish(admission.claim, 1180, ref);
  q.atomic(() =>
    q.append(first, 1190, {
      message: "Saved checkpoint",
      kind: "checkpoint",
      checkpoint: 8,
    }),
  );
  expect(q.status()?.checkpoint).toBe(8);
  expect(() => q.settle(first, 1200, { ref: fingerprint([]) })).toThrow();
  const second = q.settle(first, 1210, { ref });
  expect(second).toMatchObject({
    slot: 1,
    epoch: 2,
    accepted: 1,
    blocked: 0,
    state: "running",
  });
  expect(() => q.settle(first, 1220, { ref })).toThrow();
  expect(q.status()).toMatchObject({
    checkpoint: 0,
    activeJob: null,
    latest: { module: "getMonth", resultRef: ref },
  });
  expect(q.results(id)).toEqual([{ slot: 0, ref, reason: null, at: 1210 }]);
  expect(q.settle(second, 1240, { reason: "baseline" })).toMatchObject({
    slot: 1,
    accepted: 1,
    blocked: 1,
    state: "draining",
    reason: "scope",
  });
  expect(q.move(id, "finish", 1250).state).toBe("partial");
  expect(q.results(id, 1)).toMatchObject([
    { slot: 1, reason: "baseline", ref: null },
  ]);
  expect(q.status()?.latest?.message).toBe("Shift partial (scope)");
  expect(q.page()).toHaveLength(1);
  expect(() => q.results(id, -1)).toThrow();
  db.close();
});
test("lost event rolls back advancement, stopped or stale workers cannot publish", () => {
  const { db, q, id, first } = setup();
  db.run(
    "CREATE TRIGGER stop BEFORE INSERT ON shift_events BEGIN SELECT RAISE(ABORT, 'failed event'); END",
  );
  expect(() => q.settle(first, 1190, { reason: "worker" })).toThrow(
    "failed event",
  );
  db.run("DROP TRIGGER stop");
  expect(q.get(id)).toEqual(first);
  expect(q.results(id)).toBeEmpty();
  expect(() => q.assertWorker(first, first.deadline)).toThrow();
  expect(() => q.assertWorker(first, 1000)).toThrow();
  q.act("p", id, "pause", 2, 1200);
  expect(() => q.assertWorker(first, 1210)).toThrow();
  expect(q.assertWorker(first, 1210, true).state).toBe("pausing");
  q.move(id, "boundary", 1220);
  q.act("r", id, "resume", 4, 1230);
  const recovered = q.move(id, "prepared", 1240);
  expect(() => q.settle(first, 1250, { reason: "worker" })).toThrow();
  expect(q.assertWorker(recovered, 1260).epoch).toBe(2);
  q.act("stop", id, "end", 6, 1270);
  expect(() => q.assertWorker(recovered, 1280, true)).toThrow();
  db.close();
});
