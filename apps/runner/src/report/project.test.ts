import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { gateSchema } from "../../../../packages/adapters/src/gate";
import {
  fingerprint,
  makeMutation,
  trialPlan,
} from "../../../../packages/contracts/src";
import { ledgerSql } from "../../../../packages/storage/src/ledger";
import {
  Queue,
  resultSql,
} from "../../../../packages/storage/src/shifts/queue";
import { shiftSql } from "../../../../packages/storage/src/shifts/registry";
import { recording } from "./recordings";
import { inspectActivity } from "./activity";
import { beginProjection, SettlementIndex } from "./project";
import { markdown, projectReport } from "./index";
import type { ProjectInput } from "./schema";

const first = { offset: 0, limit: 1 };
const invalid = "Invalid report data";

test("a second read reuses verified summaries and rechecks only the requested proof", () => {
  const { input, result, study } = recording();
  const index = new SettlementIndex();
  const reads: string[] = [];
  const snapshot = () =>
    beginProjection(
      {
        ...input,
        read(ref) {
          reads.push(ref);
          return input.read(ref);
        },
      },
      inspectActivity(input),
      index,
    );
  const initial = snapshot();
  expect(() => initial.finish()).toThrow(invalid);
  initial.add(result);
  const firstRead = initial.finish();
  const second = snapshot();
  expect(() => second.add(result)).toThrow(invalid);
  const next = second.finish();
  expect(next.report).toEqual(firstRead.report);
  expect(next.findings(first)).toEqual(firstRead.findings(first));
  expect(reads).toEqual([result.ref]);
  expect(next.proof(0, study.finding!.mutation.id).studyRef).toBe(result.ref);
  expect(reads).toEqual([result.ref, result.ref]);
});

test("a settled study links the report, a page and one canonical proof", () => {
  const { input, status, study, file, result } = recording();
  const reads: string[] = [];
  const project = projectReport({
    ...input,
    read(ref) {
      reads.push(ref);
      return input.read(ref);
    },
  });
  const envelope = {
    version: 1,
    shiftId: status.shiftId,
    revision: status.revision,
    cursor: 52,
  };
  expect(project.report).toMatchObject({
    ...envelope,
    accepted: 1,
    planned: 1,
    blocked: 0,
    remaining: 0,
    summary: {
      total: 20,
      killed: 19,
      survived: 1,
      before: 95,
      after: 100,
      detected: 1,
      testsAdded: 1,
      needsReview: 0,
    },
  });
  const page = project.findings(first);
  expect(page).toMatchObject({ ...envelope, offset: 0, total: 20 });
  expect(page.items).toEqual(project.report.highlights);
  expect(page.items[0]).toMatchObject({
    slot: 0,
    review: "local",
    mutationId: study.finding!.mutation.id,
  });
  expect(reads).toEqual([result.ref]);
  expect(JSON.stringify(project.report)).not.toContain("diff --git");
  const proof = project.proof(0, page.items[0].mutationId);
  expect(proof).toMatchObject({
    ...envelope,
    studyRef: result.ref,
    finding: study.finding,
    holdout: study.holdout,
    property: study.property,
  });
  expect(proof).not.toHaveProperty("proposal");
  expect(proof.finding!.patch.diff).toBe(file("test.patch"));
  const killed = project.findings({ ...first, outcome: "Killed" }).items[0];
  expect(project.proof(0, killed.mutationId)).toMatchObject({
    finding: null,
    property: null,
    holdout: null,
    observations: [{ slot: 0, timezone: "UTC", outcome: "Killed" }],
  });
  expect(reads).toEqual([result.ref, result.ref, result.ref]);
  expect(() => project.proof(1, page.items[0].mutationId)).toThrow(invalid);
  expect(() => project.proof(0, "0".repeat(64))).toThrow(invalid);
  expect(() => project.findings({ ...first, limit: 101 })).toThrow();
  expect(reads).toHaveLength(3);
  study.reportDigest = "0".repeat(64);
  expect(() => project.proof(0, page.items[0].mutationId)).toThrow(invalid);
});

test("only an accepted early preflight stop can retain its last slot before the plan ends", () => {
  const { input, status, events } = recording();
  const plan = {
    ...status.plan,
    mode: "shift" as const,
    modules: [...status.plan.modules, "getMonth"],
  };
  const digest = fingerprint(plan);
  const log = events.map((event) =>
    event.inputDigest === status.digest
      ? {
          ...event,
          inputDigest: digest,
          message: event.message.replace(
            "completed (scope)",
            "partial (preflight)",
          ),
        }
      : event,
  );
  const stopped = {
    ...status,
    plan,
    digest,
    planned: 2,
    latest: log.at(-1)!,
    state: "partial" as const,
    reason: "preflight" as const,
  };
  expect(
    projectReport({ ...input, status: stopped, events: log }).report,
  ).toMatchObject({ accepted: 1, remaining: 1 });
  expect(() =>
    projectReport({
      ...input,
      status: { ...stopped, reason: "worker" },
      events: log,
    }),
  ).toThrow(invalid);
});

