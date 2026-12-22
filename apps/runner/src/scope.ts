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
import {
  modelHoldSql,
  offlineScanSql,
  modelRoute,
} from "../../../packages/storage/src/shifts/model-hold";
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
import { runLocalScan } from "../../../packages/workflows/src/local-scan";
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
  // Persist the new offline reason without invalidating schema 15 backups.
  offlineScanSql,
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
  if (output.localScan || work.ref("publish") !== fingerprint(output))
    throw Error("Study mismatch");
  return parseStudy(output);
}

export async function runScanScope(
  work: Work,
  ports: Pick<Ports, "test" | "scan" | "signals">,
  drain: AbortSignal,
) {
  const { queue, lease, inputDigest, options } = work;
  if (modelRoute(queue, lease) !== "scan" || !options.signals)
    throw Error("Local scan unavailable");
  // Recovery replays the graph using committed tool receipts. Emit each
  // progress event once even when a pause interrupts the next tool.
  let latest = queue.status(lease.shiftId)?.checkpoint ?? 0;
  const study = await runLocalScan(work.scope, ports, work, {
    signal: options.signal,
    drain,
    onCheckpoint(index) {
      if (index <= latest) return;
      try {
        queue.atomic(() => {
          work.assertActive();
          if (index !== latest + 1) throw Error("Local checkpoint gap");
          queue.append(lease, options.now(), {
            kind: "checkpoint",
            jobId: lease.slot + ".local",
            inputDigest,
            outcome: "succeeded",
            checkpoint: index,
            message: "Omega local scan step " + index,
          });
        });
        latest = index;
      } catch (error) {
        work.failure ??= "storage";
        throw error;
      }
    },
  });
  if (
    study &&
    (!study.localScan ||
      work.ref("publish") !== fingerprint(study) ||
      latest !== 6)
  ) {
    work.failure = "storage";
    throw Error("Local study mismatch");
  }
  return study;
}
