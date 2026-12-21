import { expect, mock, test } from "bun:test";
import { workflows } from "../../../../packages/adapters/src/gate/actions";
import { dashboard } from "../../../../packages/adapters/src/gate/sonar";
import { gateSchema, type Gate } from "../../../../packages/adapters/src/gate";
import { target, forkBase } from "../../../../packages/contracts/src";
import { sandbox } from "./sandbox";
import { review } from "./review";

async function scenario(durationSec = 300) {
  const ctx = await sandbox(false, true, durationSec);
  const { work, book, identity, change, current } = ctx;
  const entry = book.mark(work.lease, current(), work.options.now(), {
    state: "draft",
    pr: 7,
  });
  const ready = gateSchema.parse({
    pr: 7,
    base: change.base,
    head: change.head,
    branch: identity.branch,
    status: "ready",
    url: "https://github.com/tutankhAman/date-fns/pull/7",
    checks: workflows.map(([name], i) => ({
      name,
      status: "ready",
      runId: i + 3,
      attempt: 1,
    })),
    sonar: {
      status: "ready",
      url: dashboard(7),
      revision: change.head,
      findings: [],
    },
  });
  const pending: Gate = {
    ...ready,
    status: "pending",
    sonar: { ...ready.sonar, status: "pending", revision: null },
  };
  const read = mock(async () => ready);
  const wait = mock(async (ms: number) => {
    ctx.tick(ms);
  });
  const signal = new AbortController();
  const run = () => review(work, entry, change, { read, wait }, signal.signal);
  return { ...ctx, entry, ready, pending, read, wait, run, signal };
}
test("a pending scan leaves an immutable record and a later matching observation supersedes it", async () => {
  const { work, read, wait, run, queue, shiftId, ready, pending } =
    await scenario();
  read.mockResolvedValueOnce(pending);
  const result = await run();
  expect(result.state).toBe("ready");
  expect(read).toHaveBeenCalledTimes(2);
  expect(wait).toHaveBeenCalledTimes(1);
  const events = queue
    .events(shiftId)
    .filter(
      (e) => e.kind === "publication" && e.message.startsWith("Publication "),
    );
  expect(events.map((e) => e.message)).toEqual([
    "Publication prepared",
    "Publication draft",
    "Publication pending",
    "Publication ready",
  ]);
  expect(work.read(events.at(-2)!.resultRef!)).toEqual(pending);
  expect(work.read(result.gateRef!)).toEqual(ready);
});
test("bounded observation, stale evidence, and no result on an old head never authorize review", async () => {
  const { read, run, pending } = await scenario();
  read.mockResolvedValue(pending);
  expect((await run()).state).toBe("pending");
  expect(read.mock.calls.length).toBeGreaterThan(1);
  expect(read.mock.calls.length).toBeLessThanOrEqual(12);
  const ctx = await scenario();
  ctx.read.mockResolvedValue({
    ...ctx.ready,
    head: "b".repeat(40),
    sonar: { ...ctx.ready.sonar, revision: "b".repeat(40) },
  });
  await expect(ctx.run()).rejects.toThrow("Mismatched");
  expect(ctx.current().state).toBe("draft");
});
test("a closed or unavailable revision stays blocked with no wait, and pausing fences the next read", async () => {
  const { read, wait, run, pending } = await scenario();
  read.mockResolvedValue({
    ...pending,
    status: "stale",
    sonar: { ...pending.sonar, status: "stale" },
  });
  expect((await run()).state).toBe("stale");
  expect(wait).not.toHaveBeenCalled();
  const ctx = await scenario();
  ctx.read.mockResolvedValue(ctx.pending);
  ctx.wait.mockImplementationOnce(async () => ctx.signal.abort());
  await expect(ctx.run()).rejects.toThrow();
  expect(ctx.read).toHaveBeenCalledTimes(1);
  expect(ctx.current().state).toBe("pending");
});

