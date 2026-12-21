import type { Database } from "bun:sqlite";
export { ledgerSql } from "./schema";

export type Limits = { requests: number; tokens: number; prs: number };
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
  deadline: number;
};
type Admission =
  | { kind: "claimed"; claim: Claim }
  | { kind: "cached"; ref: string }
  | { kind: "busy" | "held" | "exhausted" | "expired" | "limited" };
type Attempt = {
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
function count(value: number) {
  if (!Number.isSafeInteger(value) || value < 0)
    throw Error("Invalid ledger count");
}
function time(value: number) {
  count(value);
  if (value > 8_640_000_000_000_000) throw Error("Invalid ledger timestamp");
}
function expiry(now: number, deadline: number) {
  return Math.min(now + 30_000, deadline);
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
      SELECT generation,attempt,digest,state,deadline,seen,expires,ref
      FROM ledger_attempts WHERE shift_id=? AND job_id=? ORDER BY attempt DESC LIMIT 1
    `,
      )
      .safeIntegers(false)
      .get(shiftId, jobId);
  }

  ref(shiftId: string, jobId: string): string | undefined {
    return this.latest(shiftId, jobId)?.ref ?? undefined;
  }

  begin(input: Input): Admission {
    const { shiftId, jobId, digest, now, deadline } = input;
    [shiftId, jobId, digest].forEach(text);
    time(now);
    time(deadline);
    return this.write<Admission>(() => {
      this.limits(shiftId);
      const previous = this.latest(shiftId, jobId);
      if (
        previous &&
        (previous.digest !== digest || previous.deadline !== deadline)
      )
        throw Error("Job identity changed");
      if (previous?.ref) return { kind: "cached", ref: previous.ref };
      if (previous?.state === "active" && now >= previous.expires)
        this.release(previous.generation, now);
      else if (previous?.state === "active") return { kind: "busy" };
      if (now >= deadline) return { kind: "expired" };
      const attempt = (previous?.attempt ?? 0) + 1;
      if (attempt > 3) return { kind: "exhausted" };
      const result = this.db
        .query(
          `
        INSERT INTO ledger_attempts(shift_id,job_id,digest,attempt,state,started_at,seen,expires,deadline)
        VALUES(?,?,?,?,'active',?,?,?,?)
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
    if (!accepted) throw Error("Inactive or expired claim");
  }

  finish(claim: Claim, now: number, ref: string): void {
    text(ref);
    this.settle(claim, now, (row) => {
      this.db
        .query(
          "UPDATE ledger_attempts SET state='done',seen=?,ref=? WHERE generation=?",
        )
        .run(now, ref, row.generation);
    });
  }

  private release(generation: number, now: number) {
    this.db
      .query(
        "UPDATE ledger_attempts SET state='failed',seen=? WHERE generation=?",
      )
      .run(now, generation);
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
          .query(
            `
      UPDATE ledger_attempts SET state='failed',seen=MAX(seen,?)
      WHERE shift_id=? AND state='active'
    `,
          )
          .run(now, shiftId).changes,
    );
  }
}
