import { workflowGraphFingerprint } from "@future-agi/omega-core";
import type { Database } from "bun:sqlite";
import type { runTrialGraph } from "../trial-graph";
import { checkpointWriter, restore } from "./checkpoints";
import { journal } from "./journal";
import {
  bind,
  safe,
  check,
  workflow,
  version,
  graph,
  type DurableConfig,
} from "./state";
export { omegaSql, DurableStateError, type DurableConfig } from "./state";

type Options = NonNullable<Parameters<typeof runTrialGraph>[4]>;

export function durableOmega(db: Database, config: DurableConfig): Options {
  return safe(() => {
    const scope = bind(db, config);
    const tools = journal(scope);
    const checkpoint = scope.transaction(() => restore(scope, tools));
    return {
      journal: tools.journal,
      checkpoint,
      onCheckpoint: checkpointWriter(scope, tools),
      stepHooks: {
        beforeNode({ workflow: spec, input }) {
          safe(() => {
            scope.active();
            check(input.sessionId === scope.config.sessionId);
            check(
              spec.id === workflow &&
                spec.version === version &&
                workflowGraphFingerprint(spec) === graph,
            );
          });
        },
        afterToolNode({ node }, result) {
          tools.reconcile(node.id, result.ok, result.content);
        },
      },
    };
  });
}
