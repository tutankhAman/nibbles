import { z } from "zod";
import {
  fingerprint,
  hash,
  baseSchema,
  headSchema,
  type Base,
} from "../../../contracts/src/identity";
import type { Snapshot } from "./registry";
import type { Queue } from "./queue";

export const publicationSql = `
CREATE TABLE publications (
 shiftId TEXT NOT NULL REFERENCES shifts, slot INTEGER NOT NULL, round INTEGER NOT NULL CHECK(round BETWEEN 0 AND 2),
 key TEXT NOT NULL, head TEXT NOT NULL, parent TEXT NOT NULL,
 changeRef TEXT NOT NULL, studyRef TEXT NOT NULL,
 state TEXT NOT NULL, pr INTEGER, gateRef TEXT, updated INTEGER NOT NULL,
 PRIMARY KEY(shiftId,slot,round), UNIQUE(key,round)
) STRICT, WITHOUT ROWID;
`;

// A blocked row alone cannot distinguish a failed preflight from a failed PR
// after a push. Require the original two-event history and no write intent.
const releasable = `
 p.round=0 AND p.state='blocked' AND p.pr IS NULL AND p.gateRef IS NULL
 AND EXISTS (SELECT 1 FROM shifts WHERE shiftId=p.shiftId AND ended IS NOT NULL)
 AND NOT EXISTS (
   SELECT 1 FROM ledger_attempts WHERE shift_id=p.shiftId
   AND (job_id GLOB p.slot||'.fork.*' OR (charge IN ('push','pr') AND job_id GLOB p.slot||'.*'))
 )
 AND EXISTS (
   SELECT 1 FROM shift_events WHERE shiftId=p.shiftId
   AND json_extract(event,'$.slot')=p.slot AND json_extract(event,'$.kind')='publication'
   GROUP BY shiftId HAVING count(*)=2
   AND count(*) FILTER (WHERE json_extract(event,'$.inputDigest')=p.key AND json_extract(event,'$.resultRef')=p.changeRef)=2
   AND count(*) FILTER (WHERE json_extract(event,'$.message')='Publication prepared')=1
   AND count(*) FILTER (WHERE json_extract(event,'$.message')='Publication blocked')=1
 )`;

export const publicationRetrySql = `
ALTER TABLE publications RENAME TO publications_v11;
${publicationSql.replace("UNIQUE(key,round)", "UNIQUE(shiftId,key,round)")}
INSERT INTO publications SELECT * FROM publications_v11;
DROP TABLE publications_v11;
CREATE INDEX publication_history ON publications(key);
CREATE UNIQUE INDEX publication_owner ON publications(key,round)
 WHERE state<>'blocked' OR round<>0 OR pr IS NOT NULL OR gateRef IS NOT NULL;
CREATE TRIGGER reserve_publication BEFORE INSERT ON publications
 WHEN EXISTS (SELECT 1 FROM publications p WHERE p.key=NEW.key AND p.shiftId<>NEW.shiftId AND NOT (${releasable}))
 BEGIN SELECT RAISE(ABORT,'Publication key reserved'); END;
`;

// A stopped worker can leave a pin without its preflight result. Keep v12
// reservations unless the only publication event is that exact original pin.
const reclaimable = `(${releasable}) OR (
 p.round=0 AND p.state='prepared' AND p.pr IS NULL AND p.gateRef IS NULL
 AND EXISTS (SELECT 1 FROM shifts WHERE shiftId=p.shiftId AND ended IS NOT NULL)
 AND NOT EXISTS (
   SELECT 1 FROM ledger_attempts WHERE shift_id=p.shiftId
   AND (job_id GLOB p.slot||'.fork.*' OR (charge IN ('push','pr') AND job_id GLOB p.slot||'.*'))
 )
 AND EXISTS (
   SELECT 1 FROM shift_events WHERE shiftId=p.shiftId
   AND json_extract(event,'$.slot')=p.slot AND json_extract(event,'$.kind')='publication'
   GROUP BY shiftId HAVING count(*)=1 AND count(*) FILTER (
     WHERE json_extract(event,'$.jobId')=p.slot||'.draft.0'
     AND json_extract(event,'$.inputDigest')=p.key AND json_extract(event,'$.resultRef')=p.changeRef
     AND json_extract(event,'$.role')='publisher' AND json_extract(event,'$.outcome')='started'
     AND json_extract(event,'$.message')='Publication prepared'
   )=1
 ))`;

export const abandonedPinSql = `
DROP TRIGGER reserve_publication;
DROP INDEX publication_owner;
CREATE UNIQUE INDEX publication_owner ON publications(key,round)
 WHERE state NOT IN ('blocked','prepared') OR round<>0 OR pr IS NOT NULL OR gateRef IS NOT NULL;
CREATE TRIGGER reserve_publication BEFORE INSERT ON publications
 WHEN EXISTS (SELECT 1 FROM publications p WHERE p.key=NEW.key AND p.shiftId<>NEW.shiftId AND NOT (${reclaimable}))
 BEGIN SELECT RAISE(ABORT,'Publication key reserved'); END;
`;

const pinSchema = z.strictObject({
  key: hash,
  round: z.int().min(0).max(2),
  head: headSchema,
  parent: headSchema.or(baseSchema),
  changeRef: hash,
  studyRef: hash,
});
const checked = z.enum([
  "ready",
  "pending",
  "failed",
  "stale",
  "missing",
  "unavailable",
]);
const state = z.enum([
  "prepared",
  "pushed",
  "draft",
  "closed",
  "merged",
  "human",
  "conflict",
  "uncertain",
  "blocked",
  ...checked.options,
]);
const row = pinSchema.extend({
  shiftId: z.uuid(),
  slot: z.int().nonnegative(),
  state,
  pr: z.int().positive().nullable(),
  gateRef: hash.nullable(),
  updated: z.int().nonnegative(),
});
type Pin = z.infer<typeof pinSchema>;
export type Entry = z.infer<typeof row>;
type Update = {
  state: Exclude<Entry["state"], "prepared">;
  pr?: number;
  gateRef?: string;
};

