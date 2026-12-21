import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { Ledger, ledgerSql, type Claim } from "./index";

const shiftId = "budget";
const now = 1_796_400_000_000;
const meta = {
  shiftId,
  now,
  deadline: now + 100_000,
  jobId: "plan",
  digest: "request-1",
  charge: "meta",
  maxTokens: 700,
} as const;
const tirion = {
  ...meta,
  jobId: "write",
  charge: "tirion",
  maxTokens: 300,
} as const;
const pr = {
  shiftId,
  now,
  deadline: meta.deadline,
  jobId: "publish",
  digest: "request-2",
  charge: "pr",
} as const;
const push = { ...pr, jobId: "push", charge: "push" } as const;
const zero = {
  requests: 0,
  tokens: 0,
  prs: 0,
  reservedRequests: 0,
  reservedTokens: 0,
  reservedPrs: 0,
  unknown: 0,
  estimatedUsdMicros: 0,
  coveredUsdMicros: 0,
};
function setup(db: Database) {
  db.exec(ledgerSql);
  const ledger = new Ledger(db);
  ledger.configure(shiftId, { requests: 2, tokens: 1_000, prs: 1 });
  return ledger;
}
function claim(ledger: Ledger, input: Parameters<Ledger["begin"]>[0]): Claim {
  const result = ledger.begin(input);
  if (result.kind !== "claimed") throw Error("Expected claim");
  return result.claim;
}

test("reserves remaining request, token and publication budgets before dispatch", () => {
  using db = new Database(":memory:", { strict: true, safeIntegers: true });
  const ledger = setup(db);
  expect(ledger.totals(shiftId)).toEqual(zero);
  const first = claim(ledger, meta);
  expect(ledger.begin(meta)).toEqual({ kind: "busy" });
  for (const bad of [
    { charge: "tirion" as const },
    { maxTokens: 699 },
    { digest: "other" },
    { charge: undefined, maxTokens: undefined },
  ]) {
    expect(() => ledger.begin({ ...meta, ...bad })).toThrow();
  }
  expect(ledger.begin({ ...tirion, maxTokens: 301 })).toEqual({
    kind: "limited",
  });
  const second = claim(ledger, tirion);
  const publication = claim(ledger, pr);
  expect(ledger.totals(shiftId)).toEqual({
    ...zero,
    reservedRequests: 2,
    reservedTokens: 1000,
    reservedPrs: 1,
  });
  expect(ledger.begin({ ...pr, jobId: "pr2" })).toEqual({ kind: "limited" });
  ledger.finish(first, now + 1, "plan-result", {
    inputTokens: 23,
    outputTokens: 40,
    reasoningTokens: 7,
    estimatedUsdMicros: 11,
  });
  expect(ledger.totals(shiftId)).toEqual({
    ...zero,
    requests: 1,
    tokens: 70,
    reservedRequests: 1,
    reservedTokens: 300,
    reservedPrs: 1,
    estimatedUsdMicros: 11,
  });
  expect(ledger.begin({ ...meta, jobId: "third", maxTokens: 1 })).toEqual({
    kind: "limited",
  });
  ledger.finish(second, now + 2, "test-result", {
    inputTokens: 25,
    outputTokens: 60,
    reasoningTokens: 5,
    totalTokens: 85,
    coveredUsdMicros: 10,
    estimatedUsdMicros: null,
  });
  ledger.finish(publication, now + 3, "pr123");
  expect(ledger.totals(shiftId)).toEqual({
    ...zero,
    requests: 2,
    tokens: 155,
    prs: 1,
    estimatedUsdMicros: 11,
    coveredUsdMicros: 10,
  });
  expect(ledger.begin(meta)).toEqual({ kind: "cached", ref: "plan-result" });
  expect(ledger.begin({ ...pr, jobId: "pr2" })).toEqual({ kind: "limited" });
  expect(ledger.begin(pr)).toEqual({ kind: "cached", ref: "pr123" });
  expect(() => ledger.begin({ ...meta, maxTokens: 1 })).toThrow();
  ledger.configure("new", { requests: 0, tokens: 0, prs: 0 });
  expect(ledger.totals("new")).toEqual(zero);
  expect(ledger.begin({ ...meta, shiftId: "new" })).toEqual({
    kind: "limited",
  });
  expect(ledger.begin({ ...pr, shiftId: "new" })).toEqual({ kind: "limited" });
});

