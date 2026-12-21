import {
  eventSchema,
  fingerprint,
  type ShiftEvent,
} from "../../../packages/contracts/src";
import type { Step, Tasks } from "../../../packages/workflows/src/investigate";

import { usageFor } from "../../../packages/workflows/src/usage";
type Usage = Record<string, number | null>;
type TrialEvent = ShiftEvent & { resultRef?: string; usage?: Usage };

/** One opt-in foreground trial. Never used to recover an unattended shift. */
export class TrialLog implements Tasks {
  readonly events: TrialEvent[] = [];
  private readonly claims = new Map<string, { digest: string; ref?: string }>();
  private readonly data = new Map<string, string>();
  private readonly remaining = { meta: 2, tirion: 1 };
  private checking = false;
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
  async perform<T>(
    step: Step,
    run: () => Promise<T>,
    verifyBase?: () => Promise<void>,
  ): Promise<T> {
    const digest = fingerprint(step);
    const prior = this.claims.get(step.key);
    if (prior) {
      if (prior.digest !== digest || !prior.ref)
        throw Error("Unresolved trial operation");
      return this.read(prior.ref);
    }
    if (this.checking) throw Error("Unresolved trial operation");
    if (step.charge && this.remaining[step.charge] <= 0)
      throw Error("Trial request limit reached");
    if (step.charge && verifyBase) {
      this.checking = true;
      try {
        await verifyBase();
      } catch {
        const summary = "Fork base verification failed";
        this.record(
          {
            key: "preflight." + step.key,
            role: "verifier",
            summary,
            input: step.input,
          },
          "failed",
        );
        throw Error(summary);
      } finally {
        this.checking = false;
      }
    }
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
