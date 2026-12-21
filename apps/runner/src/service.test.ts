import { test, expect, onTestFinished } from "bun:test";
import {
  mkdtempSync,
  rmSync,
  existsSync,
  readdirSync,
  readFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  fingerprint,
  forkBase,
  target,
  trialPlan,
} from "../../../packages/contracts/src";
import { Queue } from "../../../packages/storage/src/shifts/queue";
import { openRunnerVault } from "./vault";
import { recording } from "./report/recordings";
import { projectReport } from "./report";
import { Work } from "./work";
import { sendRunner } from "./rpc";
import { openRunner, foreground } from "./service";
import type { Machine } from "./engine";
const plan = trialPlan("isLeapYear");
test("simultaneous loopback clients cannot double start or suppress a pending stop", async () => {
  const home = mkdtempSync(join(import.meta.dir, ".rpc-"));
  let jobs = 0;
  const wait = Promise.withResolvers<void>();
  const machine: Machine = {
    reap: async () => 0,
    save: async () => {},
    async prepare(_, signal) {
      jobs++;
      await Promise.race([
        wait.promise,
        new Promise<void>((r) =>
          signal.addEventListener("abort", () => r(), { once: true }),
        ),
      ]);
      signal.throwIfAborted();
      throw Error();
    },
  };
  const server = await openRunner(home, machine);
  try {
    await expect(openRunner(home, machine)).rejects.toThrow("already in use");
    expect(await sendRunner(home, { op: "health" })).toEqual({
      live: true,
      ready: true,
      pid: process.pid,
    });
    expect(await sendRunner(home, { op: "status" })).toBeNull();
    const results = await Promise.all(
      ["a", "b"].map((key) => sendRunner(home, { op: "start", key, plan })),
    );
    expect(results.map((r) => r.kind).sort()).toEqual(["accepted", "existing"]);
    expect(jobs).toBe(1);
    const { shiftId } = results[0];
    expect(results[1].shiftId).toBe(shiftId);
    expect(await sendRunner(home, { op: "report", shiftId })).toMatchObject({
      state: "preparing",
      accepted: 0,
      remaining: 1,
      cursor: 1,
    });
    expect(jobs).toBe(1);
    expect(
      await sendRunner(home, { op: "history", limit: 1, offset: 0 }),
    ).toHaveLength(1);
    const action = { op: "end", key: "stop", revision: 1, shiftId } as const;
    const stop = await sendRunner(home, action);
    expect(stop.state).toBe("draining");
    expect(await sendRunner(home, action)).toEqual(stop);
    expect(await sendRunner(home, { op: "status", shiftId })).toMatchObject({
      state: "partial",
      reason: "user",
    });
    const events = await sendRunner(home, {
      op: "events",
      shiftId,
      after: 0,
      limit: 20,
    });
    expect(events.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(await sendRunner(home, { op: "report", shiftId })).toMatchObject({
      state: "partial",
      reason: "user",
      cursor: 3,
    });
    await expect(
      sendRunner(home, {
        op: "start",
        plan: { ...plan, mode: "shift", output: "draft", prLimit: 1 },
        key: "draft",
      }),
    ).rejects.toThrow("Invalid");
    const descriptor = join(home, "runner.json");
    const secret = JSON.parse(readFileSync(descriptor, "utf8")).token;
    expect(JSON.stringify(events)).not.toContain(secret);
    await server.close();
    expect(existsSync(descriptor)).toBeFalse();
    const next = await openRunner(home, machine);
    try {
      expect(JSON.parse(readFileSync(descriptor, "utf8")).token).not.toBe(
        secret,
      );
      expect((await sendRunner(home, { op: "status" }))?.state).toBe("partial");
    } finally {
      await next.close();
    }
  } finally {
    wait.resolve();
    await server.close();
    rmSync(home, { recursive: true, force: true });
  }
});

async function seedReports(home: string) {
  const { input, status, study, events, result } = recording();
  const original = status.shiftId;
  const recorded = projectReport(input);
  const vault = openRunnerVault(join(home, "state"));
  try {
    const queue = new Queue(vault.db);
    const { db } = vault;
    // Restore the reviewed historical snapshot without starting an old-base shift.
    db.run(
      `INSERT INTO shifts (
      shiftId, repo, plan, digest, state, desired, reason, revision, created, deadline,
      updated, heartbeat, ended, slot, epoch, planned, accepted, blocked
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        original,
        status.repo,
        JSON.stringify(status.plan),
        status.digest,
        status.state,
        status.desired,
        status.reason,
        status.revision,
        status.created,
        status.deadline,
        status.updated,
        status.heartbeat,
        status.ended,
        status.slot,
        status.epoch,
        status.planned,
        status.accepted,
        status.blocked,
      ],
    );
    queue.ledger.configure(original, {
      requests: status.plan.requestLimit,
      tokens: status.plan.tokenLimit,
      prs: 0,
    });
    for (const event of events) {
      db.run("INSERT INTO shift_events VALUES (?,?,?)", [
        original,
        event.seq,
        JSON.stringify(event),
      ]);
      if (!event.resultRef || (!event.usage && event.jobId !== "0.publish"))
        continue;
      const now = Date.parse(event.at);
      const engineer = event.role === "engineer";
      const admission = queue.ledger.begin({
        shiftId: original,
        jobId: event.jobId,
        digest: event.inputDigest,
        now,
        deadline: status.deadline,
        charge: event.usage ? (engineer ? "tirion" : "meta") : undefined,
        maxTokens: event.usage ? (engineer ? 220000 : 8192) : 0,
      });
      if (admission.kind !== "claimed") throw Error("Missing receipt");
      queue.ledger.finish(admission.claim, now, event.resultRef, event.usage);
    }
    expect(vault.write(study)).toBe(result.ref);
    db.run("INSERT INTO shift_results VALUES (?,?,?,?,NULL)", [
      original,
      0,
      result.at,
      result.ref,
    ]);
    const current = queue.start("local", trialPlan(study.module), 1000).shiftId;
    const lease = queue.move(current, "prepared", 1100);
    const work = new Work(queue, vault, lease, { now: () => 1200 });
    const local = await work.perform(
      { key: "publish", role: "publisher", input: {}, summary: "Save study" },
      async () => ({ ...study, ...work.scope }),
    );
    queue.settle(lease, 1300, { ref: fingerprint(local) });
    queue.move(current, "finish", 1400);
    return { original, current, study, recorded };
  } finally {
    vault.close();
  }
}

test("authenticated reads return recorded evidence for both bases without dispatching new work", async () => {
  const home = mkdtempSync(join(import.meta.dir, ".reports-"));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const { original, current, study, recorded } = await seedReports(home);
  let jobs = 0;
  const server = await openRunner(home, {
    prepare: async () => {
      jobs++;
      throw Error("Unexpected job");
    },
    reap: async () => 0,
    save: async () => {
      jobs++;
    },
  });
  try {
    const secret = JSON.parse(
      readFileSync(join(home, "runner.json"), "utf8"),
    ).token;
    for (const [shiftId, base] of [
      [original, target.baseSha],
      [current, forkBase],
    ] as const) {
      const before = await sendRunner(home, { op: "status", shiftId });
      const query = { offset: 0, limit: 1, metric: "verified" as const };
      const [report, page] = await Promise.all([
        sendRunner(home, { op: "report", shiftId }),
        sendRunner(home, { op: "findings", shiftId, query }),
      ]);
      expect(report.plan.target.baseSha).toBe(base);
      expect(report.cursor).toBe(before!.latest!.seq);
      expect(page.items).toEqual(report.highlights);
      const { slot, mutationId } = page.items[0];
      const proof = await sendRunner(home, {
        op: "proof",
        shiftId,
        slot,
        mutationId,
      });
      expect(proof.finding).toEqual(study.finding);
      if (shiftId === original) {
        expect(report).toEqual(recorded.report);
        expect(page).toEqual(recorded.findings(query));
        expect(proof).toEqual(recorded.proof(slot, mutationId));
      }
      const payload = JSON.stringify([report, page, proof]);
      expect(payload).not.toContain(secret);
      expect(payload).not.toMatch(/localhost|https?:|proposal|127\.0\.0\.1/);
      expect(Buffer.byteLength(payload)).toBeLessThan(2 * 1024 * 1024);
      await expect(
        sendRunner(home, { op: "proof", shiftId, slot: 1, mutationId }),
      ).rejects.toThrow("Runner operation failed");
      expect(await sendRunner(home, { op: "status", shiftId })).toEqual(before);
    }
    await expect(
      sendRunner(home, { op: "report", shiftId: crypto.randomUUID() }),
    ).rejects.toThrow("Runner operation failed");
    expect(jobs).toBe(0);
  } finally {
    await server.close();
  }
});

test("the foreground runner rejects missing keys and extra options then closes only its own lock", async () => {
  const root = mkdtempSync(join(import.meta.dir, ".fg-"));
  const controller = new AbortController();
  const ready = Promise.withResolvers<void>();
  const lines: string[] = [];
  const io = {
    signal: controller.signal,
    dataRoot: root,
    toolchain: root,
    out: (s: string) => {
      lines.push(s);
      ready.resolve();
    },
    progress: (s: string) => {
      lines.push(s);
    },
  };
  try {
    expect(await foreground(["runner"], io)).toBe(1);
    expect(lines.at(-1)).toContain("Missing model");
    expect(
      await foreground(["runner", "--live"], {
        ...io,
        apiKey: "never-show-me",
      }),
    ).toBe(1);
    expect(readdirSync(root)).toBeEmpty();
    const done = foreground(["runner"], { ...io, apiKey: "never-show-me" });
    await ready.promise;
    expect(lines.at(-1)).toContain(String(process.pid));
    expect(
      await foreground(["runner"], { ...io, apiKey: "never-show-me" }),
    ).toBe(1);
    expect(lines.at(-1)).toContain("already in use");
    expect(lines.join("")).not.toContain("never-show-me");
    controller.abort();
    expect(await done).toBe(0);
    expect(existsSync(join(root, "runner.json"))).toBeFalse();
  } finally {
    controller.abort();
    rmSync(root, { recursive: true, force: true });
  }
});
