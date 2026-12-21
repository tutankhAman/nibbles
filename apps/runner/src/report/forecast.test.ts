import { expect, test, onTestFinished } from "bun:test";
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fingerprint } from "../../../../packages/contracts/src";
import { timeline } from "../../../../packages/contracts/src/timeline";
import { recording } from "./recordings";
import { forecast } from "./forecast";
import { rollingPeak, estimateLimit } from "./window";
import { readLoad } from "./read-load";

test("rolling ten-minute windows exclude the left endpoint and keep ties", () => {
  expect(
    rollingPeak([
      { at: 0, amount: 4 },
      { at: 0, amount: 6 },
      { at: 600000, amount: 3 },
      { at: 1199999, amount: 6 },
      { at: 1200000, amount: 1 },
    ]),
  ).toBe(10);
  expect(
    rollingPeak([
      { at: 0, amount: 4 },
      { at: 599999, amount: 8 },
      { at: 599999, amount: 2 },
      { at: 600001, amount: 5 },
      { at: 1199999, amount: 2 },
    ]),
  ).toBe(15);
  expect(rollingPeak([])).toBe(0);
});

test("capacity rounds up, keeps a quarter in reserve and rejects unsafe arithmetic", () => {
  expect(estimateLimit(14, 24300)).toBe(709);
  expect(estimateLimit(0, 24300)).toBe(0);
  expect(estimateLimit(13, 24300)).toBe(659);
  expect(estimateLimit(1, 21600)).toBe(45);
  for (const seconds of [0, -1, 86401, NaN, 2.5])
    expect(() => estimateLimit(1, seconds)).toThrow();
  for (const amount of [-1, 2.5, Number.MAX_SAFE_INTEGER])
    expect(() => estimateLimit(amount, 24300)).toThrow();
  expect(() =>
    rollingPeak([
      { at: 2, amount: 1 },
      { at: 1, amount: 1 },
    ]),
  ).toThrow();
  expect(() => rollingPeak([{ at: 2, amount: -1 }])).toThrow();
  expect(() =>
    rollingPeak([
      { at: 1, amount: Number.MAX_SAFE_INTEGER },
      { at: 1, amount: 1 },
    ]),
  ).toThrow();
});

function rehearsal() {
  const load = (file: string) =>
    readFileSync(
      join(import.meta.dir, "../../../../examples/rehearsal", file),
      "utf8",
    );
  const status = JSON.parse(load("status.json"));
  const events = load("events.jsonl")
    .trimEnd()
    .split("\n")
    .map((row) => timeline.parse(JSON.parse(row)));
  return { status, events };
}

test("real local rehearsal yields independently measured throughput and debit ceilings", () => {
  const { status, events } = rehearsal();
  const result = forecast(status, events, 24300);
  expect(result.shiftId).toBe(status.shiftId);
  expect(result.settled).toBe(status.accepted + status.blocked);
  expect(result.peak).toEqual({
    requests: 47,
    tokens: 91374,
    pricedUsdMicros: 539844,
    settled: 19,
    accepted: 14,
  });
  expect(
    readLoad(join(import.meta.dir, "../../../../examples/rehearsal"), 24300),
  ).toEqual(result);
  expect(result.projected.scopes).toBe(962);
  expect(result.projected.requests).toBe(2381);
  expect(result.projected.tokens).toBe(4845809);
  expect(result.projected.pricedUsdMicros).toBe(27329603);
  expect(result.unpricedRequests).toBe(98);
});

test("short trials, restarts and draft publication cannot stand in for local load", () => {
  for (const sample of [recording(), recording("draft")])
    expect(() => forecast(sample.status, sample.events, 24300)).toThrow();
});

test("refuse incomplete, reordered and duplicate event streams", () => {
  const { status, events } = rehearsal();
  for (const rows of [
    events.slice(1),
    events.slice(0, -1),
    [events[0], events[2], events[1], ...events.slice(3)],
    [events[0], events[0], ...events.slice(1)],
    events.map((e, i) =>
      i === 9 ? { ...e, shiftId: crypto.randomUUID() } : e,
    ),
  ])
    expect(() => forecast(status, rows, 24300)).toThrow();
});

