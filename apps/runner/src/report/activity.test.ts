import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { timeline } from "../../../../packages/contracts/src/timeline";
import type { ProjectInput } from "./schema";
import { inspectActivity, trackActivity } from "./activity";

const folder = join(import.meta.dir, "../../../../examples/recovery");
const status: ProjectInput["status"] = JSON.parse(
  readFileSync(join(folder, "final.json"), "utf8"),
);
const events = readFileSync(join(folder, "events.jsonl"), "utf8")
  .trim()
  .split("\n")
  .map((line) => timeline.parse(JSON.parse(line)));

test("the reviewed restart separates elapsed time, actual silence and estimated charges", () => {
  const { runtime, pricing, scopes } = inspectActivity({ status, events });
  expect(runtime).toMatchObject({
    elapsedMs: 36962,
    gapMs: 1822,
    interruptions: 1,
    recoveries: 1,
    interventions: 0,
    longestMs: 28869,
  });
  expect(runtime.breaks[0]).toMatchObject({
    seq: 14,
    kind: "interruption",
    gapMs: 1822,
  });
  expect(pricing).toEqual({
    pricedRequests: 1,
    coveredRequests: 1,
    unpricedRequests: 2,
  });
  expect(scopes.get(0)?.event).toEqual(events[49]);
});

test("only recorded shift time counts, even when a remote operation is confirmed later", () => {
  const ended = status.ended!;
  const later = {
    ...events[14],
    role: "publisher" as const,
    message: "Remote operation confirmed after shift",
    seq: events.length + 1,
    at: new Date(ended + 120000).toISOString(),
  };
  for (const log of [events, [...events, later]]) {
    const snapshot = { ...status, latest: log.at(-1)! };
    expect(
      inspectActivity({ status: snapshot, events: log }).runtime.longestMs,
    ).toBe(28869);
    const extended = ended + 60000;
    expect(() =>
      inspectActivity({
        status: { ...snapshot, ended: extended, updated: extended },
        events: log,
      }),
    ).toThrow("unobserved runtime bound");
  }
});

test("the active snapshot cannot extend the runtime beyond its latest observation", () => {
  expect(() =>
    inspectActivity({
      status: { ...status, ended: null, updated: status.updated + 60000 },
      events,
    }),
  ).toThrow("unobserved runtime bound");
});

test("extending an activity cursor matches replay without mutating earlier reports", () => {
  const cursor = trackActivity(status);
  const split = events.length - 3;
  const latest = events[split - 1];
  const active = {
    ...status,
    latest,
    updated: Date.parse(latest.at),
    ended: null,
  };
  for (const event of events.slice(0, split)) cursor.append(event, null);
  expect(cursor.cursor).toBe(split);
  const before = cursor.finish(active).runtime;
  const expected = inspectActivity({
    status: active,
    events: events.slice(0, split),
  }).runtime;
  expect(before).toEqual(expected);
  expect(() => cursor.finish(status)).toThrow();
  for (const event of events.slice(split)) cursor.append(event, status.ended);
  expect(cursor.finish(status)).toEqual(inspectActivity({ status, events }));
  expect(cursor.finish(status)).toEqual(inspectActivity({ status, events }));
  expect(before).toEqual(expected);
  expect(() => cursor.append(events[0], status.ended)).toThrow();
});

test("reports reject discontinuous or inconsistent records", () => {
  for (const bad of [
    events.slice(0, -1),
    events.slice(1),
    [events[0], ...events],
    [{ ...events[0], shiftId: crypto.randomUUID() }, ...events.slice(1)],
    [{ ...events[0], at: events[12].at }, ...events.slice(1)],
    [...events.slice(0, -1), { ...events.at(-1)!, message: "Other message" }],
    events.map((e) => (e.seq === 51 ? { ...events[49], seq: 51 } : e)),
  ])
    expect(() => inspectActivity({ status, events: bad })).toThrow();
  const totals = { ...status.totals, estimatedUsdMicros: 0 };
  expect(() =>
    inspectActivity({ status: { ...status, totals }, events }),
  ).toThrow();
});

test("the longest uninterrupted interval excludes a manual pause and a silent gap", () => {
  const at = (ms: number) => new Date(status.created + ms).toISOString();
  const clip = [
    events[0],
    { ...events[1], at: at(1000) },
    { ...events[0], message: "Pause requested", at: at(4000) },
    { ...events[1], message: "Shift paused", at: at(5000) },
    { ...events[0], message: "Resume requested", at: at(9000) },
    { ...events[1], at: at(11000) },
    { ...events[3], at: at(50000) },
    { ...events[0], message: "End requested", at: at(60000) },
    { ...events[1], message: "Shift partial (user)", at: at(65000) },
  ].map((e, index) => ({ ...e, seq: index + 1 }));
  const totals = {
    ...status.totals,
    requests: 0,
    tokens: 0,
    estimatedUsdMicros: 0,
    coveredUsdMicros: 0,
  };
  const { runtime } = inspectActivity({
    events: clip,
    status: {
      ...status,
      ended: status.created + 65000,
      latest: clip.at(-1)!,
      totals,
    },
  });
  expect(runtime).toMatchObject({
    elapsedMs: 65000,
    interventions: 3,
    longestMs: 10000,
    interruptions: 1,
    gapMs: 39000,
  });
});

