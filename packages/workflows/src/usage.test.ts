import { expect, test } from "bun:test";
import { usageFor } from "./usage";
test("report only the requested provider's known safe numeric usage", () => {
  const payload = {
    usage: {
      unknown: "value",
      inputTokens: 4,
      outputTokens: -1,
      estimatedUsdMicros: 3.5,
    },
    proposal: {
      usage: { totalTokens: 7, coveredUsdMicros: null, raw: "private" },
    },
  };
  expect(usageFor("meta", payload)).toEqual({ inputTokens: 4 });
  expect(usageFor("tirion", payload)).toEqual({
    totalTokens: 7,
    coveredUsdMicros: null,
  });
  expect(usageFor(undefined, payload)).toBeUndefined();
  expect(usageFor("meta", null)).toBeUndefined();
  expect(usageFor("tirion", {})).toBeUndefined();
});
