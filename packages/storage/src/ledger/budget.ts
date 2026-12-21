import { consistentTokens } from "../../../contracts/src/tokens";
import type { Database } from "bun:sqlite";

export type Charge = "meta" | "tirion" | "pr" | "push";
export type Limits = { requests: number; tokens: number; prs: number };
export type Usage = {
  inputTokens?: number;
  outputTokens?: number;
  reasoningTokens?: number;
  totalTokens?: number;
  estimatedUsdMicros?: number | null;
  coveredUsdMicros?: number | null;
};
export type Totals = Limits & {
  reservedRequests: number;
  reservedTokens: number;
  reservedPrs: number;
  unknown: number;
  estimatedUsdMicros: number;
  coveredUsdMicros: number;
};
export type Reservation = { charge: Charge | null; maxTokens: number };

export function count(value: number) {
  if (!Number.isSafeInteger(value) || value < 0)
    throw Error("Invalid ledger count");
}
export function reservation(charge?: Charge, maxTokens = 0): Reservation {
  count(maxTokens);
  if (
    charge !== undefined &&
    !["meta", "tirion", "pr", "push"].includes(charge)
  )
    throw Error("Invalid charge");
  const isModel = charge === "meta" || charge === "tirion";
  if (isModel ? maxTokens === 0 : maxTokens !== 0)
    throw Error("Invalid token reservation");
  return { charge: charge ?? null, maxTokens };
}

// Reservations and actuals derive from the same attempts, including ambiguous writes.
export function balance(db: Database, shiftId: string) {
  const row = db
    .query<Totals & { overrun: number }, [string]>(
      `
   SELECT count(*) FILTER(WHERE state='done' AND max_tokens>0) AS requests,
     coalesce(sum(total_tokens),0) AS tokens,
     count(*) FILTER(WHERE state='done' AND charge='pr') AS prs,
     count(*) FILTER(WHERE state!='done' AND max_tokens>0) AS reservedRequests,
     coalesce(sum(max_tokens) FILTER(WHERE state!='done'),0) AS reservedTokens,
     count(*) FILTER(WHERE state!='done' AND charge='pr') AS reservedPrs,
     count(*) FILTER(WHERE state='held') AS unknown,
     coalesce(sum(estimated_micros),0) AS estimatedUsdMicros,
     coalesce(sum(covered_micros),0) AS coveredUsdMicros,
     count(*) FILTER(WHERE total_tokens>max_tokens) AS overrun
   FROM ledger_attempts WHERE shift_id=? AND charge IS NOT NULL
 `,
    )
    .safeIntegers(false)
    .get(shiftId)!;
  Object.values(row).forEach(count);
  return row;
}

export function allowed(
  db: Database,
  shiftId: string,
  { charge, maxTokens }: Reservation,
  limits: Limits,
) {
  if (!charge || charge === "push") return true;
  const b = balance(db, shiftId);
  if (charge === "pr") return b.prs + b.reservedPrs < limits.prs;
  return (
    !b.overrun &&
    b.requests + b.reservedRequests < limits.requests &&
    maxTokens <= limits.tokens - b.tokens - b.reservedTokens
  );
}

export function actualTokens(maxTokens: number, usage: Usage) {
  const parts = [
    usage.inputTokens,
    usage.outputTokens,
    usage.reasoningTokens,
  ].filter((x) => x !== undefined);
  parts.forEach(count);
  const sum = parts.reduce((a, b) => a + b, 0);
  count(sum);
  if (usage.totalTokens !== undefined) {
    count(usage.totalTokens);
    if (!consistentTokens(usage)) throw Error("Conflicting provider totals");
    return usage.totalTokens;
  }
  if (usage.inputTokens !== undefined && usage.outputTokens !== undefined)
    return sum;
  // A partial breakdown gives a lower bound, never permission to spend the rest.
  return Math.max(maxTokens, sum);
}

export function commitResult(
  db: Database,
  job: { generation: number; maxTokens: number },
  ref: string,
  now: number | null,
  usage: Usage = {},
) {
  const { estimatedUsdMicros: estimate, coveredUsdMicros: covered } = usage;
  if (estimate != null) count(estimate);
  if (covered != null) count(covered);
  const total = actualTokens(job.maxTokens, usage);
  if (!job.maxTokens && (total || estimate || covered))
    throw Error("Unexpected usage");
  db.query(
    `
  UPDATE ledger_attempts SET state='done',ref=?,seen=coalesce(?,seen),
  input_tokens=?,output_tokens=?,reasoning_tokens=?,total_tokens=?,
  estimated_micros=?,covered_micros=? WHERE generation=?
 `,
  ).run(
    ref,
    now,
    usage.inputTokens ?? null,
    usage.outputTokens ?? null,
    usage.reasoningTokens ?? null,
    total,
    estimate ?? null,
    covered ?? null,
    job.generation,
  );
}