test("settled usage receipts cannot outnumber requests, including unpriced rejections", () => {
  const totals = { ...status.totals, requests: 2 };
  const receipts = events.map((event) =>
    event.seq === 24 ? { ...event, outcome: "rejected" as const } : event,
  );
  expect(() =>
    inspectActivity({ status: { ...status, totals }, events: receipts }),
  ).toThrow("usage counts exceed settled requests");
});

test("a missing receipt stays unpriced while reuse and inconclusive attempts add no usage", () => {
  const logs = events.map((event) => {
    if (event.seq === 10) return { ...event, usage: undefined };
    if (event.outcome === "skipped" || event.seq === 12) {
      return {
        ...event,
        outcome: event.seq === 12 ? ("inconclusive" as const) : event.outcome,
        usage: { estimatedUsdMicros: 100, totalTokens: 40 },
      };
    }
    return event;
  });
  const totals = { ...status.totals, reservedRequests: 1, unknown: 1 };
  expect(
    inspectActivity({ status: { ...status, totals }, events: logs }).pricing,
  ).toEqual({
    pricedRequests: 1,
    coveredRequests: 1,
    unpricedRequests: 2,
  });
});

test("pricing distinguishes an explicit zero from unknown usage and ignores held calls", () => {
  const modified = events.map((e) =>
    e.seq === 10 ? { ...e, usage: { ...e.usage, estimatedUsdMicros: 0 } } : e,
  );
  const totals = { ...status.totals, unknown: 1, reservedRequests: 1 };
  const { pricing } = inspectActivity({
    status: { ...status, totals },
    events: modified,
  });
  expect(pricing).toEqual({
    pricedRequests: 2,
    coveredRequests: 1,
    unpricedRequests: 1,
  });
});

test("overlapping missed heartbeats and inferred silence count the same time once", () => {
  const at = (ms: number) => new Date(status.created + ms).toISOString();
  const clip = [
    events[0],
    { ...events[1], at: at(10000) },
    { ...events[3], at: at(50000) },
    { ...events[13], at: at(54000), gapMs: 54000 },
    { ...events[13], at: at(55000), gapMs: 55000 },
    { ...events[1], at: at(60000) },
  ].map((e, index) => ({ ...e, seq: index + 1 }));
  const totals = {
    ...status.totals,
    requests: 0,
    tokens: 0,
    estimatedUsdMicros: 0,
    coveredUsdMicros: 0,
  };
  const { runtime } = inspectActivity({
    events: clip,
    status: {
      ...status,
      latest: clip.at(-1)!,
      ended: status.created + 60000,
      totals,
    },
  });
  expect(runtime).toMatchObject({
    elapsedMs: 60000,
    longestMs: 5000,
    gapMs: 55000,
    interruptions: 1,
  });
  expect(
    runtime.breaks.filter((entry) => entry.kind === "interruption"),
  ).toHaveLength(3);
});

test("separate observation gaps and zero-time restarts stay visible", () => {
  const points = [
    [500, 150],
    [750, 100],
    [900, 0],
  ];
  const at = (ms: number) => new Date(status.created + ms).toISOString();
  const clip = [
    events[0],
    ...points.map(([ms, gapMs]) => ({ ...events[13], at: at(ms), gapMs })),
    { ...events[1], at: at(1000) },
  ].map((event, i) => ({ ...event, seq: i + 1 }));
  const totals = {
    ...status.totals,
    requests: 0,
    tokens: 0,
    estimatedUsdMicros: 0,
    coveredUsdMicros: 0,
  };
  const { runtime } = inspectActivity({
    events: clip,
    status: {
      ...status,
      totals,
      latest: clip.at(-1)!,
      ended: status.created + 1000,
    },
  });
  expect(runtime).toMatchObject({
    gapMs: 250,
    interruptions: 3,
    longestMs: 350,
  });
});

test("a long manual pause and a later remote observation cannot inflate unattended runtime", () => {
  const at = (ms: number) => new Date(status.created + ms).toISOString();
  const clip = [
    events[0],
    { ...events[0], message: "Pause requested", at: at(2000) },
    { ...events[1], message: "Shift paused", at: at(3000) },
    { ...events[0], message: "Resume requested", at: at(65000) },
    {
      ...events[1],
      message: "Incompatible checkpoint, shift paused",
      at: at(67000),
    },
    { ...events[1], message: "Shift partial (deadline)", at: at(90000) },
    {
      ...events[14],
      message: "Remote operation confirmed after shift",
      at: at(180000),
    },
  ].map((e, index) => ({ ...e, seq: index + 1 }));
  const totals = {
    ...status.totals,
    requests: 0,
    tokens: 0,
    estimatedUsdMicros: 0,
    coveredUsdMicros: 0,
  };
  const { runtime } = inspectActivity({
    events: clip,
    status: {
      ...status,
      latest: clip.at(-1)!,
      ended: status.created + 90000,
      totals,
    },
  });
  expect(runtime).toMatchObject({
    elapsedMs: 90000,
    longestMs: 2000,
    gapMs: 0,
    interventions: 2,
    interruptions: 0,
    recoveries: 0,
  });
});
