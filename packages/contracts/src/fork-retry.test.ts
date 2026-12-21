import { test, expect } from "bun:test";
import { forkRetryDelay, validForkRetryDelay } from "./fork-retry";

test("fork retries use two nonoverlapping jitter ranges with a bounded total", () => {
  for (const [attempt, low, high] of [
    [2, 7500, 7999],
    [3, 15000, 15999],
  ] as const) {
    expect(forkRetryDelay(attempt, 0)).toBe(low);
    expect(forkRetryDelay(attempt, 1 - Number.EPSILON)).toBe(high);
    expect(forkRetryDelay(attempt, 0.5)).toBe((low + high + 1) / 2);
    for (const value of [low, high])
      expect(validForkRetryDelay(attempt, value)).toBeTrue();
    for (const value of [low - 1, low + 0.5, high + 1, Number.NaN, Infinity])
      expect(validForkRetryDelay(attempt, value)).toBeFalse();
  }
  for (const attempt of [0, 1, 2.5, 4])
    expect(validForkRetryDelay(attempt, 7500)).toBeFalse();
  for (const sample of [-1, 1, Number.NaN, Infinity])
    expect(() => forkRetryDelay(2, sample)).toThrow(RangeError);
});
