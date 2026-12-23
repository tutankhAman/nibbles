import { info } from "../../../packages/config/src";
import { onboarding } from "../../../packages/setup/src";
import {
  ensureDirectory,
  guard,
  location,
} from "../../../packages/storage/src/owner";
import { RunnerError, sendRunner } from "../../runner/src/rpc";
import { dashboardBridge } from "../../web/server/bridge";
import { loadDraft, saveDraft } from "../../web/server/draft";
import { machineProbes } from "../../web/server/probes";
import { quickChecks } from "../../web/server/quick";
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
    health: (signal, omega) =>
      sendRunner(
        home,
        omega ? { op: "health", omega: true } : { op: "health" },
        signal,
      ),
  });
  const project = quickChecks(
    home,
    toolchain,
    (id, command, signal, authorized) => {
      const config = info(home);
      const revision =
        command === "launch" && config.defaultId ? config.revision : undefined;
      return sendRunner(
        home,
        { op: "project", id, command, ...(revision ? { revision } : {}) },
        signal,
        authorized,
      );
    },
  );
  const setup = setupService({
    project,
    profiles: {
      read: () => info(home),
      execute: (cmd, signal, active) => onboarding(home, cmd, signal, active),
      ready: async (revision, signal) => {
        try {
          return (
            await sendRunner(
              home,
              { op: "health", providers: revision },
              signal,
            )
          ).ready;
        } catch (error) {
          signal.throwIfAborted();
          return error instanceof RunnerError && error.code === "invalid"
            ? ("unsupported" as const)
            : ("unavailable" as const);
        }
      },
    },
    probes,
    load: () => loadDraft(home),
    save: (draft) => saveDraft(home, draft),
  });

  return {
    trustHome: home,
    dispose: project.dispose,
    ...dashboardBridge({
      setup,
      send: (request, signal) => sendRunner(home, request, signal),
    }),
  };
}
