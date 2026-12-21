import {
  eventSchema,
  fingerprint,
  type ShiftEvent,
} from "../../../packages/contracts/src";
import type { Step, Tasks } from "../../../packages/workflows/src/investigate";

type Usage = Record<string, number | null>;
type TrialEvent = ShiftEvent & { resultRef?: string; usage?: Usage };

function usageFor(charge: Step["charge"], payload: unknown): Usage | undefined {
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
  ]) {
    const value = usage[key];
    if (value === null || (Number.isSafeInteger(value) && value >= 0))
      result[key] = value;
  }
  return result;
}

/** One opt-in foreground trial. Never used to recover an unattended shift. */
export class TrialLog implements Tasks {
  readonly events: TrialEvent[] = [];
  private readonly claims = new Map<string, { digest: string; ref?: string }>();
  private readonly data = new Map<string, string>();
  private readonly remaining = { meta: 2, tirion: 1 };
  constructor(
    readonly shiftId: string,
    private readonly notify?: (event: TrialEvent) => void,
  ) {}
  read<T>(ref: string): T {
    const raw = this.data.get(ref);
    if (!raw) throw Error("Missing trial result");
    return JSON.parse(raw);
  }
  private record(
    step: Step,
    outcome: ShiftEvent["outcome"],
    resultRef?: string,
    usage?: Usage,
  ) {
    const event = eventSchema.parse({
      version: 1,
      shiftId: this.shiftId,
      jobId: step.key,
      role: step.role,
      attempt: 1,
      seq: this.events.length + 1,
      at: new Date().toISOString(),
      outcome,
      inputDigest: fingerprint(step.input),
      message: step.summary,
    });
    const detail: TrialEvent = { ...event, resultRef, usage };
    this.events.push(detail);
    this.notify?.(detail);
  }
  async perform<T>(step: Step, run: () => Promise<T>): Promise<T> {
    const digest = fingerprint(step);
    const prior = this.claims.get(step.key);
    if (prior) {
      if (prior.digest !== digest || !prior.ref)
        throw Error("Unresolved trial operation");
      return this.read(prior.ref);
    }
    if (step.charge && this.remaining[step.charge] <= 0)
      throw Error("Trial request limit reached");
    this.record(step, "started");
    this.claims.set(step.key, { digest });
    if (step.charge) this.remaining[step.charge]--;
    try {
      const value = await run();
      const ref = fingerprint(value);
      this.data.set(ref, JSON.stringify(value));
      this.claims.set(step.key, { digest, ref });
      this.record(step, "succeeded", ref, usageFor(step.charge, value));
      return this.read(ref);
    } catch {
      this.record(step, "failed");
      throw Error("Trial operation failed");
    }
  }
}