test("failed and interrupted external operations stay held until independently reconciled", () => {
  using db = new Database(":memory:");
  const ledger = setup(db);
  const model = claim(ledger, meta);
  const remote = claim(ledger, pr);
  const pushed = claim(ledger, push);
  expect(() =>
    ledger.reconcile(shiftId, push.jobId, push.digest, "head"),
  ).toThrow();
  ledger.fail(pushed, now + 1);
  ledger.fail(model, now + 1);
  expect(ledger.recover(shiftId, now + 2)).toBe(1);
  expect(ledger.recover(shiftId, now + 3)).toBe(0);
  for (const job of [meta, pr, push])
    expect(ledger.begin({ ...job, now: now + 4 })).toEqual({ kind: "held" });
  expect(ledger.totals(shiftId)).toEqual({
    ...zero,
    reservedRequests: 1,
    reservedTokens: 700,
    reservedPrs: 1,
    unknown: 3,
  });
  expect(() => ledger.finish(remote, now + 10, "stale")).toThrow();
  expect(ledger.begin({ ...pr, jobId: "other" })).toEqual({ kind: "limited" });
  expect(() =>
    ledger.reconcile(shiftId, meta.jobId, "bogus", "response"),
  ).toThrow();
  expect(() =>
    ledger.reconcile(shiftId, "missing", meta.digest, "response"),
  ).toThrow();
  ledger.reconcile(shiftId, meta.jobId, meta.digest, "response");
  ledger.reconcile(shiftId, pr.jobId, pr.digest, "pr123");
  ledger.reconcile(shiftId, push.jobId, push.digest, "head");
  expect(ledger.totals(shiftId)).toEqual({
    ...zero,
    requests: 1,
    tokens: 700,
    prs: 1,
  });
  expect(ledger.begin(push)).toEqual({ kind: "cached", ref: "head" });
  expect(() =>
    ledger.reconcile(shiftId, push.jobId, push.digest, "head"),
  ).toThrow();
  expect(ledger.ref(shiftId, pr.jobId)).toBe("pr123");
});

test("expired model operations are fenced on redispatch or late completion", () => {
  using db = new Database(":memory:");
  const ledger = setup(db);
  claim(ledger, meta);
  const request = claim(ledger, tirion);
  expect(ledger.begin({ ...meta, now: now + 30_000 })).toEqual({
    kind: "held",
  });
  expect(() => ledger.finish(request, now + 30_001, "late")).toThrow();
  expect(ledger.totals(shiftId)).toEqual({
    ...zero,
    reservedRequests: 2,
    reservedTokens: 1000,
    unknown: 2,
  });
  ledger.reconcile(shiftId, tirion.jobId, tirion.digest, "result", {
    totalTokens: 0,
    estimatedUsdMicros: 0,
    coveredUsdMicros: null,
  });
  expect(ledger.totals(shiftId)).toEqual({
    ...zero,
    requests: 1,
    reservedRequests: 1,
    reservedTokens: 700,
    unknown: 1,
  });
});

test("keep charges above reservations and deny further model calls", () => {
  using db = new Database(":memory:");
  const ledger = setup(db);
  ledger.finish(claim(ledger, meta), now + 1, "overage", { totalTokens: 701 });
  expect(ledger.totals(shiftId).tokens).toBe(701);
  expect(ledger.begin({ ...tirion, maxTokens: 1 })).toEqual({
    kind: "limited",
  });
  expect(ledger.begin(pr).kind).toBe("claimed");
});

test("invalid reservations and malformed billing data cannot release resources", () => {
  using db = new Database(":memory:");
  const ledger = setup(db);
  for (const job of [
    { ...meta, maxTokens: 0 },
    { ...meta, maxTokens: undefined },
    { ...meta, maxTokens: -1 },
    { ...meta, maxTokens: 1.5 },
    { ...push, maxTokens: 4 },
    { ...pr, maxTokens: 1 },
  ])
    expect(() => ledger.begin(job)).toThrow();
  // @ts-expect-error runtime caller can supply arbitrary charge
  expect(() => ledger.begin({ ...meta, charge: "unsupported" })).toThrow();
  expect(ledger.totals(shiftId)).toEqual(zero);
  const first = claim(ledger, meta);
  for (const usage of [
    { totalTokens: -1 },
    { estimatedUsdMicros: -1 },
    { coveredUsdMicros: 0.1 },
    { reasoningTokens: Infinity },
    { inputTokens: NaN },
    { inputTokens: Number.MAX_SAFE_INTEGER, outputTokens: 1 },
  ]) {
    expect(() => ledger.finish(first, now, "bad", usage)).toThrow();
  }
  expect(ledger.totals(shiftId)).toEqual({
    ...zero,
    reservedRequests: 1,
    reservedTokens: 700,
  });
  ledger.finish(first, now, "done", {});
  expect(ledger.totals(shiftId)).toEqual({ ...zero, requests: 1, tokens: 700 });
});