test("blocked settlements remain explicit and uncommitted studies cannot be read", () => {
  const { input, result, status, events } = recording();
  const blocked = events.map((e) => {
    if (e.kind !== "scope") return e;
    const { resultRef, ...rest } = e;
    return {
      ...rest,
      outcome: "inconclusive" as const,
      message: "Study blocked (signals)",
    };
  });
  const report = projectReport({
    ...input,
    status: { ...status, accepted: 0, blocked: 1, state: "partial" },
    events: blocked,
    results: [{ ...result, reason: "signals", ref: null }],
    read() {
      throw Error("unexpected read");
    },
  }).report;
  expect(report).toMatchObject({
    accepted: 0,
    blocked: 1,
    remaining: 0,
    blockers: [
      {
        slot: 0,
        reason: "signals",
        module: "isWithinInterval",
        timezone: "UTC",
      },
    ],
    summary: { eligible: 0, before: null, after: null },
  });
  expect(markdown(report)).toContain("missing signals");
});

test.each([1199, 1201])(
  "a settlement at 1199 after a step at 1200 can finish at %i",
  (finish) => {
    const db = new Database(":memory:", { strict: true });
    try {
      db.exec(ledgerSql + shiftSql + resultSql);
      const queue = new Queue(db);
      const { shiftId } = queue.start("start", trialPlan("getMonth"), 1000);
      const lease = queue.move(shiftId, "prepared", 1100);
      queue.atomic(() =>
        queue.append(lease, 1200, { kind: "step", message: "Scan completed" }),
      );
      queue.settle(lease, 1199, { reason: "worker" });
      queue.move(shiftId, "finish", finish);
      const events = queue.events(shiftId);
      const results = queue.results(shiftId);
      expect(results[0].at).toBe(1199);
      expect(Date.parse(events.find((e) => e.kind === "scope")!.at)).toBe(1200);
      const input: ProjectInput = {
        status: queue.status(shiftId)!,
        events,
        results,
        checks: { shiftId, output: "local", publications: [] },
        read() {
          throw Error("Unexpected study");
        },
      };
      const { report } = projectReport(input);
      expect(report.blocked).toBe(1);
      expect(report.runtime.elapsedMs).toBe(finish - 1000);
      for (const at of [999, 1099, 1201]) {
        expect(() =>
          projectReport({ ...input, results: [{ ...results[0], at }] }),
        ).toThrow(invalid);
      }
    } finally {
      db.close();
    }
  },
);

test("a publication timestamp can move back only when the prior event forces its recorded time", () => {
  const { input, checks, events } = recording("draft");
  const { evidenceDigest, ...row } = checks.publications[0];
  const index = events.findIndex((e) => e.resultRef === row.gateRef);
  const step = {
    ...events.find((e) => e.kind === "step" && !e.usage)!,
    at: events[index].at,
    message: "Probe completed",
  };
  const log = [...events.slice(0, index), step, ...events.slice(index)].map(
    (event, i) => ({ ...event, seq: i + 1 }),
  );
  const clamped = {
    ...input,
    status: { ...input.status, latest: log.at(-1)! },
    events: log,
  };
  function revised(updated: number) {
    const change = { ...row, updated };
    const entry = {
      ...change,
      evidenceDigest: fingerprint({ shiftId: checks.shiftId, ...change }),
    };
    return { ...checks, publications: [entry] };
  }
  const prior = revised(row.updated - 1);
  expect(() => projectReport({ ...input, checks: prior })).toThrow(invalid);
  expect(projectReport({ ...clamped, checks: prior }).report.checks).toEqual(
    prior,
  );
  expect(() =>
    projectReport({ ...clamped, checks: revised(row.updated + 1) }),
  ).toThrow(invalid);
});

test("inconsistent or foreign data never yields a successful report", () => {
  const { input, status, result, events, study } = recording();
  for (const changes of [
    { status: { ...status, digest: "0".repeat(64) } },
    { status: { ...status, slot: 1 } },
    { status: { ...status, accepted: 0, blocked: 1 } },
    {
      status: { ...status, schedule: { ref: result.ref, order: ["getDate"] } },
    },
    { results: [] },
    { results: [{ ...result, at: result.at + 1 }] },
    { results: [{ ...result, ref: "0".repeat(64) }] },
    {
      events: events.map((e) =>
        e.kind === "scope" ? { ...e, timezone: "Europe/London" } : e,
      ),
    },
    { read: () => ({ ...study, shiftId: crypto.randomUUID() }) },
    {
      read: () => {
        throw Error("private diagnostics");
      },
    },
  ] satisfies Partial<ProjectInput>[]) {
    expect(() => projectReport({ ...input, ...changes })).toThrow(invalid);
  }
});

