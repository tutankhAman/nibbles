import { rollingPeak, estimateLimit } from "./window";
import { loadStatus, verifyWindow, tokenCount } from "./forecast-input";
import { timeline } from "../../../../packages/contracts/src/timeline";
import { modelReserve } from "../../../../packages/contracts/src/model-window";

type Point = { at: number; amount: number };

function checked(value: number): number {
  if (!Number.isSafeInteger(value)) throw new Error("Unsafe integer");
  return value;
}

function total(points: readonly Point[]): number {
  return points.reduce((sum, point) => checked(sum + point.amount), 0);
}

export function forecast(
  raw: unknown,
  rows: Iterable<unknown>,
  seconds: number,
) {
  const status = loadStatus(raw);
  const events = Array.from(rows, (row) => timeline.parse(row));
  const { unpricedRequests } = verifyWindow(status, events);

  const scopes: Point[] = [];
  const accepted: Point[] = [];
  const requests: Point[] = [];
  const tokens: Point[] = [];
  const prices: Point[] = [];
  const receipts = new Set<string>();
  let blocked = 0;

  for (const event of events) {
    const { kind, outcome, usage, jobId } = event;
    const at = Date.parse(event.at);

    if (kind === "scope") {
      scopes.push({ at, amount: 1 });
      if (outcome === "succeeded") accepted.push({ at, amount: 1 });
      else blocked++;
      continue;
    }

    if (!usage) continue;

    if (receipts.has(jobId)) throw new Error(`Duplicate receipt: ${jobId}`);
    receipts.add(jobId);
    requests.push({ at, amount: 1 });
    tokens.push({ at, amount: tokenCount(event, status) });

    const price = usage.estimatedUsdMicros;
    if (price != null) prices.push({ at, amount: price });
  }

  if (
    requests.length !== status.totals.requests ||
    total(tokens) !== status.totals.tokens ||
    accepted.length !== status.accepted ||
    blocked !== status.blocked
  ) {
    throw new Error("Event totals disagree with status");
  }

  const peak = {
    settled: rollingPeak(scopes),
    accepted: rollingPeak(accepted),
    requests: rollingPeak(requests),
    tokens: rollingPeak(tokens),
    pricedUsdMicros: rollingPeak(prices),
  };

  function project(amount: number, reserve = 0): number {
    return checked(estimateLimit(amount, seconds) + reserve);
  }

  return {
    shiftId: status.shiftId,
    settled: scopes.length,
    unpricedRequests,
    peak,
    projected: {
      scopes: project(peak.settled),
      requests: project(peak.requests, 1),
      tokens: project(peak.tokens, modelReserve.tirion),
      pricedUsdMicros:
        prices.length === 0 ? null : project(peak.pricedUsdMicros),
    },
  };
}