test("roll back reservation, settlement, recovery and reconciliation with caller events", () => {
  using db = new Database(":memory:");
  const ledger = setup(db);
  const interrupted = (action: () => void) =>
    expect(() =>
      db
        .transaction(() => {
          action();
          throw Error("event append failed");
        })
        .immediate(),
    ).toThrow("event append failed");
  interrupted(() => claim(ledger, meta));
  expect(ledger.totals(shiftId)).toEqual(zero);
  const active = claim(ledger, meta);
  interrupted(() => ledger.finish(active, now, "result", { totalTokens: 15 }));
  expect(ledger.ref(shiftId, meta.jobId)).toBeUndefined();
  interrupted(() => ledger.recover(shiftId, now + 1));
  expect(ledger.heartbeat(active, now + 2)).toBe(true);
  ledger.fail(active, now + 3);
  interrupted(() =>
    ledger.reconcile(shiftId, meta.jobId, meta.digest, "adopted", {
      totalTokens: 15,
    }),
  );
  expect(ledger.totals(shiftId)).toEqual({
    ...zero,
    reservedRequests: 1,
    reservedTokens: 700,
    unknown: 1,
  });
  ledger.reconcile(shiftId, meta.jobId, meta.digest, "adopted", {
    totalTokens: 15,
  });
  expect(ledger.totals(shiftId)).toEqual({ ...zero, requests: 1, tokens: 15 });
  const draft = claim(ledger, pr);
  expect(() =>
    ledger.finish(draft, now + 4, "draft", { totalTokens: 10 }),
  ).toThrow();
  expect(ledger.totals(shiftId).reservedPrs).toBe(1);
});

test("dispatch to a different job also marks expired external leases as uncertain", () => {
  using db = new Database(":memory:");
  const ledger = setup(db);
  claim(ledger, meta);
  const other = claim(ledger, { ...tirion, now: now + 5_000 });
  expect(ledger.begin({ ...pr, now: now + 30_000 }).kind).toBe("claimed");
  expect(ledger.totals(shiftId)).toMatchObject({
    reservedRequests: 2,
    reservedTokens: 1000,
    unknown: 1,
  });
  expect(ledger.heartbeat(other, now + 30_001)).toBe(true);
  ledger.reconcile(shiftId, meta.jobId, meta.digest, "remote", {
    totalTokens: 20,
  });
  expect(ledger.totals(shiftId)).toMatchObject({
    requests: 1,
    tokens: 20,
    reservedRequests: 1,
    reservedTokens: 300,
    unknown: 0,
  });
});

test("only a complete breakdown or provider total can reduce the model charge", () => {
  for (const usage of [
    { inputTokens: 12 },
    { outputTokens: 0 },
    { reasoningTokens: 2 },
    { inputTokens: 0, reasoningTokens: 2 },
    { outputTokens: 35, reasoningTokens: 4 },
  ]) {
    using db = new Database(":memory:");
    const ledger = setup(db);
    ledger.finish(claim(ledger, meta), now + 1, "response", usage);
    expect(ledger.totals(shiftId)).toEqual({
      ...zero,
      requests: 1,
      tokens: 700,
    });
    expect(ledger.begin({ ...tirion, maxTokens: 301 }).kind).toBe("limited");
  }
});

test("reconciling partial usage keeps the reservation or the higher reported amount", () => {
  for (const [usage, expected] of [
    [{ inputTokens: 25 }, 700],
    [{ inputTokens: 800 }, 800],
    [{ inputTokens: 12, totalTokens: 20 }, 20],
    [{ reasoningTokens: 0, totalTokens: 0 }, 0],
    [{ inputTokens: 0, outputTokens: 3 }, 3],
  ] as const) {
    using db = new Database(":memory:");
    const ledger = setup(db);
    ledger.fail(claim(ledger, meta), now + 1);
    ledger.reconcile(shiftId, meta.jobId, meta.digest, "confirmed", usage);
    expect(ledger.totals(shiftId)).toEqual({
      ...zero,
      requests: 1,
      tokens: expected,
    });
    expect(ledger.begin(meta).kind).toBe("cached");
  }
});

test("contradictory receipts keep prior claims and reconciliation holds intact", () => {
  using db = new Database(":memory:");
  const ledger = setup(db);
  const first = claim(ledger, meta);
  const bad = { inputTokens: 100, outputTokens: 20, totalTokens: 119 };
  expect(() => ledger.finish(first, now, "result", bad)).toThrow();
  ledger.fail(first, now + 1);
  expect(() =>
    ledger.reconcile(shiftId, meta.jobId, meta.digest, "result", bad),
  ).toThrow();
  expect(ledger.totals(shiftId)).toMatchObject({
    requests: 0,
    reservedRequests: 1,
    reservedTokens: 700,
    unknown: 1,
  });
});
