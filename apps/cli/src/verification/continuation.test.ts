import { expect, onTestFinished, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ForkReadUnavailable } from "../../../../packages/adapters/src/host/git";
import {
  fingerprint,
  forkBase,
  trialPlan,
} from "../../../../packages/contracts/src";
import type { TimelineEvent as Event } from "../../../../packages/contracts/src/timeline";
import {
  blockHeldSlot,
  blockOfflineSlot,
} from "../../../../packages/storage/src/shifts/model-hold";
import { Queue } from "../../../../packages/storage/src/shifts/queue";
import { openVault } from "../../../../packages/storage/src/vault";
import { example } from "../../../../packages/workflows/src/bundle/example";
import { saveStudy } from "../../../../packages/workflows/src/bundle/files";
import { projectReport } from "../../../runner/src/report/project";
import { migrations, runScanScope, runScope } from "../../../runner/src/scope";
import { Work } from "../../../runner/src/work";
import { verifyRun } from "../verify-run";
import { inspect } from "./timeline";

type Cleanup = "pending" | "verified" | "reclaimed";
// Both Omega graphs run locally with the interval example and stubbed ports.
async function fixture(
  mode:
    | "meta"
    | "recovery"
    | "pausing"
    | "legacy"
    | "tirion"
    | "offline"
    | "offlinePause"
    | "retryHold"
    | "cutoff"
    | "mixed" = "meta",
) {
  const root = mkdtempSync(join(import.meta.dir, ".verification-"));
  const vault = openVault(join(root, "state"), migrations);
  onTestFinished(() => {
    vault.close();
    rmSync(root, { recursive: true, force: true });
  });
  const demo = await example();
  const { study } = demo;
  const queue = new Queue(vault.db);
  let t = 5000;
  const now = () => ++t;
  const order = mode === "mixed" ? [study.module, "getYear"] : [study.module];
  const offline = mode === "offline" || mode === "offlinePause";
  const retry = offline || mode === "retryHold";
  const launch = queue.start(
    "example",
    {
      ...trialPlan(study.module),
      mode: "shift",
      timezones:
        mode === "cutoff"
          ? ["UTC", "Pacific/Auckland", "Asia/Kolkata"]
          : ["UTC", "Pacific/Auckland"],
      ...(mode === "cutoff" && { durationSec: 26 }),
      ...(mode === "mixed" && {
        modules: [...order].reverse(),
        timezones: ["UTC", "Pacific/Auckland", "Asia/Kolkata"],
        regionalModules: order,
        zoneModules: { "Pacific/Auckland": [study.module] },
      }),
      requestLimit: 4,
      ...(mode === "legacy" || mode === "offline"
        ? {}
        : { onUncertainModel: "scan" }),
      ...(retry && { onForkUnavailable: "scan" }),
    },
    now(),
  );
  const id = launch.shiftId;
  queue.pinSchedule(queue.get(id), { order, ref: fingerprint(order) }, now());
  let s = queue.move(id, "prepared", now());
  const signals = {
    ...study.signals,
    status: "available" as const,
    revision: forkBase,
    coverage: 72,
  };
  async function loseReceipt(): Promise<never> {
    if (mode === "tirion") {
      queue.pulse(now());
      t += 6000;
      queue.pulse(now());
    }
    if (mode === "recovery") queue.restart(now());
    if (mode === "pausing") queue.act("pause", id, "pause", s.revision, now());
    throw Error("Lost response");
  }
  const sample = {
    failed: false,
    numRuns: 100,
    counterexample: null,
    reportDigest: study.reportDigest,
  };
  const work = () => new Work(queue, vault, s, { now });
  function run(attempt: Work, complete: boolean) {
    let reads = 0;
    return runScope(
      attempt,
      {
        id: "fixture",
        supports: ["text"],
        async generate({ agent }) {
          if (!complete && mode !== "tirion" && mode !== "offline")
            return loseReceipt();
          return {
            content: agent.id === "planner" ? "calendar" : "1",
            usage: { totalTokens: 1 },
          };
        },
      },
      {
        async verifyBase(beforeRetry) {
          if (!retry || ++reads !== (mode === "offline" ? 3 : 1)) return;
          t += 7500;
          beforeRetry!(2, 7500);
          t += 15999;
          beforeRetry!(3, 15999);
          if (mode === "offlinePause")
            queue.act("pause", id, "pause", s.revision, now());
          if (offline) throw new ForkReadUnavailable();
        },
        test: demo.test,
        signals: async () => signals,
        scan: async () => ({
          mutations: study.mutations,
          reportDigest: study.reportDigest,
        }),
        generate: complete ? async () => study.proposal! : loseReceipt,
        patch: async () => demo,
        property: async () => ({
          seed: 1729,
          original: sample,
          mutant: sample,
        }),
      },
    );
  }
  const earlier = mode === "mixed" ? await run(work(), true) : null;
  if (earlier) s = queue.settle(s, now(), { ref: fingerprint(earlier) });
  const attempt = work();
  await expect(run(attempt, false)).rejects.toThrow();
  const current =
    mode === "recovery" ? queue.move(id, "prepared", now()) : queue.get(id);
  if (mode === "legacy") queue.move(id, "budget", now());
  else if (attempt.offlineKey)
    blockOfflineSlot(queue, current, now(), attempt.offlineKey);
  else blockHeldSlot(queue, current, now());
  const next = queue.get(id);
  const close = (cleanup?: Cleanup) => {
    if (queue.get(id).state !== "draining") {
      queue.pulse(now());
      queue.move(id, "deadline", s.deadline);
    }
    const end = Math.max(t, queue.get(id).updated) + 311;
    queue.ledger.recover(id, end);
    queue.atomic(() => {
      const final = queue.move(id, "finish", end, !!cleanup);
      if (cleanup)
        queue.append(final, end + 4, {
          kind: "recovery",
          message: "Worker cleanup pending",
          outcome: "failed",
        });
    });
    if (cleanup && cleanup !== "pending") {
      const final = queue.get(id);
      if (cleanup === "reclaimed")
        queue.atomic(() =>
          queue.append(final, end + 59999, {
            kind: "recovery",
            message: "Reclaimed 1 worker container",
          }),
        );
      queue.atomic(() =>
        queue.append(final, end + 60000, {
          kind: "recovery",
          message: "Cleanup verified after restart",
        }),
      );
    }
    const status = queue.status(id)!;
    const events = queue.events(id, 0, status.latest!.seq);
    const verify = (rows: Event[] = events, plan = status.plan) =>
      inspect(
        { ...status, plan, ended: status.ended!, reason: status.reason! },
        rows,
      ).work;
    return { events, status, verify };
  };
  return {
    close,
    study,
    signals,
    launch,
    vault,
    queue,
    next,
    root,
    now,
    earlier,
  };
}

