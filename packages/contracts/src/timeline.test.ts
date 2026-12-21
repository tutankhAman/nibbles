import { expect, test } from "bun:test";
import { timeline } from "./timeline";

const base = {
  version: 1,
  shiftId: crypto.randomUUID(),
  seq: 1,
  attempt: 1,
  at: "2026-12-21T05:00:01.020Z",
  jobId: "0.scan",
  inputDigest: "a".repeat(64),
  role: "investigator",
  outcome: "started",
  kind: "step",
  message: "Rank surviving mutations",
  slot: 0,
  module: "isWithinInterval",
  timezone: "UTC",
} as const;
test("logs allow curated metadata and reject raw commands, private paths and credentials", () => {
  expect(timeline.parse(base)).toEqual(base);
  expect(
    timeline.safeParse({
      ...base,
      role: "controller",
      kind: "command",
      message: "Pause requested",
    }).success,
  ).toBeTrue();
  for (const change of [
    { prompt: "private" },
    { message: "/Users/test/dev" },
    { message: "Bearer abc" },
    { message: "GITHUB_TOKEN=abc" },
    { message: "x\ny" },
    { message: "git@host" },
    { seq: 0 },
    { resultRef: "broken" },
    { at: "bad" },
    { usage: { outputTokens: -2 } },
    { usage: { raw: "details" } },
    { checkpoint: -1 },
    { timezone: "bad" },
  ]) {
    expect(timeline.safeParse({ ...base, ...change }).success).toBeFalse();
  }
});
