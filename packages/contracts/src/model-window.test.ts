import { describe, expect, test } from "bun:test";
import { modelSkipReason } from "./model-window";

const cases = [
  ["meta", 20_000, "Meta request skipped, 20 seconds or less available"],
  ["tirion", 105_000, "Tirion request skipped, 105 seconds or less available"],
] as const;

for (const [provider, requiredMs, message] of cases) {
  describe(provider, () => {
    const timing = {
      wallDeadlineMs: 1_000_000 + requiredMs,
      monotonicDeadlineMs: 10_000 + requiredMs,
      wallNowMs: 999_999,
      monotonicNowMs: 10_000,
    };

    test("skips at the exact boundary on either clock", () => {
      expect(modelSkipReason(provider, timing)).toBe(message);
      expect(
        modelSkipReason(provider, {
          ...timing,
          wallNowMs: 1_000_000,
          monotonicNowMs: 9_999,
        }),
      ).toBe(message);
    });

    test("admits a fraction above the boundary", () => {
      expect(
        modelSkipReason(provider, {
          ...timing,
          monotonicNowMs: 9_999.75,
        }),
      ).toBeUndefined();
    });

    test("skips a fraction below the boundary", () => {
      expect(
        modelSkipReason(provider, {
          ...timing,
          monotonicNowMs: 10_000.25,
        }),
      ).toBe(message);
    });

    test("a forward wall jump can independently force a skip", () => {
      expect(
        modelSkipReason(provider, {
          ...timing,
          wallNowMs: 1_005_000,
          monotonicNowMs: 9_000,
        }),
      ).toBe(message);
    });

    test("an elapsed-time jump forces a skip despite a backward wall jump", () => {
      expect(
        modelSkipReason(provider, {
          ...timing,
          wallNowMs: 990_000,
          monotonicNowMs: 15_000,
        }),
      ).toBe(message);
    });
  });
}