test.each(["meta", "recovery", "pausing"] as const)(
  "a %s hold can switch only the next slot to local checks",
  async (mode) => {
    const { close } = await fixture(mode);
    const { events, status, verify } = close();
    const at = events.findIndex((e) => e.jobId === "0.hold");
    expect(status.totals).toMatchObject({
      requests: 0,
      reservedRequests: 1,
      reservedTokens: 8192,
      unknown: 1,
    });
    expect(verify()).toMatchObject({
      heldRequest: { provider: "meta", slot: 0, scanSeq: events[at].seq },
      uncertainMs:
        events.find((e) => e.kind === "step" && e.outcome === "inconclusive")
          ?.durationMs ?? 0,
      blocks: { uncertain: 1 },
      inconclusive: mode === "recovery" ? 0 : 1,
      abandoned: mode === "recovery" ? 1 : 0,
    });
  },
);
test("a hold needs an opt-in, a lost charge, and the adjacent uncertain settlement", async () => {
  const legacy = (await fixture("legacy")).close();
  expect(legacy.verify().heldRequest?.scanSeq).toBeUndefined();
  expect(legacy.status).toMatchObject({
    reason: "budget",
    blocked: 0,
    totals: { unknown: 1 },
  });
  const { events, verify } = (await fixture()).close();
  expect(() => verify(events, legacy.status.plan)).toThrow("hold_marker");
  expect(() =>
    verify(
      events.map((e) =>
        e.jobId === "0.planner" ? { ...e, message: "Read module signals" } : e,
      ),
    ),
  ).toThrow("model_task");
  const i = events.findIndex((e) => e.jobId === "0.hold");
  const edit = (offset: number, patch: Partial<Event>) =>
    verify(events.map((e, n) => (n === i + offset ? { ...e, ...patch } : e)));
  expect(() => edit(0, { message: "Other" })).toThrow("hold_marker");
  expect(() =>
    edit(0, {
      kind: "heartbeat",
      jobId: "shift",
      message: "Controller running",
      outcome: "succeeded",
    }),
  ).toThrow("hold_marker");
  expect(() => edit(1, { message: "Study blocked (worker)" })).toThrow(
    "hold_settlement",
  );
  expect(() => edit(1, { at: events[i + 2].at })).toThrow("hold_settlement");
  expect(() =>
    edit(
      events.findIndex(
        (e) => e.outcome === "inconclusive" && e.kind === "step",
      ) - i,
      {
        outcome: "succeeded",
        resultRef: fingerprint("success"),
        usage: { totalTokens: 1 },
      },
    ),
  ).toThrow("hold_marker");
});

