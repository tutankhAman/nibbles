import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import {
  digest,
  trialPlan,
  target,
  forkBase,
  type Base,
} from "../../../contracts/src";
import { ledgerSql } from "../ledger";
import { shiftSql } from "./registry";
import { Queue, resultSql } from "./queue";
import {
  Publications,
  publicationSql,
  publicationRetrySql,
  abandonedPinSql,
} from "./publications";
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
function fixture(
  local = false,
  prLimit = 1,
  baseSha: Base = plan.target.baseSha,
) {
  const db = new Database(":memory:", { strict: true });
  db.exec(
    ledgerSql +
      shiftSql +
      resultSql +
      publicationSql +
      publicationRetrySql +
      abandonedPinSql,
  );
  const q = new Queue(db);
  const { shiftId } = q.start(
    "test",
    local
      ? trialPlan("isWithinInterval")
      : { ...plan, prLimit, target: { ...target, baseSha } },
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

function later(q: Queue, shiftId: string, now = 1500) {
  q.act("stop-" + shiftId, shiftId, "end", q.get(shiftId).revision, now);
  q.move(shiftId, "finish", now + 1);
  const next = q.start("next-" + shiftId, plan, now + 2, true);
  return q.move(next.shiftId, "prepared", now + 3);
}
function direct(q: Queue, id: string, round = 0) {
  q.db
    .query(
      `INSERT INTO publications(shiftId,slot,round,key,head,parent,changeRef,studyRef,state,updated)
    VALUES(?,0,?,?,?,?,?,?,'prepared',2000)`,
    )
    .run(
      id,
      round,
      change.key,
      change.head,
      change.parent,
      change.changeRef,
      change.studyRef,
    );
}

test("an ended, blocked pre-write attempt remains immutable while a new approved shift reclaims its key once", () => {
  const { db, s, q, lease, shiftId } = fixture(false, 2);
  try {
    const first = s.pin(lease, change, 1200);
    const blocked = s.mark(lease, first, 1250, { state: "blocked" });
    const next = q.settle(lease, 1300, { reason: "worker" });
    expect(s.available(next, change.key)).toBeFalse();
    expect(s.available(next, digest("different"))).toBeTrue();
    const retry = later(q, shiftId);
    const events = q.events(shiftId);
    expect(s.available(retry, change.key)).toBeTrue();
    const repinned = s.pin(retry, { ...change, head: "b".repeat(40) }, 1600);
    expect(repinned.state).toBe("prepared");
    expect(s.entries(shiftId)).toEqual([blocked]);
    expect(q.events(shiftId)).toEqual(events);
    s.mark(retry, repinned, 1650, { state: "pushed" });
    const another = later(q, retry.shiftId, 1700);
    expect(s.available(another, change.key)).toBeFalse();
    expect(() => direct(q, another.shiftId)).toThrow();
  } finally {
    db.close();
  }
});

test.each([
  ["push", "prepared"],
  ["push", "blocked"],
  ["pr", "prepared"],
  ["pr", "blocked"],
] as const)(
  "every %s intent keeps a %s key reserved, even after settlement",
  (charge, status) => {
    for (const state of ["active", "held", "done"]) {
      const { db, s, q, lease, shiftId } = fixture();
      try {
        const first = s.pin(lease, change, 1200);
        const attempt = q.ledger.begin({
          shiftId,
          jobId: "0.fork.0." + charge,
          charge,
          digest: digest("intent"),
          deadline: lease.deadline,
          now: 1250,
        });
        if (attempt.kind !== "claimed") throw Error("expected claim");
        if (state === "held") q.ledger.fail(attempt.claim, 1251);
        if (state === "done")
          q.ledger.finish(attempt.claim, 1251, digest("remote"));
        if (status === "blocked")
          s.mark(lease, first, 1300, { state: "blocked" });
        const next = later(q, shiftId);
        expect(s.available(next, change.key)).toBeFalse();
        expect(() => direct(q, next.shiftId)).toThrow(
          "Publication key reserved",
        );
        expect(() => direct(q, next.shiftId, 1)).toThrow(
          "Publication key reserved",
        );
      } finally {
        db.close();
      }
    }
  },
);

test.each([
  "uncertain",
  "pushed",
  "conflict",
  "closed",
  "human",
  "merged",
] as const)(
  "a prior %s observation can never be released by relabeling it blocked",
  (state) => {
    const { db, s, q, lease, shiftId } = fixture();
    try {
      const first = s.pin(lease, change, 1200);
      const observed = s.mark(lease, first, 1250, {
        state,
        ...(["human", "closed", "merged"].includes(state) ? { pr: 1 } : {}),
      });
      if (state === "uncertain" || state === "pushed")
        s.mark(lease, observed, 1300, { state: "blocked" });
      const next = later(q, shiftId);
      expect(s.available(next, change.key)).toBeFalse();
      expect(() => direct(q, next.shiftId)).toThrow();
    } finally {
      db.close();
    }
  },
);

test("a preparation abandoned at the deadline releases its key only after finalization", () => {
  const { db, q, s, lease, shiftId } = fixture(false, 2);
  try {
    const pinned = s.pin(lease, change, 1200);
    const next = q.settle(lease, 1250, { reason: "worker" });
    expect(s.available(next, change.key)).toBeFalse();
    const now = lease.deadline;
    const closing = q.move(shiftId, "deadline", now);
    expect(s.available(closing, change.key)).toBeFalse();
    q.move(shiftId, "finish", now + 1);
    const events = q.events(shiftId);
    const retry = q.start("retry", plan, now + 2, true);
    const active = q.move(retry.shiftId, "prepared", now + 3);
    expect(s.available(active, change.key)).toBeTrue();
    expect(s.pin(active, change, now + 4).state).toBe("prepared");
    expect(s.entries(shiftId)).toEqual([pinned]);
    expect(q.events(shiftId)).toEqual(events);
  } finally {
    db.close();
  }
});

test.each(["missing", "extra", "unrelated"])(
  "a prepared row with %s evidence cannot release its key",
  (history) => {
    const { db, q, s, lease, shiftId } = fixture();
    try {
      if (history === "extra") s.pin(lease, change, 1200);
      else direct(q, shiftId);
      if (history !== "missing")
        q.atomic(() =>
          q.append(lease, 1250, {
            kind: "publication",
            role: "publisher",
            message: "Publication prepared",
            inputDigest: change.key,
            resultRef: change.changeRef,
            outcome: "started",
            jobId: "0.fork.0.push",
          }),
        );
      const retry = later(q, shiftId);
      expect(s.available(retry, change.key)).toBeFalse();
      expect(() => direct(q, retry.shiftId)).toThrow(
        "Publication key reserved",
      );
    } finally {
      db.close();
    }
  },
);

test("the journal checks the initial parent against the persisted base on both write and recovery", () => {
  const { s, lease, shiftId, db } = fixture(false, 1, forkBase);
  try {
    const current = { ...change, parent: forkBase };
    expect(() =>
      s.pin(lease, { ...current, parent: target.baseSha }, 1200),
    ).toThrow();
    expect(() =>
      s.pin(lease, { ...current, head: target.baseSha }, 1200),
    ).toThrow();
    const first = s.pin(lease, current, 1200);
    expect(s.entries(shiftId)).toEqual([first]);
    db.query("UPDATE publications SET parent=?").run(target.baseSha);
    expect(() => s.entries(shiftId)).toThrow("Invalid publication");
  } finally {
    db.close();
  }
});

test("reloading a repair requires the exact previous failed head, key and PR", () => {
  const { s, lease, shiftId, db } = fixture(false, 1, forkBase);
  try {
    const first = s.pin(lease, { ...change, parent: forkBase }, 1200);
    s.mark(lease, first, 1201, {
      state: "failed",
      pr: 7,
      gateRef: digest("gate"),
    });
    const next = s.pin(
      lease,
      { ...change, parent: first.head, head: "e".repeat(40), round: 1 },
      1202,
    );
    expect(s.entries(shiftId)[1]).toEqual(next);
    for (const [key, value] of [
      ["parent", "b".repeat(40)],
      ["parent", target.baseSha],
      ["key", digest("other")],
      ["pr", 8],
    ] as const) {
      const update = db.query(
        "UPDATE publications SET " + key + "=? WHERE round=1",
      );
      update.run(value);
      expect(() => s.entries(shiftId)).toThrow("Invalid publication");
      update.run(next[key]);
    }
  } finally {
    db.close();
  }
});