test.each(["pending", "missing"] as const)(
  "an early Sonar failure waits for %s workflows before the repair decision",
  async (status) => {
    const { read, wait, run, ready, work, change } = await scenario();
    const failed: Gate = {
      ...ready,
      status: "failed",
      sonar: { ...ready.sonar, status: "failed" },
    };
    read.mockResolvedValueOnce({
      ...failed,
      checks: failed.checks.map((c, i) => (i ? c : { ...c, status })),
    });
    const issue = { path: change.path, line: 4, rule: "typescript:S1234" };
    read.mockResolvedValueOnce({
      ...failed,
      sonar: { ...failed.sonar, findings: [issue] },
    });
    const result = await run();
    expect(result.state).toBe("failed");
    expect(wait).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(2);
    expect(work.read(result.gateRef!)).toMatchObject({
      sonar: { findings: [issue] },
    });
  },
);

test.each(["pending", "missing"] as const)(
  "an early workflow failure waits for %s Sonar and remains blocked",
  async (status) => {
    const { read, wait, run, ready, work } = await scenario();
    const failed: Gate = {
      ...ready,
      status: "failed",
      checks: ready.checks.map((c, i) => (i ? c : { ...c, status: "failed" })),
    };
    read.mockResolvedValueOnce({
      ...failed,
      sonar: { ...ready.sonar, status, revision: null },
    });
    read.mockResolvedValueOnce(failed);
    const result = await run();
    expect(result.state).toBe("failed");
    expect(wait).toHaveBeenCalledTimes(1);
    expect(work.read(result.gateRef!)).toEqual(failed);
  },
);

test("a failed gate cannot wait past the deadline or treat unavailable data as pending", async () => {
  const ctx = await scenario();
  const checks = ctx.ready.checks.map((c) => ({
    ...c,
    status: "failed" as const,
  }));
  ctx.read.mockResolvedValueOnce({ ...ctx.pending, status: "failed", checks });
  ctx.tick(ctx.work.lease.deadline - ctx.work.options.now() - 5000);
  expect((await ctx.run()).state).toBe("failed");
  expect(ctx.wait).not.toHaveBeenCalled();
  const other = await scenario();
  other.read.mockResolvedValueOnce({
    ...other.pending,
    status: "unavailable",
    checks: checks.map((c) => ({ ...c, status: "unavailable" })),
  });
  expect((await other.run()).state).toBe("unavailable");
  expect(other.wait).not.toHaveBeenCalled();
});

test("an unbound parent or a drain stops review before the next request", async () => {
  const { work, entry, change, read, pending, signal } = await scenario();
  await expect(
    review(
      work,
      entry,
      { ...change, parent: "e".repeat(40) },
      { read },
      signal.signal,
    ),
  ).rejects.toThrow("Mismatched publication");
  expect(read).not.toHaveBeenCalled();
  read.mockImplementationOnce(async () => {
    signal.abort();
    return pending;
  });
  await expect(
    review(work, entry, change, { read }, signal.signal),
  ).rejects.toThrow();
  expect(read).toHaveBeenCalledTimes(1);
});

test("the last time-zone workflow can finish after six minutes without losing a confirmed gate", async () => {
  const { work, ready, read, run } = await scenario(600);
  const started = work.options.now();
  const pending: Gate = {
    ...ready,
    status: "pending",
    checks: ready.checks.map((c) =>
      c.name === "Time zone tests" ? { ...c, status: "pending" } : c,
    ),
  };
  read.mockImplementation(async () =>
    work.options.now() - started >= 367000 ? ready : pending,
  );
  expect((await run()).state).toBe("ready");
  expect(read.mock.calls.length).toBeLessThanOrEqual(12);
  expect(work.options.now() - started).toBeLessThan(480000);
});

test("the right head and branch cannot authorize a gate on the other base", async () => {
  const ctx = await scenario();
  const other = ctx.change.base === forkBase ? target.baseSha : forkBase;
  ctx.read.mockResolvedValue({ ...ctx.ready, base: other });
  await expect(ctx.run()).rejects.toThrow("Mismatched gate");
  expect(ctx.current().state).toBe("draft");
});