test("an offline boundary needs two current retries and no model reservation", async () => {
  const { events, verify, status } = (await fixture("offlinePause")).close();
  const at = events.findIndex((e) => e.jobId === "0.offline");
  expect(status.totals).toMatchObject({
    requests: 0,
    reservedRequests: 0,
    reservedTokens: 0,
    unknown: 0,
  });
  expect(verify()).toMatchObject({
    offlineRead: { slot: 0, key: "planner", scanSeq: events[at].seq },
    forkRetries: 2,
    uncertainMs: 0,
    inconclusive: 0,
    blocks: { offline: 1, uncertain: 0 },
  });
  expect(() =>
    verify(events, { ...status.plan, onForkUnavailable: undefined }),
  ).toThrow("offline_marker");
  const changed = (jobId: string, edit: Partial<Event>) =>
    verify(events.map((e) => (e.jobId === jobId ? { ...e, ...edit } : e)));
  const pulse = {
    kind: "heartbeat",
    jobId: "shift",
    attempt: 1,
    outcome: "succeeded",
    message: "Controller running",
  } as const;
  expect(() => changed("0.fork.planner.2", pulse)).toThrow("fork_retry");
  expect(() => changed("0.fork.planner.3", pulse)).toThrow("offline_marker");
  expect(() =>
    changed("0.fork.planner.3", { jobId: "0.fork.engineer.3" }),
  ).toThrow("fork_retry");
  expect(() =>
    changed("0.scope", { message: "Study blocked (worker)" }),
  ).toThrow("offline_settlement");
  expect(() =>
    changed("0.offline", {
      jobId: "0.hold",
      message: "Model charge uncertain, further requests disabled",
    }),
  ).toThrow("hold_marker");
  expect(() =>
    verify(
      events.map((e) =>
        e.jobId.includes(".fork.")
          ? {
              ...e,
              message:
                "Retrying fork read after " +
                (e.attempt === 2 ? 300 : 1000) +
                " ms",
            }
          : e,
      ),
    ),
  ).toThrow("offline_marker");
});

