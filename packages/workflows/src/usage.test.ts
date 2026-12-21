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

test("null token counts stay absent while nullable cost fields remain visible", () => {
  const usage = {
    inputTokens: 3,
    outputTokens: null,
    reasoningTokens: null,
    totalTokens: null,
    coveredUsdMicros: null,
    estimatedUsdMicros: null,
  };
  const visible = {
    inputTokens: 3,
    coveredUsdMicros: null,
    estimatedUsdMicros: null,
  };
  expect(usageFor("meta", { usage })).toEqual(visible);
  expect(usageFor("tirion", { proposal: { usage } })).toEqual(visible);
});
