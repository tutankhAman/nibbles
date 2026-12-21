import { expect, test } from "bun:test";
import { AccountedRejection } from "./rejection";

test("only complete provider usage can account for rejected output", () => {
  const usage = { inputTokens: 10, outputTokens: 0, coveredUsdMicros: null };
  const error = new AccountedRejection("tirion", usage);
  expect(error.message).toBe("Invalid proposal");
  usage.inputTokens = 42;
  expect(error.usage.inputTokens).toBe(10);
  expect(new AccountedRejection("meta", { totalTokens: 335 })).toBeInstanceOf(
    Error,
  );
  for (const partial of [
    {},
    { inputTokens: 1 },
    { inputTokens: 0, outputTokens: -1 },
    { totalTokens: NaN },
    { totalTokens: 3, rawOutput: "private" },
  ]) {
    expect(
      () => new AccountedRejection("meta", partial as { totalTokens: number }),
    ).toThrow(/^Missing provider receipt$/);
  }
});

test("a contradictory or overflowing breakdown can never release a reservation", () => {
  for (const usage of [
    { inputTokens: 100, outputTokens: 20, totalTokens: 0 },
    { inputTokens: 100, outputTokens: 20, totalTokens: 119 },
    { inputTokens: 100, reasoningTokens: 16, totalTokens: 110 },
    { outputTokens: 20, totalTokens: 19 },
    { inputTokens: Number.MAX_SAFE_INTEGER, outputTokens: 1 },
  ])
    expect(() => new AccountedRejection("meta", usage)).toThrow(
      "Missing provider receipt",
    );
  expect(
    new AccountedRejection("meta", {
      inputTokens: 100,
      outputTokens: 2,
      reasoningTokens: 18,
      totalTokens: 120,
    }).usage.totalTokens,
  ).toBe(120);
});