function check(ok: unknown): asserts ok {
  if (!ok) throw Error("Invalid publication transition");
}
function consistent(value: Entry, base: Base) {
  const gate = checked.safeParse(value.state).success;
  check(gate === !!value.gateRef);
  if (
    gate ||
    value.round ||
    ["draft", "human", "closed", "merged"].includes(value.state)
  )
    check(value.pr);
  check(
    value.head !== value.parent &&
      (value.round === 0
        ? value.parent === base
        : headSchema.safeParse(value.parent).success),
  );
  return value;
}

export class Publications {
  constructor(readonly queue: Queue) {}
  entries(shiftId: string): Entry[] {
    const data = this.queue.db
      .query("SELECT * FROM publications WHERE shiftId=? ORDER BY slot,round")
      .all(shiftId);
    const base = this.queue.get(shiftId).plan.target.baseSha;
    const entries = z.array(row).max(15).parse(data);
    for (const [i, entry] of entries.entries()) {
      consistent(entry, base);
      if (!entry.round) continue;
      const previous = entries[i - 1];
      check(
        previous?.state === "failed" &&
          previous.slot === entry.slot &&
          previous.round + 1 === entry.round &&
          previous.key === entry.key &&
          previous.pr === entry.pr &&
          previous.head === entry.parent &&
          previous.updated <= entry.updated,
      );
    }
    return entries;
  }
  current(s: Snapshot) {
    return this.entries(s.shiftId).findLast((r) => r.slot === s.slot);
  }
  available(s: Snapshot, key: string) {
    if (s.plan.output !== "draft") return false;
    const existing = this.current(s);
    if (existing) return existing.key === key;
    if (
      this.entries(s.shiftId).filter((r) => !r.round).length >= s.plan.prLimit
    )
      return false;
    return !this.queue.db
      .query(
        `SELECT 1 FROM publications p WHERE p.key=? AND NOT (${reclaimable}) LIMIT 1`,
      )
      .get(key);
  }
  private record(s: Snapshot, entry: Entry) {
    const { round, state, updated, gateRef, changeRef } = entry;
    const initial = state === "prepared";
    this.queue.append(s, updated, {
      kind: "publication",
      role: "publisher",
      jobId: s.slot + ".draft." + round,
      inputDigest: entry.key,
      message: "Publication " + state,
      resultRef: gateRef ?? changeRef,
      outcome: initial ? "started" : outcome(state),
    });
    return entry;
  }
  pin(lease: Snapshot, input: Pin, now: number) {
    const pin = pinSchema.parse(input);
    return this.queue.atomic(() => {
      const s = this.queue.assertWorker(lease, now);
      const { shiftId, slot } = s;
      check(this.available(s, pin.key));
      const current = this.current(s);
      if (current?.round === pin.round) {
        check(
          fingerprint(pinSchema.strip().parse(current)) === fingerprint(pin),
        );
        return current;
      }
      if (current)
        check(
          current.state === "failed" &&
            now >= current.updated &&
            current.head === pin.parent &&
            current.round + 1 === pin.round,
        );
      else check(pin.round === 0);
      const entry = consistent(
        row.parse({
          ...pin,
          slot,
          shiftId,
          updated: now,
          pr: current?.pr ?? null,
          state: "prepared",
          gateRef: null,
        }),
        s.plan.target.baseSha,
      );
      this.queue.db
        .query(
          "INSERT INTO publications(shiftId,slot,round,key,head,parent,changeRef,studyRef,state,pr,updated) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
        )
        .run(
          shiftId,
          slot,
          pin.round,
          pin.key,
          pin.head,
          pin.parent,
          pin.changeRef,
          pin.studyRef,
          entry.state,
          entry.pr,
          now,
        );
      return this.record(s, entry);
    });
  }
  mark(lease: Snapshot, previous: Entry, now: number, update: Update) {
    return this.queue.atomic(() => {
      const s = this.queue.assertWorker(lease, now, true);
      const current = this.current(s);
      check(
        current &&
          fingerprint(current) === fingerprint(previous) &&
          now >= current.updated,
      );
      check(!current.pr || update.pr === undefined || update.pr === current.pr);
      check(
        !["ready", "merged", "closed", "human", "conflict", "blocked"].includes(
          current.state,
        ),
      );
      const next = consistent(
        row.parse({
          ...current,
          updated: now,
          state: update.state,
          pr: update.pr ?? current.pr,
          gateRef: update.gateRef ?? null,
        }),
        s.plan.target.baseSha,
      );
      this.queue.db
        .query(
          "UPDATE publications SET state=?,pr=?,gateRef=?,updated=? WHERE shiftId=? AND slot=? AND round=?",
        )
        .run(
          next.state,
          next.pr,
          next.gateRef,
          now,
          s.shiftId,
          s.slot,
          next.round,
        );
      return this.record(s, next);
    });
  }
}
function outcome(state: Entry["state"]) {
  if (["draft", "ready", "pushed"].includes(state)) return "succeeded" as const;
  if (["failed", "conflict", "blocked"].includes(state))
    return "failed" as const;
  return "inconclusive" as const;
}
