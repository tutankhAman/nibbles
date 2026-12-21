export function rollingPeak(
  points: readonly { at: number; amount: number }[],
): number {
  let left = 0;
  let sum = 0;
  let peak = 0;
  let previousAt = -1;

  for (const { at, amount } of points) {
    if (!Number.isSafeInteger(at) || at < 0) {
      throw new RangeError("Timestamp must be a nonnegative safe integer");
    }
    if (!Number.isSafeInteger(amount) || amount < 0) {
      throw new RangeError("Amount must be a nonnegative safe integer");
    }
    if (at < previousAt) {
      throw new RangeError("Points must be sorted by timestamp");
    }
    previousAt = at;

    const cutoff = at - 600000;
    while (points[left].at <= cutoff) {
      sum -= points[left].amount;
      left++;
    }

    if (amount > Number.MAX_SAFE_INTEGER - sum) {
      throw new RangeError("Window sum exceeds the safe integer range");
    }
    sum += amount;
    peak = Math.max(peak, sum);
  }

  return peak;
}

export function estimateLimit(amount: number, seconds: number): number {
  if (!Number.isSafeInteger(amount) || amount < 0) {
    throw new RangeError("Amount must be a nonnegative safe integer");
  }
  if (!Number.isSafeInteger(seconds) || seconds < 1 || seconds > 86400) {
    throw new RangeError("Seconds must be an integer from 1 through 86400");
  }

  // 1.25 / 600 = 1 / 480. Use exact integer ceiling division.
  const limit = (BigInt(amount) * BigInt(seconds) + 479n) / 480n;
  if (limit > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError("Estimated limit exceeds the safe integer range");
  }
  return Number(limit);
}
