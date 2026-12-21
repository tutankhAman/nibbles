import { expect, test } from "bun:test";
import { forkRetryDelay, validForkRetryDelay } from "./fork-retry";

for (const [attempt, min, max] of [
  [2, 7500, 8000],
  [3, 15000, 16000],
] as const) {
  test(`attempt ${attempt} accepts both integer bounds`, () => {
    for (const value of [min, max - 1]) {
      const delay = forkRetryDelay(attempt, (low, high) => {
        expect([low, high]).toEqual([min, max]);
        return value;
      });
      expect(delay).toBe(value);
      expect(validForkRetryDelay(attempt, value)).toBe(true);
    }
  });

  test(`attempt ${attempt} rejects invalid delays`, () => {
    for (const value of [min - 1, max, min + 0.5, NaN, Infinity, -Infinity]) {
      expect(validForkRetryDelay(attempt, value)).toBe(false);
      expect(() => forkRetryDelay(attempt, () => value)).toThrow(RangeError);
    }
  });
}

test("rejects unsupported attempts", () => {
  for (const attempt of [0, 1, 2.5, 4, NaN, Infinity]) {
    expect(validForkRetryDelay(attempt, 7500)).toBe(false);
    expect(validForkRetryDelay(attempt, 15000)).toBe(false);
  }
});