test("the immutable draft result stays unavailable when a later read fails", () => {
  const { input, checks, file } = recording("draft");
  const current = gateSchema.parse(JSON.parse(file("observed.json")));
  const row = checks.publications[0];
  const { report } = projectReport(input);
  expect(current.status).toBe("failed");
  expect(report.checks.publications[0].gate?.status).toBe("unavailable");
  expect(report.highlights[0].review).toBe("attention");
  expect(report.summary.needsReview).toBe(1);
  const live = { ...checks, publications: [{ ...row, current }] };
  expect(() => projectReport({ ...input, checks: live })).toThrow(invalid);
  const { evidenceDigest, ...projection } = row;
  const changed = { ...projection, studyRef: "0".repeat(64) };
  const bad = {
    ...changed,
    evidenceDigest: fingerprint({ shiftId: checks.shiftId, ...changed }),
  };
  expect(() =>
    projectReport({ ...input, checks: { ...checks, publications: [bad] } }),
  ).toThrow(invalid);
  const swapped = {
    ...projection,
    gate: current,
    gateRef: fingerprint(current),
    state: current.status,
  };
  const forged = {
    ...swapped,
    evidenceDigest: fingerprint({ shiftId: checks.shiftId, ...swapped }),
  };
  expect(() =>
    projectReport({ ...input, checks: { ...checks, publications: [forged] } }),
  ).toThrow(invalid);
  expect(() =>
    projectReport({ ...input, checks: { ...checks, publications: [] } }),
  ).toThrow(invalid);
});

test("a draft recorded before settlement contributes no tested mutations", () => {
  const { events, status, input } = recording("draft");
  const clip = events.filter((event) => event.seq <= 60);
  const latest = clip.at(-1)!;
  const now = Date.parse(latest.at);
  const { report, proof } = projectReport({
    ...input,
    events: clip,
    results: [],
    status: {
      ...status,
      accepted: 0,
      state: "running",
      ended: null,
      reason: null,
      latest,
      updated: now,
      heartbeat: now,
    },
    read() {
      throw Error("No committed studies");
    },
  });
  expect(report).toMatchObject({
    cursor: 60,
    remaining: 1,
    summary: { total: 0, before: null, after: null },
    highlights: [],
  });
  expect(report.checks.publications).toHaveLength(1);
  expect(() => proof(0, report.checks.publications[0].mutationIds[0])).toThrow(
    invalid,
  );
});

test("draft readiness requires a recorded result for the exact head", () => {
  const { events, status, input, checks, file } = recording("draft");
  const { evidenceDigest, ...row } = checks.publications[0];
  const observed = gateSchema.parse(JSON.parse(file("observed.json")));
  for (const state of ["ready", "pending", "failed", "stale"] as const) {
    const gate = gateSchema.parse({
      ...observed,
      status: state,
      checks: observed.checks.map((check, index) =>
        index === 0 ? { ...check, status: state } : check,
      ),
    });
    const gateRef = fingerprint(gate);
    const change = { ...row, gateRef, gate, state };
    const replacement = {
      ...change,
      evidenceDigest: fingerprint({ shiftId: status.shiftId, ...change }),
    };
    const { report } = projectReport({
      ...input,
      events: events.map((event) =>
        event.resultRef === row.gateRef
          ? { ...event, resultRef: gateRef, message: "Publication " + state }
          : event,
      ),
      checks: { ...checks, publications: [replacement] },
    });
    expect(report.highlights[0].review).toBe(
      state === "ready" || state === "pending" ? state : "attention",
    );
    expect(report.summary.needsReview).toBe(
      state === "ready" || state === "pending" ? 0 : 1,
    );
    expect(markdown(report)).toContain("/actions/runs/50787004701");
  }
});

test("large studies return bounded pages and never inline a sibling mutation", () => {
  const { input, result, events, study } = recording();
  const seed = study.mutations.find((m) => m.status === "Killed")!;
  const extra = Array.from({ length: 1000 }, (_, i) =>
    makeMutation({
      ...seed,
      reportId: String(i + 1000),
      start: { ...seed.start, line: seed.start.line + i + 1000 },
      end: { ...seed.end, line: seed.end.line + i + 1000 },
    }),
  );
  extra.at(-1)!.reportId = "x".repeat(512 * 1024);
  const expanded = { ...study, mutations: [...study.mutations, ...extra] };
  const ref = fingerprint(expanded);
  const { report, findings, proof } = projectReport({
    ...input,
    events: events.map((e) =>
      e.kind === "scope" ? { ...e, resultRef: ref } : e,
    ),
    results: [{ ...result, ref }],
    read: () => expanded,
  });
  expect(report.summary.total).toBe(1020);
  const head = findings({ offset: 0, limit: 100 }),
    tail = findings({ offset: 1000, limit: 100 });
  expect(head.items).toHaveLength(100);
  expect(tail.items).toHaveLength(20);
  expect(tail.total).toBe(1020);
  expect(tail.items.at(-1)!.mutationId).toBe(extra.at(-1)!.id);
  expect(findings({ offset: 1020, limit: 100 }).items).toBeEmpty();
  const one = proof(0, extra[0].id);
  expect(one.mutation).toEqual(extra[0]);
  expect(JSON.stringify(one)).not.toContain(extra[1].id);
  for (const value of [report, head, tail, one])
    expect(Buffer.byteLength(JSON.stringify(value))).toBeLessThan(64 * 1024);
  expect(() => proof(0, extra.at(-1)!.id)).toThrow(invalid);
});
