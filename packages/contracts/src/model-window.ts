export const modelWindows = {
  meta: { label: "Meta", timeoutMs: 15_000 },
  tirion: { label: "Tirion", timeoutMs: 100_000 },
} as const;

// Reserve time to persist a provider receipt before the hard stop.
const settlementMs = 5_000;

export type Charge = keyof typeof modelWindows;

export const modelReserve = {
  meta: 8192,
  tirion: 220000,
} as const satisfies Record<Charge, number>;

interface Timing {
  wallDeadlineMs: number;
  monotonicDeadlineMs: number;
  wallNowMs: number;
  monotonicNowMs: number;
}

export function modelSkipReason(
  provider: Charge,
  timing: Timing,
): string | undefined {
  const { label, timeoutMs } = modelWindows[provider];
  const requiredMs = timeoutMs + settlementMs;
  const remainingMs = Math.min(
    timing.wallDeadlineMs - timing.wallNowMs,
    timing.monotonicDeadlineMs - timing.monotonicNowMs,
  );

  if (remainingMs <= requiredMs) {
    return `${label} request skipped, ${requiredMs / 1000} seconds or less available`;
  }
}
