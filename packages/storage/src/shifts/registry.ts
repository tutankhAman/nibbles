import type { Database } from "bun:sqlite";
import { z } from "zod";
import {
  fingerprint,
  forkBase,
  planSchema,
  target,
  workCount,
  type Plan,
} from "../../../contracts/src";
import { timeline, type TimelineEvent } from "../../../contracts/src/timeline";
import { Ledger } from "../ledger";
import { initial, type Lifecycle, type State } from "./lifecycle";
import { activeFilter } from "./schema";
import {
  scheduledWork,
  scheduleSchema,
  validSchedule,
  type Schedule,
} from "./schedule";
export { shiftSql } from "./schema";
export type Receipt = {
  kind: "accepted" | "existing" | "conflict";
  shiftId: string;
  revision: number;
  state: State;
};
export type Snapshot = Lifecycle & {
  shiftId: string;
  repo: number;
  plan: Plan;
  schedule?: Schedule;
  digest: string;
  revision: number;
  created: number;
  deadline: number;
  updated: number;
  heartbeat: number;
  ended: number | null;
  slot: number;
  epoch: number;
  planned: number;
  accepted: number;
  blocked: number;
};
type Row = Omit<Snapshot, "plan" | "schedule"> & {
  plan: string;
  schedule?: string | null;
};
type Core =
  "shiftId" | "at" | "version" | "module" | "slot" | "timezone" | "seq";
type EventData = Partial<Omit<TimelineEvent, Core>> &
  Pick<TimelineEvent, "kind" | "message">;
const requestKey = z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/);
const natural = z.int().nonnegative();
const pageSize = z.int().min(1).max(300);

