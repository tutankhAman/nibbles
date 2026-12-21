import type { ModelProvider } from "@future-agi/omega-core";
import { agentStep, defineWorkflow } from "@future-agi/omega-core/framework";
import { agent, createOmega } from "@future-agi/omega-sdk";
import { preflight } from "./preflight";

type HandoffOptions = Omit<Parameters<typeof preflight>[0], "dispatch"> & {
  provider: ModelProvider;
};

export async function runBoundaryHandoff(options: HandoffOptions) {
  return preflight({
    ...options,
    dispatch: async () => {
      const { provider } = options;
      const planner = agent({
        name: "planner",
        model: provider.id,
        instructions:
          "Choose one date-fns function. Reply only with its exported name.",
      });
      const investigator = agent({
        name: "investigator",
        model: provider.id,
        instructions:
          "Suggest one boundary test for the given date-fns function. Include concrete inputs and the expected result.",
      });
      const workflow = defineWorkflow({
        name: "date-fns boundary test",
        steps: [
          agentStep("planner", planner),
          agentStep("investigator", investigator, {
            inputFrom: "nodes.planner.content",
          }),
        ],
      });
      const omega = createOmega({ providers: [provider] });
      const run = await omega.runWorkflow(
        workflow,
        "Pick a function to investigate.",
      );
      const functionName = run.steps.find(
        (step) => step.nodeId === "investigator",
      )?.input;
      const suggestion = run.output;
      if (
        run.status !== "succeeded" ||
        typeof functionName !== "string" ||
        !functionName.trim() ||
        typeof suggestion !== "string" ||
        !suggestion.trim()
      ) {
        throw new Error("Omega boundary handoff failed");
      }
      return {
        functionName: functionName.trim(),
        suggestion: suggestion.trim(),
      };
    },
  });
}
