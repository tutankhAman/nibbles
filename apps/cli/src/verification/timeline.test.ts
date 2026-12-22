import { expect, test } from "bun:test";
import { fingerprint } from "../../../../packages/contracts/src";
import { modelReserve } from "../../../../packages/contracts/src/model-window";
import type { TimelineEvent as Event } from "../../../../packages/contracts/src/timeline";
import { recording } from "../../../runner/src/report/recordings";
import { inspect } from "./timeline";
import { timing } from "./timing";

// In-memory variations on the published example. No exported shift is created.
const { events, status } = recording();
const utc = (at: number) => new Date(at).toISOString();
const controller = events[1];

// Control.act commits the command before the aborted tool settles its claim.
function cancel(
  model: boolean,
  change: Partial<Event> = {},
  fakeDrain = false,
) {
  const prefix = events.slice(0, model ? 9 : 3);
  const start = prefix.at(-1)!;
  const ended = Date.parse(start.at) + 1;
  const at = utc(ended);
  const end: Event = {
    ...controller,
    at,
    kind: "command",
    message: "End requested",
  };
  const drain: Event = { ...controller, at, message: "Shift draining (user)" };
  const receipt: Event = {
    ...start,
    at,
    durationMs: 1,
    outcome: model ? "inconclusive" : "failed",
    ...change,
  };
  const latest = { ...controller, at, message: "Shift partial (user)" };
  const rows = [...prefix, fakeDrain ? drain : end, receipt, latest].map(
    (e, i) => ({ ...e, seq: i + 1 }),
  );
  return inspect(
    {
      ...status,
      ended,
      updated: ended,
      heartbeat: ended,
      state: "partial",
      reason: "user",
      accepted: 0,
      blocked: 0,
      epoch: 1,
      revision: 4,
      checkpoint: Number(model),
      latest: rows.at(-1)!,
      totals: {
        ...status.totals,
        requests: 0,
        tokens: 0,
        estimatedUsdMicros: 0,
        coveredUsdMicros: 0,
        reservedRequests: Number(model),
        unknown: Number(model),
        reservedTokens: model ? modelReserve.meta : 0,
      },
    },
    rows,
  );
}
test("a user stop cancels live work but preserves the outstanding model allowance", () => {
  const local = cancel(false);
  expect(local.activity.runtime.interventions).toBe(1);
  expect(local.work.outcomes.failed).toBe(1);
  expect(local.work.heldRequest).toBeUndefined();
  const model = cancel(true);
  expect(model.work).toMatchObject({
    inconclusive: 1,
    uncertainMs: 1,
    heldRequest: { slot: 0, provider: "meta", startedSeq: 9 },
  });
  expect(() => cancel(true, { durationMs: 0 })).toThrow("attempt_receipt");
  expect(() => cancel(false, { outcome: "inconclusive" })).toThrow(
    "failed_attempt",
  );
  for (const outcome of [
    "started",
    "succeeded",
    "skipped",
    "rejected",
  ] as const)
    expect(() => cancel(true, { outcome })).toThrow("workflow_state");
});
test("a synthetic drain cannot hide a user stop", () => {
  expect(() => cancel(false, {}, true)).toThrow("transition");
});
test("a restart cannot silently drop the controller's observation gap", () => {
  const rows = events
    .filter((e) => e.kind !== "interruption")
    .map((e, i) => ({ ...e, seq: i + 1 }));
  expect(() =>
    inspect(
      {
        ...status,
        latest: rows.at(-1)!,
        ended: status.ended!,
        reason: status.reason!,
      },
      rows,
    ),
  ).toThrow("restart_gap");
});
test.each(["deadline", "clock"])(
  "a %s drain may separate the gap and restart",
  (reason) => {
    const at = Date.parse(controller.at);
    const gap: Event = {
      ...controller,
      seq: 3,
      kind: "interruption",
      gapMs: 0,
      message: "Observation gap",
      outcome: "inconclusive",
    };
    const drain: Event = {
      ...controller,
      seq: 4,
      message: `Shift draining (${reason})`,
    };
    const restart: Event = {
      ...controller,
      seq: 5,
      kind: "recovery",
      message: `Controller restarted, draining (${reason})`,
    };
    const clock = timing(at, at + 1);
    clock.observe(gap, at);
    clock.observe(drain, at);
    clock.observe(restart, at);
    expect(() => clock.observe({ ...restart, seq: 6 }, at)).toThrow(
      "restart_gap",
    );
    expect(() =>
      clock.observe({ ...restart, at: utc(at + 1) }, at + 1),
    ).toThrow("restart_gap");
  },
);
test.each([29999, 30000])(
  "raw heartbeats continue during a %i ms handoff",
  (wait) => {
    const clock = timing(0, wait + 2000);
    for (const at of [5000, 10000, 15000, 20000, 25000, 30000]) {
      clock.observe({ ...events[3], at: utc(at) }, at);
    }
    const split = wait >= 30000;
    expect(
      clock.finish([
        { slot: 0, start: 0, end: 1000, outcome: "succeeded" },
        { slot: 1, start: wait + 1000, end: wait + 2000, outcome: "succeeded" },
      ]),
    ).toMatchObject({
      heartbeatSpanMs: 25000,
      maxHeartbeatGapMs: 5000,
      busyMs: 2000,
      handoffMs: split ? 0 : wait,
      internalGapMs: split ? wait : 0,
      longestWorkMs: split ? 1000 : wait + 2000,
    });
  },
);
test("a ranked shift with more than 300 controller updates still has no timed work", () => {
  const sample = recording("draft");
  const plan = { ...sample.status.plan, output: "local" as const, prLimit: 0 };
  const digest = fingerprint(plan);
  const rows = sample.events
    .slice(0, 5)
    .map((e) => ({ ...e, inputDigest: digest }));
  const active = rows.at(-1)!;
  const ended = sample.status.deadline;
  for (let i = 0; i < 301; i++)
    rows.push({
      ...active,
      seq: rows.length + 1,
      at: utc(ended - 301000 + i * 1000),
      kind: "heartbeat",
      message: "Controller running",
    });
  const drain = {
    ...active,
    seq: rows.length + 1,
    at: utc(ended),
    message: "Shift draining (deadline)",
  };
  const latest = {
    ...drain,
    seq: drain.seq + 1,
    message: "Shift partial (deadline)",
  };
  rows.push(drain, latest);
  const totals = {
    ...status.totals,
    requests: 0,
    tokens: 0,
    estimatedUsdMicros: 0,
    coveredUsdMicros: 0,
  };
  const closed = {
    ...sample.status,
    plan,
    digest,
    totals,
    ended,
    heartbeat: ended,
    updated: ended,
    accepted: 0,
    checkpoint: 0,
    revision: 4,
    epoch: 1,
    latest,
    state: "partial" as const,
    reason: "deadline" as const,
  };
  expect(inspect(closed, rows).work).toMatchObject({
    busyMs: 0,
    first: null,
    last: null,
    heartbeats: 303,
  });
  const change = (i: number, patch: Partial<Event>) =>
    inspect(
      closed,
      rows.map((e, j) => (i === j ? { ...e, ...patch } : e)),
    );
  expect(() => change(3, { resultRef: digest })).toThrow("schedule_receipt");
  expect(() => change(302, { inputDigest: sample.status.digest })).toThrow(
    "plan_pin",
  );
  expect(() => change(305, { at: drain.at })).toThrow("heartbeat");
});
function stop(
  prefix: Event[],
  reason: "deadline" | "scope" | "budget" | "preflight",
  checkpoint: number,
) {
  const at = prefix.at(-1)!.at;
  const held = reason === "budget";
  const failed = reason !== "deadline";
  const blocked = Number(reason === "scope");
  const rejected = blocked && checkpoint > 0;
  const epoch = blocked + 1;
  const state = failed ? ("failed" as const) : ("partial" as const);
  const end = { ...controller, at, generation: epoch };
  const drain = { ...end, message: "Shift draining (" + reason + ")" };
  const final = {
    ...end,
    message: "Shift " + state + " (" + reason + ")",
    outcome: failed ? ("failed" as const) : ("succeeded" as const),
  };
  const rows = [...prefix, drain, final].map((e, i) => ({ ...e, seq: i + 1 }));
  const ended = Date.parse(at);
  const totals = {
    ...status.totals,
    requests: rejected ? 1 : 0,
    tokens: rejected ? 146 : 0,
    estimatedUsdMicros: 0,
    coveredUsdMicros: 0,
    reservedRequests: Number(held),
    reservedTokens: held ? modelReserve.meta : 0,
    unknown: Number(held),
  };
  return inspect(
    {
      ...status,
      state,
      reason,
      checkpoint,
      epoch,
      ended,
      heartbeat: ended,
      updated: ended,
      revision: 4 + blocked,
      accepted: 0,
      blocked,
      totals,
      latest: rows.at(-1)!,
    },
    rows,
  ).work;
}
test("deadline skip and fork retries add neither usage nor task time", () => {
  const at = status.deadline - 20000;
  const retry = {
    ...controller,
    jobId: "0.fork.planner.2",
    attempt: 2,
    at: utc(at - 500),
    outcome: "started" as const,
    message: "Retrying fork read after 300 ms",
  };
  const guard = {
    ...controller,
    at: utc(at),
    outcome: "skipped" as const,
    jobId: "0.deadline.meta",
    message: "Meta request skipped, 20 seconds or less available",
  };
  const rows = [...events.slice(0, 8), retry, guard];
  expect(stop(rows, "deadline", 1)).toMatchObject({
    guard: { provider: "meta", wallClockConfirmed: true },
    forkRetries: 1,
    outcomes: { succeeded: 2 },
  });
  expect(() =>
    stop(
      [
        ...rows,
        { ...events[7], at: guard.at, checkpoint: 2, message: "Omega step 1" },
      ],
      "deadline",
      2,
    ),
  ).toThrow("guard_drain");
  expect(() =>
    stop(
      [...events.slice(0, 8), { ...guard, jobId: "0.deadline.tirion" }],
      "deadline",
      1,
    ),
  ).toThrow("model_guard");
  const early = { ...guard, at: utc(at - 1) };
  expect(
    stop([...events.slice(0, 8), early], "deadline", 1).guard
      ?.wallClockConfirmed,
  ).toBeFalse();
  const dispatch = { ...events[8], at: guard.at };
  expect(() => stop([...events.slice(0, 8), dispatch], "budget", 1)).toThrow(
    "late_dispatch",
  );
});
test("a preflight stop preserves work before both uncharged fork retries", () => {
  const prefix = events.slice(0, 8);
  const start = Date.parse(prefix.at(-1)!.at);
  const first = {
    ...controller,
    at: utc(start + 300),
    jobId: "0.fork.planner.2",
    attempt: 2,
    outcome: "started" as const,
    message: "Retrying fork read after 300 ms",
  };
  const second = {
    ...first,
    at: utc(start + 1600),
    jobId: "0.fork.planner.3",
    attempt: 3,
    message: "Retrying fork read after 1000 ms",
  };
  const pulse = { ...events[3], at: utc(start + 600) };
  const end = (...rows: Event[]) => stop([...prefix, ...rows], "preflight", 1);
  expect(end(first, pulse, second)).toMatchObject({
    forkRetries: 2,
    retries: 0,
    guard: null,
    last: events[6].at,
    busyMs: 3522,
    outcomes: { succeeded: 2, failed: 0, rejected: 0 },
  });
  expect(() => end(second)).toThrow("fork_retry");
  expect(() => end(first, { ...second, message: first.message })).toThrow(
    "fork_retry",
  );
  expect(() => end({ ...first, jobId: "0.fork.engineer.2" })).toThrow(
    "fork_retry",
  );
  const message = (delay: string) =>
    "Retrying fork read after " + delay + " ms";
  const pair = (a: string, b: string) =>
    end(
      { ...first, at: utc(start + 9000), message: message(a) },
      { ...pulse, at: utc(start + 16000) },
      { ...second, at: utc(start + 27000), message: message(b) },
    );
  expect(pair("7500", "15000").forkRetries).toBe(2);
  expect(pair("7999", "15999").forkRetries).toBe(2);
  for (const [a, b] of [
    ["300", "15000"],
    ["7500", "1000"],
    ["7499", "15000"],
    ["8000", "15000"],
    ["7500", "14999"],
    ["7500", "16000"],
    ["07500", "15000"],
    ["7500", "15000.0"],
  ])
    expect(() => pair(a, b)).toThrow("fork_retry");
});
test("a completed run cannot acquire a spurious cleanup or heartbeat after closure", () => {
  const cleanup: Event = {
    ...events.at(-1)!,
    kind: "recovery",
    message: "Cleanup verified after restart",
    seq: events.length + 1,
    at: utc(status.ended! + 60000),
  };
  const closed = {
    ...status,
    ended: status.ended!,
    reason: status.reason!,
    latest: cleanup,
  };
  expect(() => inspect(closed, [...events, cleanup])).toThrow("post_stop");
  const heartbeat: Event = {
    ...cleanup,
    kind: "heartbeat",
    message: "Controller running",
  };
  expect(() =>
    inspect({ ...closed, latest: heartbeat }, [...events, heartbeat]),
  ).toThrow("post_stop");
});
test("an accounted rejection has a receipt, an unresolved call stays held", () => {
  const call = events[9];
  const rows = events.slice(0, 9);
  const resultRef = fingerprint({
    kind: "rejected-model-response",
    provider: "meta",
    usage: call.usage,
  });
  const rejected = { ...call, outcome: "rejected" as const, resultRef };
  const blocked = {
    ...controller,
    kind: "scope" as const,
    jobId: "0.scope",
    at: call.at,
    message: "Study blocked (model)",
    outcome: "inconclusive" as const,
  };
  expect(stop([...rows, rejected, blocked], "scope", 1)).toMatchObject({
    outcomes: { rejected: 1 },
    blocks: { model: 1, baseline: 0, worker: 0 },
    rejectedMs: call.durationMs,
  });
  for (const label of ["worker", "baseline"]) {
    const claim = { ...blocked, message: "Study blocked (" + label + ")" };
    expect(() => stop([...rows, rejected, claim], "scope", 1)).toThrow(
      "block_reason",
    );
  }
  expect(() =>
    stop(
      [...rows, { ...rejected, resultRef: call.resultRef }, blocked],
      "scope",
      1,
    ),
  ).toThrow("rejection_receipt");
  const unknown = {
    ...call,
    usage: undefined,
    resultRef: undefined,
    outcome: "inconclusive" as const,
  };
  expect(stop([...rows, unknown], "budget", 1)).toMatchObject({
    inconclusive: 1,
    busyMs: 3522,
    rejectedMs: 0,
  });
});
test("a failed local job can retry but carries no model debit or proof", () => {
  const rows = events.slice(0, 2);
  const end = events[4];
  for (let i = 0; i < 3; i++) {
    const fields = { generation: i + 1, attempt: i + 1 };
    const at = Date.parse(events[2].at) + 3000 * i;
    rows.push(
      { ...events[2], ...fields, at: utc(at) },
      {
        ...end,
        ...fields,
        at: utc(at + end.durationMs!),
        resultRef: undefined,
        outcome: "failed",
      },
    );
  }
  rows.push({
    ...controller,
    at: rows.at(-1)!.at,
    jobId: "0.scope",
    kind: "scope",
    message: "Study blocked (worker)",
    outcome: "inconclusive",
  });
  expect(stop(rows, "scope", 0)).toMatchObject({
    retries: 2,
    outcomes: { failed: 3 },
    blocks: { worker: 1, baseline: 0, model: 0 },
    failedMs: 3 * end.durationMs!,
  });
  for (const label of ["model", "baseline"]) {
    const altered = {
      ...rows.at(-1)!,
      message: "Study blocked (" + label + ")",
    };
    expect(() => stop([...rows.slice(0, -1), altered], "scope", 0)).toThrow(
      "block_reason",
    );
  }
});
test("a baseline gate can block after the original test result is recorded", () => {
  const baseline = {
    ...controller,
    kind: "scope" as const,
    jobId: "0.scope",
    at: events[4].at,
    message: "Study blocked (baseline)",
    outcome: "inconclusive" as const,
  };
  expect(stop([...events.slice(0, 5), baseline], "scope", 0)).toMatchObject({
    blocks: { baseline: 1, model: 0, worker: 0 },
    outcomes: { succeeded: 1 },
  });
});
