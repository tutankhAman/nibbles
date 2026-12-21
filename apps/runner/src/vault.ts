import { forkBase } from "../../../packages/contracts/src";
import { check } from "../../../packages/storage/src/owner";
import { openVault } from "../../../packages/storage/src/vault";
import { migrations } from "./scope";

const unfinishedShiftMessage =
  "Finish or end the unfinished shift with the original runner before upgrading.";

export function vaultDiagnostic(
  error: unknown,
  busy: string,
  fallback: string,
) {
  if (error instanceof Error) {
    if (error.message === unfinishedShiftMessage) return unfinishedShiftMessage;
    if (error.message === "Vault already in use") return busy;
  }
  return fallback;
}

export function openRunnerVault(state: string) {
  return openVault(state, migrations, {
    beforeUpgrade(db, version) {
      // Shifts first appeared in v2. Never rewrite original plan evidence.
      if (version < 2 || version >= 14) return;
      const unfinished = db
        .query(
          `SELECT 1 FROM shifts
           WHERE ended IS NULL AND json_extract(plan, '$.target.baseSha') IS NOT ?
           LIMIT 1`,
        )
        .get(forkBase);
      check(!unfinished, unfinishedShiftMessage);
    },
  });
}
