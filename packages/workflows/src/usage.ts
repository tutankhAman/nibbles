import type { TimelineEvent } from "../../contracts/src/timeline";
import type { Step } from "./investigate";
type Usage = NonNullable<TimelineEvent["usage"]>;
export function usageFor(
  charge: Step["charge"],
  payload: unknown,
): Usage | undefined {
  if (!charge) return;
  const top = payload as { usage?: Usage; proposal?: { usage?: Usage } } | null;
  const usage = charge === "tirion" ? top?.proposal?.usage : top?.usage;
  if (!usage) return;
  const result: Usage = {};
  for (const key of [
    "inputTokens",
    "outputTokens",
    "reasoningTokens",
    "totalTokens",
    "estimatedUsdMicros",
    "coveredUsdMicros",
  ] as const) {
    const value = usage[key];
    if (value != null && Number.isSafeInteger(value) && value >= 0)
      result[key] = value;
    else if (
      value === null &&
      (key === "estimatedUsdMicros" || key === "coveredUsdMicros")
    )
      result[key] = null;
  }
  return result;
}