test.each(["tirion", "offline"] as const)(
  "a NONE selection cannot justify a subsequent %s boundary",
  async (mode) => {
    const { events, verify, status } = (await fixture(mode)).close();
    if (mode === "offline") {
      expect(() => verify(events, { ...status.plan, requestLimit: 2 })).toThrow(
        "offline_marker",
      );
    }
    const rows = events.map((e) =>
      e.jobId === "0.investigator" && e.outcome === "succeeded"
        ? { ...e, resultRef: fingerprint({ content: "NONE", usage: e.usage }) }
        : e,
    );
    expect(() => verify(rows)).toThrow(
      mode === "tirion" ? "engineer_charge" : "notice_context",
    );
  },
);

test("a successful third read can still be followed by a real held call", async () => {
  const { events, verify } = (await fixture("retryHold")).close();
  expect(verify()).toMatchObject({
    heldRequest: { slot: 0, provider: "meta" },
    forkRetries: 2,
    inconclusive: 1,
    blocks: { uncertain: 1, offline: 0 },
  });
  expect(() =>
    verify(
      events.map((e) =>
        e.jobId === "0.hold"
          ? {
              ...e,
              jobId: "0.offline",
              message: "Fork read unavailable, further requests disabled",
            }
          : e,
      ),
    ),
  ).toThrow("offline_marker");
});

async function archive(
  mode:
    | "tirion"
    | "cutoff"
    | "restarted"
    | "empty"
    | "deadline"
    | "baseline"
    | "disagree"
    | "offline"
    | "mixed",
  cleanup?: Cleanup,
) {
  const {
    close,
    study,
    signals,
    launch,
    vault,
    queue,
    next,
    root,
    now,
    earlier,
  } = await fixture(
    mode === "mixed" ||
      mode === "offline" ||
      mode === "tirion" ||
      mode === "cutoff"
      ? mode
      : "meta",
  );
  const { shiftId } = launch;
  const dir = join(root, shiftId);
  const findings = join(dir, "findings");
  mkdirSync(findings, { recursive: true, mode: 0o700 });
  if (earlier) await saveStudy(findings, earlier);
  async function scan(lease: typeof next, pause: boolean) {
    const work = new Work(queue, vault, lease, { now, signals });
    const drain = new AbortController();
    return runScanScope(
      work,
      {
        signals: async () => signals,
        scan: async () => {
          if (pause) drain.abort();
          return {
            mutations:
              mode === "empty" || work.scope.module !== study.module
                ? []
                : study.mutations,
            reportDigest: study.reportDigest,
          };
        },
        test: async (_, options) => {
          if (
            mode === "cutoff" &&
            lease.slot === 2 &&
            options?.mutation?.status === "Killed"
          )
            queue.move(shiftId, "deadline", lease.deadline);
          if (mode === "baseline") throw Error("No result");
          if (mode === "disagree" && options?.mutation)
            return { ...study.baseline, passed: 2 };
          return options?.mutation?.status === "Killed"
            ? {
                ...study.baseline,
                outcome: "failed",
                passed: 0,
                failed: 1,
                detail: "Expected test result not observed",
              }
            : study.baseline;
        },
      },
      drain.signal,
    );
  }
  let lease = next;
  if (mode === "restarted") {
    expect(await scan(next, true)).toBeNull();
    queue.pulse(now());
    queue.restart(now());
    lease = queue.move(shiftId, "prepared", now());
  }
  if (mode === "baseline") {
    await expect(scan(lease, false)).rejects.toThrow("Baseline failed");
    queue.settle(lease, now(), { reason: "baseline" });
  } else {
    while (lease.state === "running") {
      if (mode === "cutoff" && lease.slot === 2) {
        await expect(scan(lease, false)).rejects.toThrow();
        break;
      }
      const output = await scan(lease, mode === "deadline");
      if (!output) break;
      await saveStudy(findings, output);
      lease = queue.settle(lease, now(), { ref: fingerprint(output) });
    }
  }
  const { events, status } = close(cleanup);
  const checks = { shiftId, output: "local" as const, publications: [] };
  const { report } = projectReport({
    status,
    checks,
    events,
    results: queue.results(shiftId),
    read: vault.read,
  });
  for (const [name, data] of Object.entries({
    launch,
    plan: status.plan,
    status,
    report,
    checks,
  }))
    writeFileSync(join(dir, name + ".json"), JSON.stringify(data));
  function verify(lines = events) {
    writeFileSync(
      join(dir, "events.jsonl"),
      lines.map((e) => JSON.stringify(e)).join("\n") + "\n",
    );
    return verifyRun(dir);
  }
  return { dir, events, status, report, verify };
}

