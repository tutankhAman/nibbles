import type { Database } from "bun:sqlite";
import {
  allowed,
  balance,
  commitResult,
  count,
  reservation,
  type Charge,
  type Limits,
  type Reservation,
  type Totals,
  type Usage,
} from "./budget";
export { ledgerSql } from "./schema";
export type { Charge, Limits, Totals, Usage } from "./budget";
export type Claim = {
  shiftId: string;
  jobId: string;
  generation: number;
  attempt: number;
};
type Input = {
  shiftId: string;
  jobId: string;
  digest: string;
  now: number;
  charge?: Charge;
  maxTokens?: number;
  deadline: number;
};
type Admission =
  | { kind: "claimed"; claim: Claim }
  | { kind: "cached"; ref: string }
  | { kind: "busy" | "held" | "exhausted" | "expired" | "limited" };
type Attempt = Reservation & {
  generation: number;
  attempt: number;
  digest: string;
  state: "active" | "failed" | "held" | "done";
  deadline: number;
  seen: number;
  expires: number;
  ref: string | null;
};

function text(value: string) {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    !value.isWellFormed() ||
    /\p{Cc}/u.test(value)
  )
    throw Error("Invalid ledger identifier");
}
function time(value: number) {
  count(value);
  if (value > 8_640_000_000_000_000) throw Error("Invalid ledger timestamp");
}
function sameJob(previous: Attempt, input: Input, cost: Reservation) {
  if (
    previous.digest !== input.digest ||
    previous.deadline !== input.deadline ||
    previous.charge !== cost.charge ||
    previous.maxTokens !== cost.maxTokens
  )
    throw Error("Job identity changed");
}

const releaseSql =
  "UPDATE ledger_attempts SET state=CASE WHEN charge IS NULL THEN 'failed' ELSE 'held' END,seen=MAX(seen,?)";

function expiry(now: number, deadline: number) {
  return Math.min(now + 30_000, deadline);
}

export class LeaseLostError extends Error {
  constructor() {
    super("Inactive or expired claim");
  }
}

export class Ledger {
  constructor(private readonly db: Database) {}

  private write<T>(action: () => T) {
    return this.db.transaction(action).immediate();
  }

  private limits(shiftId: string) {
    const row = this.db
      .query<Limits, [string]>(
        "SELECT requests,tokens,prs FROM ledger_limits WHERE shift_id=?",
      )
      .safeIntegers(false)
      .get(shiftId);
    if (!row) throw Error("Unconfigured shift");
    return row;
  }

  configure(shiftId: string, limits: Limits): void {
    text(shiftId);
    const { requests, tokens, prs } = limits;
    [requests, tokens, prs].forEach(count);
    this.write(() => {
      this.db
        .query(
          "INSERT INTO ledger_limits(shift_id,requests,tokens,prs) VALUES(?,?,?,?) ON CONFLICT(shift_id) DO NOTHING",
        )
        .run(shiftId, requests, tokens, prs);
      const saved = this.limits(shiftId);
      if (
        saved.requests !== requests ||
        saved.tokens !== tokens ||
        saved.prs !== prs
      )
        throw Error("Shift limits changed");
    });
  }

  private latest(shiftId: string, jobId: string) {
    return this.db
      .query<Attempt, [string, string]>(
        `
      SELECT generation,attempt,digest,state,deadline,seen,expires,ref,charge,max_tokens AS maxTokens
      FROM ledger_attempts WHERE shift_id=? AND job_id=? ORDER BY attempt DESC LIMIT 1
    `,
      )
      .safeIntegers(false)
      .get(shiftId, jobId);
  }

  intent(shiftId: string, jobId: string) {
    const row = this.latest(shiftId, jobId);
    if (!row) return;
    const { state, digest, charge } = row;
    return { state, digest, charge };
  }
  // This read can rule out work before I/O. Only begin() can reserve it.
  canReserveModel(
    shiftId: string,
    charge: "meta" | "tirion",
    maxTokens: number,
  ) {
    return allowed(
      this.db,
      shiftId,
      reservation(charge, maxTokens),
      this.limits(shiftId),
    );
  }
  heldModel(shiftId: string) {
    return !!this.db
      .query(
        "SELECT 1 FROM ledger_attempts WHERE shift_id=? AND state='held' AND max_tokens>0 LIMIT 1",
      )
      .get(shiftId);
  }
  ref(shiftId: string, jobId: string): string | undefined {
    return this.latest(shiftId, jobId)?.ref ?? undefined;
  }

