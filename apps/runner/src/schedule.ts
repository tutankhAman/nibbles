import { setImmediate } from "node:timers/promises";
import {
  rankingSchema,
  type Ranking,
} from "../../../packages/adapters/src/ranking";
import { forkBase, target } from "../../../packages/contracts/src";
import type { Queue } from "../../../packages/storage/src/shifts/queue";
import type { Snapshot } from "../../../packages/storage/src/shifts/registry";
import { scheduledWork } from "../../../packages/storage/src/shifts/schedule";
import type { Vault } from "../../../packages/storage/src/vault";
import { parseStudy } from "../../../packages/workflows/src/bundle";
import { summarize } from "../../../packages/workflows/src/proof";

export function validateRanking(s: Snapshot, value: unknown): Ranking {
  const ranking = rankingSchema.parse(value);
  const { modules } = s.plan;
  if (ranking.rows.length !== modules.length)
    throw Error("Invalid schedule length");
  for (const [
    index,
    { module, inputRank, signals },
  ] of ranking.rows.entries()) {
    if (
      modules[inputRank - 1] !== module ||
      (s.schedule && s.schedule.order[index] !== module)
    )
      throw Error("Schedule does not match plan");
    if (
      signals.status !== "available" ||
      signals.revision !== s.plan.target.baseSha ||
      (signals.issues === null &&
        signals.complexity === null &&
        signals.coverage === null)
    )
      throw Error("Missing SonarQube analysis");
  }
  return ranking;
}

export function loadRanking(vault: Vault, s: Snapshot) {
  if (!s.schedule) throw Error("Schedule missing");
  return validateRanking(s, vault.read(s.schedule.ref));
}

type Result = { slot: number; ref: string; bytes: number };
export async function priorSurvivors(
  vault: Vault,
  queue: Queue,
  current: Snapshot,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  // Both reviewed plan bases run mutations against the same source tree.
  const earlier = vault.db
    .query<{ shiftId: string }, [string, number, string, string]>(
      `SELECT shiftId FROM shifts WHERE shiftId<>? AND ended<=? AND accepted>0
       AND json_extract(plan,'$.target.baseSha') IN (?,?)
       ORDER BY created DESC,rowid DESC LIMIT 12`,
    )
    .all(current.shiftId, current.created, target.baseSha, forkBase);
  const results = vault.db.query<Result, [string]>(
    `SELECT slot,ref,bytes FROM shift_results JOIN artifacts ON digest=ref
       WHERE shiftId=? ORDER BY slot LIMIT 600`,
  );
  const known: Record<string, number> = {};
  const needed = new Set(current.plan.modules);
  let budget = 8 * 1024 * 1024,
    reads = 0;
  for (const { shiftId } of earlier) {
    const previous = queue.get(shiftId);
    // Each shift's primary timezone precedes every regional repeat.
    for (const { slot, ref, bytes } of results.all(shiftId)) {
      if (!needed.size || reads >= 300) return known;
      const { module, timezone } = scheduledWork(previous, slot);
      if (
        !needed.has(module) ||
        bytes > budget ||
        queue.ledger.ref(shiftId, slot + ".publish") !== ref
      )
        continue;
      budget -= bytes;
      if (++reads % 8 === 0) {
        await setImmediate();
        signal?.throwIfAborted();
      }
      try {
        const study = parseStudy(vault.read(ref));
        if (
          study.shiftId !== shiftId ||
          study.module !== module ||
          study.timezone !== timezone
        )
          continue;
        known[module] = summarize(
          study.mutations,
          study.finding ? [study.finding] : [],
        ).remaining;
        needed.delete(module);
      } catch {
        // Unreadable studies are not evidence of zero survivors.
      }
    }
  }
  return known;
}