test("busy periods cannot mask missing heartbeats or a manual command", () => {
  const { status, events } = rehearsal();
  const replacements = events.map((e) =>
    e.kind === "heartbeat" && Date.parse(e.at) - status.created < 60000
      ? { ...e, kind: "state", message: "Controller running" }
      : e,
  );
  expect(() => forecast(status, replacements, 24300)).toThrow();
  const paused = events.map((e) =>
    e.seq === 8 ? { ...e, kind: "command", message: "Pause requested" } : e,
  );
  expect(() => forecast(status, paused, 24300)).toThrow();
});

test("reject a mismatched plan, repeated slot, missing debit or held request", () => {
  const { status, events } = rehearsal();
  const totals = status.totals;
  for (const s of [
    { ...status, digest: fingerprint(null) },
    { ...status, planned: status.planned + 1 },
    { ...status, accepted: status.accepted + 1 },
    { ...status, totals: { ...totals, unknown: 1 } },
    { ...status, totals: { ...totals, tokens: totals.tokens - 1 } },
    { ...status, totals: { ...totals, reservedRequests: 1 } },
  ])
    expect(() => forecast(s, events, 24300)).toThrow();
  const bad = events.map((e) =>
    e.kind === "scope" && e.slot === 1 ? { ...e, slot: 0 } : e,
  );
  expect(() => forecast(status, bad, 24300)).toThrow();
  const skipped = events.map((e) => (e.usage ? { ...e, usage: undefined } : e));
  expect(() => forecast(status, skipped, 24300)).toThrow();
});

test("a rehearsal without price estimates reports unpriced requests", () => {
  const { status, events } = rehearsal();
  const rows = events.map((e) =>
    !e.usage
      ? e
      : {
          ...e,
          usage: {
            ...e.usage,
            estimatedUsdMicros: null,
            coveredUsdMicros: null,
          },
        },
  );
  const unpriced = {
    ...status,
    totals: { ...status.totals, estimatedUsdMicros: 0, coveredUsdMicros: 0 },
  };
  const result = forecast(unpriced, rows, 24300);
  expect(result.unpricedRequests).toBe(status.totals.requests);
  expect(result.projected.pricedUsdMicros).toBeNull();
});
test("usage must come from one settled request on its original slot", () => {
  const { status, events } = rehearsal();
  const first = events.find((e) => e.usage)!;
  const next = events.find(
    (e) => e.usage && e.role === first.role && e.slot !== first.slot,
  )!;
  for (const change of [
    { slot: first.slot, jobId: first.jobId, module: first.module },
    { module: "isWithinInterval" },
    { outcome: "started" },
    { jobId: "bad" },
    { role: "verifier" },
  ])
    expect(() =>
      forecast(
        status,
        events.map((e) => (e === next ? { ...e, ...change } : e)),
        24300,
      ),
    ).toThrow();
});
test("refuse unplanned modules and a missing terminal deadline", () => {
  const { status, events } = rehearsal();
  const changed = events.map((e) =>
    e.kind === "scope" && e.slot === 0
      ? { ...e, module: "isWithinInterval" }
      : e,
  );
  expect(() => forecast(status, changed, 24300)).toThrow();
  const last = { ...events.at(-1), message: "Shift completed" };
  expect(() =>
    forecast(
      { ...status, latest: last },
      [...events.slice(0, -1), last],
      24300,
    ),
  ).toThrow();
});

test("read only complete byte-preserving timeline exports", () => {
  const directory = mkdtempSync(join(import.meta.dir, ".load-"));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  const { status, events } = rehearsal();
  const first = JSON.stringify(events[0]);
  writeFileSync(join(directory, "status.json"), JSON.stringify(status));
  for (const [record, error] of [
    ["", "Unexpected load file"],
    [first, "Truncated timeline"],
    [" ".repeat(16385) + "\n", "Invalid event length"],
    [" " + first + "\n", "Noncanonical export"],
  ]) {
    writeFileSync(join(directory, "events.jsonl"), record);
    expect(() => readLoad(directory, 24300)).toThrow(error);
  }
});
