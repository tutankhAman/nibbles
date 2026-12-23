import type { TimelineEvent } from "../../../../packages/contracts/src/timeline";
import type { Report } from "../../../runner/src/report";

// https://dev.meta.ai/models/muse-ember · standard USD per million tokens.
// Receipts do not separate cache hits. Use the uncached input rate.
export function emberEstimate(
  report: Report,
  events: readonly TimelineEvent[],
) {
  if (events.length !== report.cursor) return;
  let input = 0,
    output = 0,
    requests = 0;
  for (const [i, e] of events.entries()) {
    if (e.shiftId !== report.shiftId || e.seq !== i + 1) return;
    if (!e.usage || (e.role !== "planner" && e.role !== "investigator"))
      continue;
    const {
      inputTokens,
      outputTokens,
      reasoningTokens = 0,
      totalTokens,
    } = e.usage;
    if (
      inputTokens === undefined ||
      outputTokens === undefined ||
      totalTokens === undefined
    )
      return;
    const billed = totalTokens - inputTokens;
    if (
      billed !== outputTokens + reasoningTokens &&
      !(billed === outputTokens && reasoningTokens <= outputTokens)
    )
      return;
    input += inputTokens;
    output += billed;
    requests++;
  }
  if (!requests) return;
  return {
    requests,
    input,
    output,
    usd: (input * 7 + output * 35) / 100_000_000,
  };
}