function decode({ schedule: raw, ...row }: Row): Snapshot {
  const plan = planSchema.parse(JSON.parse(row.plan));
  const schedule =
    raw == null ? undefined : scheduleSchema.parse(JSON.parse(raw));
  if (
    !validSchedule({ plan, schedule }) ||
    row.repo !== plan.target.repoId ||
    row.planned !== workCount(plan) ||
    row.digest !== fingerprint(plan) ||
    row.deadline !== row.created + plan.durationSec * 1000
  )
    throw Error("Invalid shift");
  return schedule ? { ...row, plan, schedule } : { ...row, plan };
}
export function receipt(
  { shiftId, state, revision }: Snapshot,
  kind: Receipt["kind"] = "accepted",
): Receipt {
  return { kind, shiftId, revision, state };
}
export class Registry {
  readonly ledger: Ledger;
  constructor(readonly db: Database) {
    this.ledger = new Ledger(db);
  }
  atomic<T>(fn: () => T) {
    return this.db.transaction(fn).immediate();
  }
  get(id: string) {
    const row = this.db
      .query<Row, [string]>("SELECT * FROM shifts WHERE shiftId=?")
      .get(id);
    if (!row) throw Error("Unknown shift");
    return decode(row);
  }
  active() {
    const row = this.db
      .query<Row, [number]>(
        `SELECT * FROM shifts WHERE repo=? AND ${activeFilter}`,
      )
      .get(target.repoId);
    return row ? decode(row) : null;
  }
  page(offset = 0, limit = 25) {
    return this.db
      .query<Row, [number, number]>(
        "SELECT * FROM shifts ORDER BY created DESC,shiftId LIMIT ? OFFSET ?",
      )
      .all(pageSize.parse(limit), natural.parse(offset))
      .map(decode);
  }
  events(id: string, after = 0, limit = 100): TimelineEvent[] {
    return this.db
      .query<{ event: string }, [string, number, number]>(
        "SELECT event FROM shift_events WHERE shiftId=? AND seq>? ORDER BY seq LIMIT ?",
      )
      .all(id, natural.parse(after), pageSize.parse(limit))
      .map(({ event }) => timeline.parse(JSON.parse(event)));
  }
  append(s: Snapshot, now: number, data: EventData) {
    if (!this.db.inTransaction) throw Error("Event requires a transaction");
    const { shiftId, slot } = s;
    const last = this.db
      .query<{ seq: number; at: string }, [string]>(
        "SELECT seq,json_extract(event,'$.at') AS at FROM shift_events WHERE shiftId=? ORDER BY seq DESC LIMIT 1",
      )
      .get(shiftId);
    const seq = (last?.seq ?? 0) + 1;
    const event = timeline.parse({
      jobId: "shift",
      role: "controller",
      inputDigest: s.digest,
      attempt: 1,
      outcome: "succeeded",
      generation: s.epoch,
      ...data,
      ...scheduledWork(s, slot),
      slot,
      version: 1,
      seq,
      shiftId,
      at: new Date(
        Math.max(natural.parse(now), s.updated, last ? Date.parse(last.at) : 0),
      ).toISOString(),
    });
    this.db
      .query("INSERT INTO shift_events VALUES(?,?,?)")
      .run(shiftId, seq, JSON.stringify(event));
    return event;
  }
  canSchedule(s: Snapshot) {
    if (
      s.plan.mode !== "shift" ||
      s.schedule ||
      s.slot ||
      s.desired !== "run" ||
      (s.state !== "preparing" && s.state !== "recovering")
    )
      return false;
    // Upgraded runs may already have work bound to slot zero.
    return !this.db
      .query(
        `SELECT 1 FROM ledger_attempts WHERE shift_id=?
      UNION ALL SELECT 1 FROM shift_events WHERE shiftId=? AND json_extract(event,'$.kind') IN ('step','checkpoint','scope') LIMIT 1`,
      )
      .get(s.shiftId, s.shiftId);
  }
  pinSchedule(lease: Snapshot, value: Schedule, now: number) {
    return this.atomic(() => {
      const current = this.get(lease.shiftId);
      if (
        !this.canSchedule(current) ||
        current.epoch !== lease.epoch ||
        current.digest !== lease.digest ||
        current.revision !== lease.revision ||
        now < current.updated ||
        now >= current.deadline
      )
        throw Error("Cannot schedule shift");
      const schedule = scheduleSchema.parse(value);
      this.db
        .query("UPDATE shifts SET schedule=? WHERE shiftId=?")
        .run(JSON.stringify(schedule), current.shiftId);
      const pinned = this.get(current.shiftId);
      this.append(pinned, now, {
        kind: "step",
        jobId: "schedule",
        role: "planner",
        resultRef: schedule.ref,
        message: "Ranked " + schedule.order.length + " modules for this shift",
      });
      return pinned;
    });
  }
  once(key: string, request: unknown, run: () => Receipt): Receipt {
    requestKey.parse(key);
    const digest = fingerprint(request);
    return this.atomic(() => {
      const saved = this.db
        .query<{ reply: string; digest: string }, [string]>(
          "SELECT digest,reply FROM shift_commands WHERE key=?",
        )
        .get(key);
      if (saved) {
        if (saved.digest !== digest)
          throw Error("Request key reused for another command");
        return JSON.parse(saved.reply) as Receipt;
      }
      const value = run();
      this.db
        .query("INSERT INTO shift_commands VALUES(?,?,?)")
        .run(key, digest, JSON.stringify(value));
      return value;
    });
  }
  start(key: string, input: unknown, now: number, publisher = false) {
    const plan = planSchema.parse(input);
    if (plan.output !== "local" && !publisher)
      throw Error("Remote publication disabled");
    const digest = fingerprint(plan);
    return this.once(key, { start: digest }, () => {
      // Resolve historical idempotency keys without admitting a new run on the old base.
      if (plan.target.baseSha !== forkBase) throw Error("Outdated fork base");
      const current = this.active();
      if (current)
        return receipt(
          current,
          current.digest === digest ? "existing" : "conflict",
        );
      const id = crypto.randomUUID();
      const deadline = natural.parse(now) + plan.durationSec * 1000;
      this.db
        .query(
          `INSERT INTO shifts(shiftId,repo,plan,digest,state,desired,created,deadline,updated,heartbeat,planned)
     VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          id,
          plan.target.repoId,
          JSON.stringify(plan),
          digest,
          initial.state,
          initial.desired,
          now,
          deadline,
          now,
          now,
          workCount(plan),
        );
      this.ledger.configure(id, {
        requests: plan.requestLimit,
        tokens: plan.tokenLimit,
        prs: plan.prLimit,
      });
      const shift = this.get(id);
      this.append(shift, now, {
        kind: "command",
        message: "Shift requested",
        outcome: "started",
      });
      return receipt(shift);
    });
  }
}
