import type { z } from "zod";
import { usageSchema } from "./timeline";
import { consistentTokens } from "./tokens";
const receipt = usageSchema
  .refine(consistentTokens)
  .refine(
    (u) =>
      u.totalTokens !== undefined ||
      (u.inputTokens !== undefined && u.outputTokens !== undefined),
  );
type Usage = z.infer<typeof usageSchema>;

// The provider accounted for a completed request. Its output must never enter the workflow.
export class AccountedRejection extends Error {
  readonly usage: Readonly<Usage>;
  constructor(
    readonly provider: "meta" | "tirion",
    usage: Usage,
  ) {
    super(provider === "tirion" ? "Invalid proposal" : "Meta request failed");
    const parsed = receipt.safeParse(usage);
    if (!parsed.success) throw Error("Missing provider receipt");
    this.usage = Object.freeze(parsed.data);
  }
}
