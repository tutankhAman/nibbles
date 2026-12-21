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
