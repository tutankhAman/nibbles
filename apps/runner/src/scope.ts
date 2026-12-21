import type { ModelProvider } from "@future-agi/omega-core";
import { fingerprint } from "../../../packages/contracts/src";
import { ledgerSql } from "../../../packages/storage/src/ledger";
import { shiftSql } from "../../../packages/storage/src/shifts/registry";
import {
  publicationSql,
  publicationRetrySql,
  abandonedPinSql,
} from "../../../packages/storage/src/shifts/publications";
import { scheduleSql } from "../../../packages/storage/src/shifts/schedule";
import { resultSql } from "../../../packages/storage/src/shifts/queue";
import { modelHoldSql } from "../../../packages/storage/src/shifts/model-hold";
import {
  durableOmega,
  omegaSql,
  type DurableConfig,
} from "../../../packages/workflows/src/durable";
import {
  investigate,
  type Ports,
} from "../../../packages/workflows/src/investigate";
import { parseStudy } from "../../../packages/workflows/src/bundle";
import type { Work } from "./work";

const cleanupSql = `
 CREATE TABLE shift_cleanup(shiftId TEXT PRIMARY KEY REFERENCES shifts) STRICT;
 INSERT INTO shift_cleanup SELECT shiftId FROM shifts WHERE state='failed';
`;
export const migrations = [
  ledgerSql,
  shiftSql,
  resultSql,
  omegaSql,
  cleanupSql,
  "CREATE TABLE worker_origins(shiftId TEXT PRIMARY KEY REFERENCES shifts, origin TEXT NOT NULL) STRICT;",
  `INSERT OR IGNORE INTO worker_origins(shiftId,origin) SELECT shiftId,'legacy' FROM shifts
    WHERE ended IS NULL OR shiftId IN (SELECT shiftId FROM shift_cleanup);`,
  "CREATE TABLE pending_backups(shiftId TEXT PRIMARY KEY REFERENCES shifts) STRICT;",
  "ALTER TABLE worker_origins ADD COLUMN daemon TEXT CHECK(daemon IS NULL OR length(daemon)=64);",
  scheduleSql,
  publicationSql,
  publicationRetrySql,
  abandonedPinSql,
  // Schema 14 marks the first reader that supports plans with a separate fork pin.
  // Keep older readers from accepting archives they cannot safely interpret.
  "SELECT 1;",
  // Readers before schema 15 cannot interpret scan-enabled plans and studies.
  modelHoldSql,
] as const;
export async function runScope(
  work: Work,
  provider: ModelProvider,
  ports: Ports,
  options: { drain?: AbortSignal; boundary?: DurableConfig["boundary"] } = {},
) {
  const { queue, lease, inputDigest, runId, sessionId } = work;
  const durable = durableOmega(queue.db, {
    runId,
    sessionId,
    inputDigest,
    generation: lease.epoch,
    assertActive: () => {
      work.assertActive();
    },
    refFor: (node) => work.ref(node),
    boundary: options.boundary,
    checkpointed(checkpoint, step, phase) {
      queue.append(lease, work.options.now(), {
        kind: "checkpoint",
        checkpoint,
        jobId: lease.slot + ".omega",
        inputDigest,
        outcome: phase === "failed" ? "failed" : "succeeded",
        message:
          phase === "after_superstep" ? "Omega step " + step : "Omega " + phase,
      });
    },
  });
  const output = await investigate(work.scope, provider, ports, work, {
    ...durable,
    signal: work.options.signal,
    drain: options.drain,
  });
  if (!output) return null;
  if (work.ref("publish") !== fingerprint(output))
    throw Error("Study mismatch");
  return parseStudy(output);
}
