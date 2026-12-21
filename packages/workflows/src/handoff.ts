import type { ModelProvider } from "@future-agi/omega-core";
import { agentStep, defineWorkflow } from "@future-agi/omega-core/framework";
import { agent, createOmega } from "@future-agi/omega-sdk";
import { preflight } from "./preflight";

type HandoffOptions = Omit<Parameters<typeof preflight>[0], "dispatch"> & {
  provider: ModelProvider;
  onStage?: (stage: "planner" | "investigator") => void;
};

const choices = ["isAfter", "isBefore", "isWithinInterval"];
const date = String.raw`\d{4}-\d{2}-\d{2}`;
const pair = new RegExp(
  `^(isAfter|isBefore)\\(${date}, ${date}\\) => (true|false)$`,
);
const interval = new RegExp(
  `^isWithinInterval\\(${date}, \\[${date}, ${date}\\]\\) => (true|false)$`,
);

function checkedProvider({ provider, onStage }: HandoffOptions): ModelProvider {
  let choice: string | undefined;
  return {
    id: provider.id,
    supports: ["text"],
    async generate(request) {
      const response = await provider.generate(request);
      const { content } = response;
      if (
        typeof content !== "string" ||
        content.length > 256 ||
        response.decline ||
        response.truncation ||
        response.toolCalls?.length ||
        response.handoff
      )
        throw new Error("Invalid response");
      const text = content.trim();
      if (request.agent.id === "planner" && choices.includes(text)) {
        choice = text;
        onStage?.("planner");
      } else if (
        request.agent.id !== "investigator" ||
        !choice ||
        !validSuggestion(choice, text)
      )
        throw new Error("Invalid boundary step");
      return { content: text };
    },
  };
}

function validSuggestion(choice: string, text: string) {
  if (
    /^(Equal|Identical|Matching) (dates|timestamps) (should return|return|yield) (true|false)\.$/.test(
      text,
    )
  )
    return choice !== "isWithinInterval";
  return (
    text.startsWith(choice + "(") &&
    (choice === "isWithinInterval" ? interval : pair).test(text)
  );
}

export async function runBoundaryHandoff(options: HandoffOptions) {
  return preflight({
    ...options,
    dispatch: async () => {
      try {
        const { provider } = options;
        const planner = agent({
          name: "planner",
          model: provider.id,
          instructions: `Choose one date-fns function from ${choices.join(", ")}. Reply only with its exported name.`,
        });
        const investigator = agent({
          name: "investigator",
          model: provider.id,
          instructions:
            "Suggest one boundary test for the given date-fns function. Reply only with name(YYYY-MM-DD, YYYY-MM-DD) => boolean or isWithinInterval(YYYY-MM-DD, [YYYY-MM-DD, YYYY-MM-DD]) => boolean. Substitute concrete dates, the given name and true or false. Keep the exact spacing. No markdown.",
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
        const omega = createOmega({ providers: [checkedProvider(options)] });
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
          !choices.includes(functionName) ||
          typeof suggestion !== "string" ||
          !validSuggestion(functionName, suggestion)
        ) {
          throw new Error("Omega boundary handoff failed");
        }
        options.onStage?.("investigator");
        return { functionName, suggestion };
      } catch {
        throw new Error("Omega boundary handoff failed");
      }
    },
  });
}