test.each(["partial", "pending", "verified", "reclaimed"] as const)(
  "a deadline during a live control keeps cleanup separate (%s)",
  async (mode) => {
    const cleanup = mode === "partial" ? undefined : mode;
    const { events, status, verify } = await archive("cutoff", cleanup);
    const result = await verify();
    const start = events.find((e) => e.jobId === "2.control")!;
    const final = events[start.seq + 1];
    expect(events[start.seq].message).toBe("Shift draining (deadline)");
    expect(result).toMatchObject({
      events: events.length,
      terminalSeq: final.seq,
      ended: final.at,
      state: cleanup ? "failed" : "partial",
      reason: "deadline",
      accepted: 1,
      blocked: 1,
      remaining: 1,
      runtime: {
        elapsedMs: status.plan.durationSec * 1000 + 311,
        recoveries: 0,
      },
      totals: { unknown: 1, reservedRequests: 1, reservedTokens: 8192 },
      localScans: { studies: 1, controls: 1, survivors: 1 },
      work: {
        abandoned: 1,
        unfinished: {
          slot: 2,
          jobId: start.jobId,
          startedSeq: start.seq,
          startedAt: start.at,
        },
        last: events.find(
          (e) => e.jobId === "2.scan" && e.outcome === "succeeded",
        )!.at,
      },
    });
    expect(result.work.busyMs).toBe(
      events.reduce(
        (sum, e) => sum + (e.outcome === "succeeded" ? (e.durationMs ?? 0) : 0),
        0,
      ),
    );
    if (!cleanup) expect(result.cleanup).toBeUndefined();
    else {
      expect(result.cleanup?.pending).toEqual({
        seq: final.seq + 1,
        at: events[final.seq].at,
      });
      expect(result.cleanup?.verified).toEqual(
        cleanup === "pending"
          ? undefined
          : { seq: events.length, at: events.at(-1)!.at },
      );
      expect(result.cleanup?.reclaimed?.count).toBe(
        cleanup === "reclaimed" ? 1 : undefined,
      );
    }
  },
);

test("a later cleanup receipt requires a matching log, status and report", async () => {
  const { events, status, report, dir, verify } = await archive(
    "cutoff",
    "verified",
  );
  const before = events.slice(0, -1);
  await expect(verify(before)).rejects.toThrow("incomplete timeline");
  writeFileSync(
    join(dir, "status.json"),
    JSON.stringify({ ...status, latest: before.at(-1) }),
  );
  await expect(verify(before)).rejects.toThrow("report");
  writeFileSync(
    join(dir, "report.json"),
    JSON.stringify({ ...report, cursor: before.length }),
  );
  const pending = await verify(before);
  expect(pending.cleanup?.verified).toBeUndefined();
  expect(pending.ended).toBe(new Date(status.ended!).toISOString());
  await expect(verify(events)).rejects.toThrow("incomplete timeline");
});

test("cleanup receipts must substantiate the failure in order", async () => {
  const { events, status } = await archive("cutoff", "verified");
  const pending = events.at(-2)!,
    verified = events.at(-1)!;
  const prefix = events.slice(0, -2);
  function replay(...receipts: Event[]) {
    const list = [...prefix, ...receipts].map((e, i) => ({ ...e, seq: i + 1 }));
    return inspect(
      {
        ...status,
        ended: status.ended!,
        reason: status.reason!,
        latest: list.at(-1)!,
      },
      list,
    );
  }
  expect(() => replay()).toThrow("terminal_status");
  expect(() => replay(verified)).toThrow("post_stop");
  expect(() => replay(pending, pending)).toThrow("post_stop");
  expect(() => replay(pending, verified, verified)).toThrow("post_stop");
  expect(() =>
    replay(pending, { ...verified, message: "Reclaimed 2 worker container" }),
  ).toThrow("post_stop");
  expect(() => replay(pending, { ...verified, outcome: "failed" })).toThrow(
    "post_stop",
  );
});

