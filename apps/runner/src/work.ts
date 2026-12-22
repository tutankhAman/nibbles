import type { Signals } from "../../../packages/adapters/src/signals";
import { ForkReadUnavailable } from "../../../packages/adapters/src/host/git";
import { modelRoute } from "../../../packages/storage/src/shifts/model-hold";
import { AccountedRejection } from "../../../packages/contracts/src/rejection";
import { modelReserve } from "../../../packages/contracts/src/model-window";
import { validForkRetryDelay } from "../../../packages/contracts/src/fork-retry";
import { scheduledWork } from "../../../packages/storage/src/shifts/schedule";
import { fingerprint } from "../../../packages/contracts/src";
import {
  LeaseLostError,
  type Claim,
} from "../../../packages/storage/src/ledger";
import { TransitionError } from "../../../packages/storage/src/shifts/lifecycle";
import type { Queue } from "../../../packages/storage/src/shifts/queue";
import type { Snapshot } from "../../../packages/storage/src/shifts/registry";
import type { Vault } from "../../../packages/storage/src/vault";
import type {
  Step,
  Tasks,
  VerifyBase,
} from "../../../packages/workflows/src/investigate";
import { usageFor } from "../../../packages/workflows/src/usage";

type Failure =
  | "preflight"
  | "limited"
  | "expired"
  | "busy"
  | "held"
  | "rejected"
  | "exhausted"
  | "storage";
export type WorkOptions = {
  now: () => number;
  signal?: AbortSignal;
  signals?: Signals;
  onLeaseLost?: () => void;
  mayDispatch?: (charge?: Step["charge"]) => boolean;
  boundary?: (at: "before-result" | "after-result", step: string) => void;
};
type Active = { step: Step; claim: Claim; digest: string; start: number };
// Omega checkpoints verification as one tool invocation spanning several local tasks.
const verifyTasks = new Set([
  "patch",
  "proof",
  "holdout",
  "property",
  "verify",
]);
function details({ step, claim, digest }: Active) {
  return {
    kind: "step" as const,
    jobId: claim.jobId,
    role: step.role,
    inputDigest: digest,
    generation: claim.generation,
    attempt: claim.attempt,
    message: step.summary,
  };
}

