// The two waits together span a brief link reset. No model call is reserved yet.
const ranges = {
  2: [7500, 8000],
  3: [15000, 16000],
} as const;

export function validForkRetryDelay(attempt: number, delayMs: number): boolean {
  if (attempt !== 2 && attempt !== 3) return false;
  const [min, max] = ranges[attempt];
  return Number.isInteger(delayMs) && delayMs >= min && delayMs < max;
}

export function forkRetryDelay(
  attempt: 2 | 3,
  draw: (min: number, max: number) => number,
): number {
  const [min, max] = ranges[attempt];
  const delayMs = draw(min, max);
  if (!validForkRetryDelay(attempt, delayMs)) {
    throw new RangeError("Invalid retry delay");
  }
  return delayMs;
}
