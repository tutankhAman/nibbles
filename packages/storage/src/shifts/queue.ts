import type { Database } from "bun:sqlite";
import { z } from "zod";
import { hash } from "../../../contracts/src/identity";
import { timeline } from "../../../contracts/src/timeline";
import { Control } from "./control";
import { TransitionError } from "./lifecycle";
import type { Snapshot } from "./registry";
export const resultSql = `
CREATE TABLE shift_results(
 shiftId TEXT NOT NULL REFERENCES shifts,
 slot INTEGER NOT NULL CHECK(slot>=0),
 at INTEGER NOT NULL,
 ref TEXT,
 reason TEXT,
 PRIMARY KEY(shiftId,slot),
 CHECK((ref IS NULL) != (reason IS NULL))
) WITHOUT ROWID, STRICT;
CREATE INDEX shift_cp ON shift_events(shiftId, json_extract(event,'$.slot'),seq DESC) WHERE json_extract(event,'$.kind')='checkpoint';
`;
export type Block =
  | "baseline"
  | "worker"
  | "model"
  | "signals"
  | "verification"
  | "uncertain"
  | "offline"
  | "attempts"
  | "unsupported";
type Result = {
  slot: number;
  at: number;
  ref: string | null;
  reason: Block | null;
};

// Without this hint SQLite can scan every event backwards, especially
// expensive before a slot's first checkpoint. Older journals lack the index.
function checkpointSql(db: Database) {
  const indexed = db
    .query(
      "SELECT 1 FROM sqlite_schema WHERE type='index' AND name='shift_cp' AND tbl_name='shift_events'",
    )
    .get();
  return `
    SELECT json_extract(event,'$.checkpoint') AS n
    FROM shift_events ${indexed ? "INDEXED BY shift_cp" : ""}
    WHERE shiftId=? AND json_extract(event,'$.slot')=?
      AND json_extract(event,'$.kind')='checkpoint'
    ORDER BY seq DESC LIMIT 1`;
}

export class Queue extends Control {
  status(shiftId?: string) {
    const s = shiftId
      ? this.get(shiftId)
      : (this.active() ?? this.page(0, 1)[0]);
    if (!s) return null;
    const id = s.shiftId;
    const last = this.db
      .query<{ event: string }, [string]>(
        "SELECT event FROM shift_events WHERE shiftId=? ORDER BY seq DESC LIMIT 1",
      )
      .get(id);
    const active = this.db
      .query<{ job_id: string }, [string]>(
        "SELECT job_id FROM ledger_attempts WHERE shift_id=? AND state='active' ORDER BY expires LIMIT 1",
      )
      .get(id);
    const cp = this.db
      .query<{ n: number }, [string, number]>(checkpointSql(this.db))
      .get(id, s.slot);
    return {
      ...s,
      latest: last ? timeline.parse(JSON.parse(last.event)) : null,
      activeJob: active?.job_id ?? null,
      checkpoint: cp?.n ?? 0,
      totals: this.ledger.totals(id),
    };
  }
  results(id: string, offset = 0, limit = 100) {
    return this.db
      .query<Result, [string, number, number]>(
        "SELECT slot,ref,reason,at FROM shift_results WHERE shiftId=? AND slot>=? ORDER BY slot LIMIT ?",
      )
      .all(
        id,
        z.int().nonnegative().parse(offset),
        z.int().positive().max(300).parse(limit),
      );
  }
  assertWorker(lease: Snapshot, now: number, finishing = false) {
    const s = this.get(lease.shiftId);
    if (
      s.epoch !== lease.epoch ||
      s.slot !== lease.slot ||
      s.digest !== lease.digest ||
      now >= s.deadline ||
      now < s.updated ||
      !(s.state === "running" || (finishing && s.state === "pausing"))
    )
      throw new TransitionError();
    return s;
  }
  settle(
    lease: Snapshot,
    now: number,
    output:
      | { ref: string; stop?: "preflight" | "deadline" | "budget" }
      | { reason: Block },
  ) {
    return this.atomic(() => {
      const s = this.assertWorker(lease, now, true);
      const { shiftId, slot } = s;
      const ref = "ref" in output ? hash.parse(output.ref) : null;
      if (ref && this.ledger.ref(shiftId, slot + ".publish") !== ref)
        throw Error("Uncommitted study");
      const reason = "reason" in output ? output.reason : null;
      this.db
        .query(
          "INSERT INTO shift_results(shiftId,slot,at,ref,reason) VALUES(?,?,?,?,?)",
        )
        .run(shiftId, slot, now, ref, reason);
      this.append(s, now, {
        kind: "scope",
        jobId: slot + ".scope",
        ...(ref ? { resultRef: ref } : {}),
        message: ref ? "Study committed" : "Study blocked (" + reason + ")",
        outcome: ref ? "succeeded" : "inconclusive",
      });
      const stop = "ref" in output ? output.stop : undefined;
      const last = !!stop || slot + 1 === s.planned;
      this.db
        .query(
          `UPDATE shifts SET accepted=accepted+?,blocked=blocked+?,slot=slot+?,epoch=epoch+1,
      updated=?,heartbeat=?,revision=revision+1 WHERE shiftId=?`,
        )
        .run(Number(!!ref), Number(!ref), Number(!last), now, now, shiftId);
      return last
        ? this.move(shiftId, stop ?? "scope", now)
        : this.get(shiftId);
    });
  }
}