  totals(shiftId: string): Totals {
    this.limits(shiftId);
    const { overrun: _, ...totals } = balance(this.db, shiftId);
    return totals;
  }

  private prior(input: Input, cost: Reservation): Admission | number {
    const { shiftId, jobId, now, deadline } = input;
    const previous = this.latest(shiftId, jobId);
    if (!previous) return now >= deadline ? { kind: "expired" } : 1;
    sameJob(previous, input, cost);
    if (previous.ref) return { kind: "cached", ref: previous.ref };
    if (previous.state === "active") return { kind: "busy" };
    if (previous.charge) return { kind: "held" };
    if (now >= deadline) return { kind: "expired" };
    if (previous.attempt >= 3) return { kind: "exhausted" };
    return previous.attempt + 1;
  }

  begin(input: Input): Admission {
    const { shiftId, jobId, digest, now, deadline } = input;
    [shiftId, jobId, digest].forEach(text);
    time(now);
    time(deadline);
    const cost = reservation(input.charge, input.maxTokens);
    return this.write<Admission>(() => {
      const limits = this.limits(shiftId);
      this.db
        .query(
          releaseSql + " WHERE shift_id=? AND state='active' AND expires<=?",
        )
        .run(now, shiftId, now);
      const attempt = this.prior(input, cost);
      if (typeof attempt !== "number") return attempt;
      if (!allowed(this.db, shiftId, cost, limits)) return { kind: "limited" };
      const result = this.db
        .query(
          `
        INSERT INTO ledger_attempts(shift_id,job_id,digest,attempt,state,started_at,seen,expires,deadline,charge,max_tokens)
        VALUES(?,?,?,?,'active',?,?,?,?,?,?)
      `,
        )
        .run(
          shiftId,
          jobId,
          digest,
          attempt,
          now,
          now,
          expiry(now, deadline),
          deadline,
          cost.charge,
          cost.maxTokens,
        );
      const generation = Number(result.lastInsertRowid);
      count(generation);
      return {
        kind: "claimed",
        claim: { shiftId, jobId, generation, attempt },
      };
    });
  }

  private current(claim: Claim, now: number) {
    time(now);
    const row = this.latest(claim.shiftId, claim.jobId);
    if (
      row?.state !== "active" ||
      row.generation !== claim.generation ||
      row.attempt !== claim.attempt ||
      now < row.seen
    )
      return;
    if (now < row.expires) return row;
    this.release(row.generation, now);
  }

  heartbeat(claim: Claim, now: number): boolean {
    return this.write(() => {
      const row = this.current(claim, now);
      if (!row) return false;
      this.db
        .query(
          "UPDATE ledger_attempts SET seen=?, expires=? WHERE generation=?",
        )
        .run(now, expiry(now, row.deadline), row.generation);
      return true;
    });
  }

  private settle(claim: Claim, now: number, action: (row: Attempt) => void) {
    const accepted = this.write(() => {
      const row = this.current(claim, now);
      if (!row) return false;
      action(row);
      return true;
    });
    if (!accepted) throw new LeaseLostError();
  }

  finish(claim: Claim, now: number, ref: string, usage?: Usage): void {
    text(ref);
    this.settle(claim, now, (row) =>
      commitResult(this.db, row, ref, now, usage),
    );
  }

  reconcile(
    shiftId: string,
    jobId: string,
    digest: string,
    ref: string,
    usage?: Usage,
  ): void {
    [shiftId, jobId, digest, ref].forEach(text);
    this.write(() => {
      const row = this.latest(shiftId, jobId);
      if (row?.state !== "held" || row.digest !== digest)
        throw Error("No matching held operation");
      commitResult(this.db, row, ref, null, usage);
    });
  }

  private release(generation: number, now: number) {
    this.db.query(releaseSql + " WHERE generation=?").run(now, generation);
  }

  fail(claim: Claim, now: number): void {
    this.settle(claim, now, (row) => this.release(row.generation, now));
  }

  recover(shiftId: string, now: number): number {
    time(now);
    text(shiftId);
    return this.write(
      () =>
        this.db
          .query(releaseSql + " WHERE shift_id=? AND state='active'")
          .run(now, shiftId).changes,
    );
  }
}
