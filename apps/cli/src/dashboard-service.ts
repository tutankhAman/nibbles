import {
  ensureDirectory,
  guard,
  location,
} from "../../../packages/storage/src/owner";
import { sendRunner } from "../../runner/src/rpc";
import { dashboardBridge } from "../../web/server/bridge";
import { loadDraft, saveDraft } from "../../web/server/draft";
import { machineProbes } from "../../web/server/probes";
import { setupService } from "../../web/server/setup";
import type { Io } from "./commands";

export function dashboardService({
  dataRoot,
  toolchain,
}: Pick<Io, "dataRoot" | "toolchain">) {
  const home = guard("Invalid dashboard home", () => {
    const root = location(dataRoot);
    ensureDirectory(root);
    return root;
  });

  const probes = machineProbes({
    home,
    toolchain,
    health: (signal) => sendRunner(home, { op: "health" }, signal),
  });
  const setup = setupService({
    probes,
    load: () => loadDraft(home),
    save: (draft) => saveDraft(home, draft),
  });

  return dashboardBridge({
    setup,
    send: (request, signal) => sendRunner(home, request, signal),
  });
}
