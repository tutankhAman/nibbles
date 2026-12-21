import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import type { TimelineEvent } from "../../../packages/contracts/src/timeline";
import { Activity, timedSteps } from "./activity";

const events: TimelineEvent[] = readFileSync(
  new URL("../../../examples/draft/events.jsonl", import.meta.url),
  "utf8",
)
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line));

function render(events: TimelineEvent[]) {
  return renderToStaticMarkup(<Activity events={events} onOpen={() => {}} />);
}

test("timedSteps selects only timed step completions from the draft", () => {
  expect(events).toHaveLength(63);
  const steps = timedSteps(events);
  expect(steps.map((step) => step.seq)).toEqual([
    7, 9, 13, 16, 19, 23, 27, 31, 34, 36, 38, 41, 50,
  ]);
  expect(steps.find((step) => step.seq === 31)?.durationMs).toBe(12405);
});

test("timedSteps orders overlapping pages and deduplicates by shift and sequence", () => {
  const pages = [...events.slice(20), ...events.slice(0, 40)].reverse();
  expect(timedSteps(pages)).toEqual(timedSteps(events));
  const step = events[30]!;
  const other = { ...step, shiftId: "a7df525b-fde9-4413-8276-72e132870aca" };
  expect(timedSteps([step, other, { ...step }])).toHaveLength(2);
});

test("timedSteps ignores controllers, heartbeats, starts and skips even with durations", () => {
  const step = events[30]!;
  expect(
    timedSteps([
      { ...step, seq: 1, role: "controller" },
      { ...step, seq: 2, kind: "heartbeat" },
      { ...step, seq: 3, outcome: "started" },
      { ...step, seq: 4, outcome: "skipped" },
    ]),
  ).toEqual([]);
});

test("Activity renders the shift roles, log action and native timing table", () => {
  const html = render(events);
  expect(html).toMatch(/<h[1-6]\b[^>]*>Shift activity<\/h[1-6]>/);
  for (const label of [
    "Planner",
    "Investigator",
    "Tirion",
    "Verifier",
    "Publisher",
    "View log",
  ]) {
    expect(html).toContain(label);
  }
  const details = html.match(/<details\b[^>]*>[\s\S]*?<\/details>/)?.[0] ?? "";
  expect(details).toMatch(/<summary\b[^>]*>Show timings<\/summary>/);
  const table = details.match(/<table\b[^>]*>[\s\S]*?<\/table>/)?.[0] ?? "";
  expect(table).toContain("Replay survivor and test patch");
  expect(table).toContain("Prepare test patch");
  expect(table).toMatch(/12\.4\s*s/);
  expect(table).toMatch(/952\s*ms/);
  expect(table).not.toContain("Controller running");
});

test("Activity waits without fabricating timings when no steps have completed", () => {
  for (const input of [[], events.slice(0, 6)]) {
    const html = render(input);
    expect(html).toContain("Waiting for a timed step");
    expect(html).not.toContain("Run original tests");
    expect(html).not.toMatch(
      /<rect\b|role="progressbar"|\bwidth:\s*\d+(?:\.\d+)?%/,
    );
  }
});
