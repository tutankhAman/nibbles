type Breakdown = {
  inputTokens?: number;
  outputTokens?: number;
  reasoningTokens?: number;
  totalTokens?: number;
};

// Some providers include reasoning in their output count. Never double count it in the lower bound.
export function consistentTokens({
  inputTokens = 0,
  outputTokens = 0,
  reasoningTokens = 0,
  totalTokens,
}: Breakdown) {
  return (
    Number.isSafeInteger(inputTokens + outputTokens + reasoningTokens) &&
    (totalTokens === undefined ||
      totalTokens >= inputTokens + Math.max(outputTokens, reasoningTokens))
  );
}