export class Work implements Tasks {
  readonly scope;
  readonly sessionId: string;
  readonly runId: string;
  readonly inputDigest: string;
  failure?: Failure;
  offlineKey?: string;
  private live?: Claim;
  private checking = false;
  private interrupted = false;
  private node?: string;
  constructor(
    readonly queue: Queue,
    readonly vault: Vault,
    readonly lease: Snapshot,
    readonly options: WorkOptions,
  ) {
    const { shiftId, slot, digest, schedule } = lease;
    this.scope = { shiftId, ...scheduledWork(lease, slot) };
    this.sessionId = fingerprint(this.scope);
    this.runId = fingerprint({ shiftId, slot });
    this.inputDigest = fingerprint({
      sessionId: this.sessionId,
      version: 1,
      digest,
      ...(schedule ? { schedule: schedule.ref } : {}),
    });
  }
  private reject(reason: Failure): never {
    this.failure = reason;
    throw Error("Job " + reason);
  }
  ref(key: string) {
    return this.queue.ledger.ref(
      this.lease.shiftId,
      this.lease.slot + "." + key,
    );
  }
  mayDispatch(charge?: Step["charge"]) {
    return this.options.mayDispatch?.(charge) ?? true;
  }
  stopForFork(now: number) {
    const { queue, lease } = this;
    queue.atomic(() => {
      if (!this.mayDispatch()) return;
      const ref = this.ref("publish");
      if (!ref) throw Error("Missing committed study");
      // Publication events are the exact proof of whether a write was attempted.
      queue.append(lease, now, {
        kind: "state",
        outcome: "failed",
        message: "Fork base verification failed, local proof retained",
      });
      queue.settle(lease, now, { ref, stop: "preflight" });
    });
  }
  read<T>(ref: string): T {
    try {
      return this.vault.read<T>(ref);
    } catch {
      return this.reject("storage");
    }
  }
  assertActive(finishing = true) {
    if (this.failure === "expired") throw new LeaseLostError();
    this.options.signal?.throwIfAborted();
    // A failed fork check leaves the tool open even before the controller stops the shift.
    if (this.interrupted) throw new TransitionError();
    return this.queue.assertWorker(this.lease, this.options.now(), finishing);
  }
  renew() {
    if (this.failure === "expired") return false;
    return (
      !this.live || this.queue.ledger.heartbeat(this.live, this.options.now())
    );
  }
  async external<T>(claim: Claim, action: () => Promise<T>): Promise<T> {
    if (this.checking || this.live || claim.shiftId !== this.lease.shiftId)
      this.reject("busy");
    this.live = claim;
    try {
      return await action();
    } catch (error) {
      if (error instanceof LeaseLostError) this.lost(error);
      throw error;
    } finally {
      this.live = undefined;
    }
  }
  private lost(error: LeaseLostError): never {
    this.failure = "expired";
    this.options.onLeaseLost?.();
    throw error;
  }
  private checkModelAccess() {
    if (this.queue.ledger.heldModel(this.lease.shiftId)) this.reject("held");
    if (
      this.lease.plan.onForkUnavailable &&
      modelRoute(this.queue, this.lease) !== "normal"
    )
      this.reject("preflight");
  }
  private begin(step: Step) {
    const { queue, lease: s } = this;
    const digest = fingerprint({ input: this.inputDigest, step });
    const decision = queue.atomic(() => {
      const node = verifyTasks.has(step.key) ? "verify" : step.key;
      this.assertActive(!step.charge && this.node === node);
      this.node = node;
      const now = this.options.now(),
        jobId = s.slot + "." + step.key;
      const { ledger } = queue;
      if (step.charge && !this.ref(step.key)) {
        this.checkModelAccess();
        // Commit the deadline transition before throwing.
        if (!this.mayDispatch(step.charge)) return null;
      }
      const admission = ledger.begin({
        shiftId: s.shiftId,
        jobId,
        digest,
        deadline: s.deadline,
        now,
        charge: step.charge,
        maxTokens: step.charge ? modelReserve[step.charge] : 0,
      });
      if (admission.kind === "cached") {
        queue.append(s, now, {
          kind: "step",
          jobId,
          role: step.role,
          inputDigest: digest,
          message: "Reuse completed result",
          outcome: "skipped",
          resultRef: admission.ref,
        });
      }
      if (admission.kind !== "claimed") return admission;
      const active = { step, digest, start: now, claim: admission.claim };
      queue.append(s, now, { ...details(active), outcome: "started" });
      return { kind: "claimed" as const, active };
    });
    if (decision === null) throw new TransitionError();
    return decision;
  }
  private settle(
    job: Active,
    result?: {
      ref: string;
      usage: ReturnType<typeof usageFor>;
      rejected?: boolean;
    },
  ) {
    const { queue, options, lease } = this;
    const lost = queue.atomic(() => {
      if (result) this.assertActive();
      const now = options.now();
      try {
        if (result)
          queue.ledger.finish(job.claim, now, result.ref, result.usage);
        else queue.ledger.fail(job.claim, now);
      } catch (error) {
        // Commit the expired claim's release before notifying the controller.
        if (error instanceof LeaseLostError) return error;
        throw error;
      }
      queue.append(lease, now, {
        ...details(job),
        durationMs: now - job.start,
        ...(result
          ? {
              outcome: result.rejected ? "rejected" : "succeeded",
              resultRef: result.ref,
              usage: result.usage,
            }
          : { outcome: job.step.charge ? "inconclusive" : "failed" }),
      });
      if (result) options.boundary?.("before-result", job.step.key);
    });
    if (lost) this.lost(lost);
  }
  private save<T>(job: Active, value: T): T {
    this.assertActive();
    const usage = usageFor(job.step.charge, value);
    const ref = this.vault.write(value);
    this.settle(job, { ref, usage });
    this.options.boundary?.("after-result", job.step.key);
    return this.read<T>(ref);
  }
  private saveRejection(
    job: Active,
    { provider, usage }: AccountedRejection,
  ): never {
    this.assertActive();
    const ref = this.vault.write({
      kind: "rejected-model-response",
      provider,
      usage,
    });
    this.settle(job, { ref, usage, rejected: true });
    this.options.boundary?.("after-result", job.step.key);
    return this.reject("rejected");
  }
  private cached<T>(step: Step, ref: string): T {
    const value = this.read<T>(ref);
    if (
      step.charge &&
      typeof value === "object" &&
      value &&
      "kind" in value &&
      value.kind === "rejected-model-response"
    )
      this.reject("rejected");
    return value;
  }
  private async attempt<T>(job: Active, run: () => Promise<T>) {
    this.live = job.claim;
    try {
      let value: T;
      try {
        value = await run();
      } catch (error) {
        if (
          error instanceof AccountedRejection &&
          error.provider === job.step.charge
        )
          this.saveRejection(job, error);
        this.settle(job);
        if (job.step.charge) this.reject("held");
        if (job.claim.attempt === 3) this.reject("exhausted");
        return { retry: true as const };
      }
      return { retry: false as const, value: this.save(job, value) };
    } finally {
      this.live = undefined;
    }
  }
  private async dispatch<T>(step: Step, run: () => Promise<T>) {
    for (;;) {
      const decision = this.begin(step);
      if (decision.kind === "cached") return this.cached<T>(step, decision.ref);
      if (decision.kind !== "claimed") this.reject(decision.kind);
      const result = await this.attempt(decision.active, run);
      if (!result.retry) return result.value;
      await Bun.sleep(
        50 * 2 ** (decision.active.claim.attempt - 1) + Math.random() * 30,
      );
    }
  }
  private async checkCharge(
    key: string,
    charge: NonNullable<Step["charge"]>,
    verifyBase: VerifyBase,
  ) {
    this.assertActive(false);
    const { ledger } = this.queue;
    const { shiftId } = this.lease;
    this.checkModelAccess();
    if (!ledger.canReserveModel(shiftId, charge, modelReserve[charge]))
      this.reject("limited");
    // Skip a needless fork read. The reservation transaction checks again after I/O.
    if (!this.queue.atomic(() => this.mayDispatch(charge)))
      throw new TransitionError();
    let retries = 0;
    try {
      await verifyBase((attempt, delayMs) => {
        this.beforeRetry(key, charge, attempt, delayMs);
        retries++;
      });
    } catch (error) {
      if (
        error instanceof TransitionError ||
        this.failure ||
        this.options.signal?.aborted
      )
        throw error;
      if (
        error instanceof ForkReadUnavailable &&
        retries === 2 &&
        this.lease.plan.onForkUnavailable
      )
        this.offlineKey = key;
      this.interrupted = true;
      this.reject("preflight");
    }
  }
  private beforeRetry(
    key: string,
    charge: NonNullable<Step["charge"]>,
    attempt: 2 | 3,
    delayMs: number,
  ) {
    if (!validForkRetryDelay(attempt, delayMs)) this.reject("preflight");
    try {
      const ready = this.queue.atomic(() => {
        this.assertActive(false);
        if (!this.mayDispatch(charge)) return false;
        this.queue.append(this.lease, this.options.now(), {
          kind: "state",
          jobId: this.lease.slot + ".fork." + key + "." + attempt,
          outcome: "started",
          attempt,
          message: "Retrying fork read after " + delayMs + " ms",
        });
        return true;
      });
      if (!ready) throw new TransitionError();
    } catch (error) {
      if (error instanceof TransitionError || this.options.signal?.aborted)
        throw error;
      this.reject("storage");
    }
  }
  async perform<T>(
    step: Step,
    run: () => Promise<T>,
    verifyBase?: VerifyBase,
  ): Promise<T> {
    if (this.checking || this.live) this.reject("busy");
    if (this.failure === "preflight") this.reject("preflight");
    try {
      // Check the live fork before reserving a charge. A cached result needs no network.
      if (verifyBase && step.charge && !this.ref(step.key)) {
        this.checking = true;
        try {
          await this.checkCharge(step.key, step.charge, verifyBase);
        } finally {
          this.checking = false;
        }
        if (this.failure === "busy") this.reject("busy");
      }
      return await this.dispatch(step, run);
    } catch (error) {
      if (error instanceof TransitionError) this.interrupted = true;
      if (this.interrupted || this.options.signal?.aborted || this.failure)
        throw error;
      return this.reject("storage");
    }
  }
}
