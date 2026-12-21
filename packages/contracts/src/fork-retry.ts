// The two waits together span a brief link reset. No model call is reserved yet.
const retryBounds = {
  2: { min: 7500, width: 500 },
  3: { min: 15000, width: 1000 },
} as const;

export function forkRetryDelay(attempt: 2 | 3, sample: number): number {
  if (!(sample >= 0 && sample < 1)) {
    throw new RangeError("Sample must be in [0, 1)");
  }
  const { min, width } = retryBounds[attempt];
  return min + Math.floor(sample * width);
}

export function validForkRetryDelay(attempt: number, delayMs: number): boolean {
  if (attempt !== 2 && attempt !== 3) return false;
  const { min, width } = retryBounds[attempt];
  return Number.isInteger(delayMs) && delayMs >= min && delayMs < min + width;
}