test.each(["tirion", "restarted", "empty", "deadline", "disagree"] as const)(
  "verifies %s local scan receipts without crediting a detection or a held call",
  async (mode) => {
    const { events, verify } = await archive(mode);
    const timed = events.filter(
      (e) => e.kind === "step" && e.outcome === "succeeded" && e.durationMs,
    );
    const result = await verify();
    const hold = events.find(
      (e) => e.kind === "step" && e.outcome === "inconclusive",
    )!;
    expect(result.work.uncertainMs).toBe(hold.durationMs!);
    expect(result.work.internalGapMs).toBeGreaterThanOrEqual(hold.durationMs!);
    expect(result.work.longestWorkMs).toBeLessThan(result.work.spanMs);
    if (mode === "tirion") {
      expect(result.work).toMatchObject({
        heartbeats: 2,
        heartbeatSpanMs: 6001,
        maxHeartbeatGapMs: 6001,
      });
      expect(result.runtime.longestMs).toBeGreaterThan(result.work.uncertainMs);
      expect(result.work.longestWorkMs).toBeLessThan(result.work.uncertainMs);
    }
    if (mode === "deadline") expect(result).not.toHaveProperty("localScans");
    else
      expect(result).toMatchObject({
        localScans: {
          studies: 1,
          controls: mode === "empty" ? 0 : 1,
          survivors: mode === "empty" ? 0 : 1,
          unconfirmed: mode === "disagree" ? 2 : 0,
        },
      });
    if (mode === "disagree") expect(result.summary.needsReview).toBe(2);
    expect(result).toMatchObject({
      requiresReview: true,
      reviewReason: "missing_model_receipt",
      accepted: mode === "deadline" ? 0 : 1,
      blocked: 1,
      reason: mode === "deadline" ? "deadline" : "scope",
      totals: {
        requests: mode === "tirion" ? 2 : 0,
        reservedRequests: 1,
        reservedTokens: mode === "tirion" ? 220000 : 8192,
        unknown: 1,
      },
      summary: { detected: 0, testsAdded: 0 },
      assertions: { verified: 0, distinct: 0 },
      work: {
        inconclusive: 1,
        last: timed.at(-1)!.at,
        busyMs: timed.reduce((total, e) => total + e.durationMs!, 0),
        reused: mode === "restarted" ? 3 : 0,
      },
    });
  },
);
test("a missed engineer preflight leaves only prior settled charges and uncredited scans", async () => {
  const { events, verify } = await archive("offline");
  const result = await verify();
  expect(result).toMatchObject({
    accepted: 1,
    blocked: 1,
    work: {
      offlineRead: { slot: 0, key: "engineer" },
      blocks: { offline: 1, uncertain: 0 },
      forkRetries: 2,
      uncertainMs: 0,
      inconclusive: 0,
    },
    totals: { requests: 2, reservedRequests: 0, reservedTokens: 0, unknown: 0 },
    summary: { testsAdded: 0, detected: 0 },
    localScans: { studies: 1, controls: 1, survivors: 1, unconfirmed: 0 },
  });
  expect(result.work.heldRequest).toBeUndefined();
  expect(result).not.toHaveProperty("reviewReason");
  expect(result.work.handoffMs).toBeGreaterThanOrEqual(7500 + 15999);
  expect(events.some((e) => e.jobId === "0.engineer")).toBeFalse();
  await expect(
    verify(
      events.map((e) =>
        e.jobId === "1.scan"
          ? {
              ...e,
              jobId: "1.planner",
              role: "planner",
              message: "Choose ranking focus",
            }
          : e,
      ),
    ),
  ).rejects.toThrow("local_task");
});
test("only the earlier proof earns a detection after a hold and a zone override", async () => {
  const { events, verify } = await archive("mixed");
  expect(events.filter((e) => e.kind === "scope").map((e) => e.module)).toEqual(
    [
      "isWithinInterval",
      "getYear",
      "isWithinInterval",
      "isWithinInterval",
      "getYear",
    ],
  );
  expect(await verify()).toMatchObject({
    accepted: 4,
    blocked: 1,
    planned: 5,
    reason: "scope",
    work: { heldRequest: { slot: 1, provider: "meta" } },
    totals: { requests: 3, reservedRequests: 1, unknown: 1 },
    summary: { total: 2, testsAdded: 1, detected: 1 },
    localScans: { studies: 3, controls: 2, survivors: 2, unconfirmed: 0 },
    assertions: { verified: 1, distinct: 1 },
  });
  await expect(
    verify(
      events.map((e) =>
        e.jobId === "2.control" ? { ...e, module: "getYear" } : e,
      ),
    ),
  ).rejects.toThrow("event_scope");
});
test("a local baseline can exhaust its retries after a model hold", async () => {
  const { verify } = await archive("baseline");
  expect(await verify()).toMatchObject({
    accepted: 0,
    blocked: 2,
    totals: { unknown: 1, reservedRequests: 1 },
    work: {
      blocks: { uncertain: 1, baseline: 1 },
      retries: 2,
      outcomes: { failed: 3 },
    },
  });
});
test("binds the available inputs even if the deadline leaves no study", async () => {
  const { events, verify } = await archive("deadline");
  for (const jobId of ["0.baseline", "0.signals", "1.scan"]) {
    const changed = events.map((e) =>
      e.jobId === jobId ? { ...e, inputDigest: fingerprint("changed") } : e,
    );
    await expect(verify(changed)).rejects.toThrow("inputs_" + jobId.slice(2));
  }
});
test("a held reservation stays in the ledger even when both snapshots remove it", async () => {
  const { status, report, dir, verify } = await archive("tirion");
  const totals = {
    ...status.totals,
    unknown: 0,
    reservedRequests: 0,
    reservedTokens: 0,
  };
  writeFileSync(
    join(dir, "status.json"),
    JSON.stringify({ ...status, totals }),
  );
  writeFileSync(
    join(dir, "report.json"),
    JSON.stringify({ ...report, totals }),
  );
  await expect(verify()).rejects.toThrow("ledger");
});
test("rejects post-hold model work, publications and inconsistent task receipts", async () => {
  const { events, verify } = await archive("tirion");
  const change = (
    job: string,
    patch: Partial<Event>,
    outcome?: Event["outcome"],
  ) =>
    verify(
      events.map((e) =>
        e.jobId === "1." + job && (!outcome || e.outcome === outcome)
          ? { ...e, ...patch }
          : e,
      ),
    );
  await expect(
    change("scan", {
      role: "planner",
      jobId: "1.planner",
      message: "Choose ranking focus",
    }),
  ).rejects.toThrow();
  await expect(
    change("scan", { usage: { totalTokens: 1 } }, "succeeded"),
  ).rejects.toThrow();
  await expect(change("publish", { kind: "publication" })).rejects.toThrow();
  await expect(change("local", { jobId: "1.omega" })).rejects.toThrow();
  await expect(
    change("control", { inputDigest: fingerprint("changed") }),
  ).rejects.toThrow("inputs_control");
  await expect(
    change("survivor", { resultRef: fingerprint("changed") }, "succeeded"),
  ).rejects.toThrow("receipt_survivor");
  await expect(
    verify(
      events.map((e) =>
        e.jobId === "0.signals" && e.outcome === "succeeded"
          ? { ...e, resultRef: fingerprint("drift") }
          : e,
      ),
    ),
  ).rejects.toThrow("regional_signals");
});
