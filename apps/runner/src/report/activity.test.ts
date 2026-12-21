import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { timeline } from "../../../../packages/contracts/src/timeline";
import type { ProjectInput } from "./schema";
import { inspectActivity } from "./activity";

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
  expect(scopes.get(0)).toEqual(events[49]);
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
