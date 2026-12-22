import { ForkBaseError } from "../../../packages/adapters/src/fork/access";
import type { Ranking } from "../../../packages/adapters/src/ranking";
import type { Signals } from "../../../packages/adapters/src/signals";
import { scheduledWork } from "../../../packages/storage/src/shifts/schedule";
import { loadRanking, priorSurvivors, validateRanking } from "./schedule";
import { fingerprint, forkBase } from "../../../packages/contracts/src";
import {
  modelSkipReason,
  type Charge,
} from "../../../packages/contracts/src/model-window";
import type { Vault } from "../../../packages/storage/src/vault";
import { Queue } from "../../../packages/storage/src/shifts/queue";
import {
  modelRoute,
  blockHeldSlot,
  blockOfflineSlot,
} from "../../../packages/storage/src/shifts/model-hold";
import { Publications } from "../../../packages/storage/src/shifts/publications";
import type { Snapshot } from "../../../packages/storage/src/shifts/registry";
import type { Action } from "../../../packages/storage/src/shifts/lifecycle";
import type { Study } from "../../../packages/workflows/src/bundle";
import { DurableStateError } from "../../../packages/workflows/src/durable";
import { Work } from "./work";

import type { Runtime as Machine, Session as Unit } from "./driver";
export type { Machine, Unit };
type Clock = { now: () => number; elapsed: () => number };
const wall = { now: Date.now, elapsed: () => performance.now() };
function owner(s: Snapshot) {
  return fingerprint({ shiftId: s.shiftId, digest: s.digest });
}

export class Engine {
  readonly queue: Queue;
  private scheduled?: string;
  private until = 0;
  private closed = false;
  private started = false;
  private abort?: AbortController;
  private drain?: AbortController;
  private work?: Work;
  private execute?: Unit;
  private signals?: Map<string, Signals>;
  private running?: Promise<void>;
  private pending = false;
  private alarm?: ReturnType<typeof setTimeout>;
  private beat?: ReturnType<typeof setInterval>;
  private lost = false;
  private error = false;

  constructor(
    readonly vault: Vault,
    private readonly runtime: Machine,
    private readonly clock: Clock = wall,
  ) {
    this.queue = new Queue(vault.db);
  }
  get publishing() {
    return !!this.runtime.checkDraft;
  }
  get ready() {
    return this.started && !this.closed && !this.error;
  }
  private check() {
    if (!this.ready) throw Error("Runner unavailable");
  }
  private schedule(s: Snapshot) {
    this.scheduled = s.shiftId;
    const remaining = Math.max(0, s.deadline - this.clock.now());
    this.until = this.clock.elapsed() + remaining;
    clearTimeout(this.alarm);
    this.alarm = setTimeout(() => this.safePulse(), remaining);
  }
  private async verifyOrigins(shiftIds: string[]) {
    const origin = fingerprint(this.vault.root);
    const lookup = this.vault.db.query<{ origin: string }, [string]>(
      "SELECT origin FROM worker_origins WHERE shiftId=?",
    );
    const legacy: string[] = [];
    for (const id of shiftIds) {
      const current = lookup.get(id)?.origin;
      if (current === "legacy") legacy.push(id);
      else if (current !== origin)
        throw Error("Original runner directory required");
    }
    const staged = new Map<string, string>();
    for (const id of legacy)
      await this.reap(this.queue.get(id), true, (binding) =>
        staged.set(id, binding),
      );
    this.queue.atomic(() => {
      for (const [id, binding] of staged) this.daemonBinding(id)(binding);
      for (const id of legacy)
        this.vault.db
          .query(
            "UPDATE worker_origins SET origin=? WHERE shiftId=? AND origin='legacy'",
          )
          .run(origin, id);
    });
  }
  private requestBackup(shiftId: string) {
    this.vault.db
      .query("INSERT OR IGNORE INTO pending_backups VALUES(?)")
      .run(shiftId);
  }
  private flushBackups() {
    const db = this.vault.db;
    if (!db.query("SELECT 1 FROM pending_backups LIMIT 1").get()) return;
    // The snapshot includes its obligation. A crash before acknowledgement can leave an extra safe copy.
    this.vault.backup();
    db.run("DELETE FROM pending_backups");
  }
  private async retryCleanup() {
    const active = this.queue.active();
    const pending = this.vault.db
      .query<{ shiftId: string }, []>("SELECT shiftId FROM shift_cleanup")
      .all();
    const owners = pending.map((row) => row.shiftId);
    if (active) owners.unshift(active.shiftId);
    await this.verifyOrigins(owners);
    for (const { shiftId } of pending) {
      const shift = this.queue.get(shiftId);
      await this.reap(shift);
      this.queue.atomic(() => {
        this.vault.db
          .query("DELETE FROM shift_cleanup WHERE shiftId=?")
          .run(shiftId);
        this.requestBackup(shiftId);
        this.queue.append(shift, this.clock.now(), {
          kind: "recovery",
          message: "Cleanup verified after restart",
        });
      });
    }
    this.flushBackups();
  }
  async boot() {
    if (this.started || this.closed) throw Error("Runner already booted");
    await this.retryCleanup();
    const s = this.queue.restart(this.clock.now());
    if (s) {
      this.schedule(s);
      if (s.desired !== "end") await this.reap(s);
    }
    this.started = true;
    this.beat = setInterval(() => this.safePulse(), 5000);
    this.kick();
  }
  start(key: string, plan: unknown) {
    this.check();
    const reply = this.queue.atomic(() => {
      const result = this.queue.start(
        key,
        plan,
        this.clock.now(),
        this.publishing,
      );
      if (result.kind === "accepted") {
        this.vault.db
          .query(
            "INSERT INTO worker_origins(shiftId,origin) VALUES(?,?) ON CONFLICT DO NOTHING",
          )
          .run(result.shiftId, fingerprint(this.vault.root));
      }
      return result;
    });
    if (reply.kind === "accepted" && reply.state === "preparing") {
      const s = this.queue.active();
      if (
        s?.shiftId === reply.shiftId &&
        s.revision === reply.revision &&
        this.scheduled !== s.shiftId
      )
        this.schedule(s);
    }
    this.kick();
    return reply;
  }
  act(
    key: string,
    id: string,
    action: Action,
    revision: number,
    observed = false,
  ) {
    this.check();
    const reply = this.queue.act(
      key,
      id,
      action,
      revision,
      this.clock.now(),
      observed,
    );
    this.sync(this.queue.active());
    this.kick();
    return reply;
  }
  private sync(s: Snapshot | null) {
    if (s?.desired === "end") this.abort?.abort();
    else if (s?.desired === "pause") this.drain?.abort();
  }
  private expire(
    s: Snapshot,
    at = this.clock.now(),
    elapsed = this.clock.elapsed(),
  ) {
    if (s.desired === "end") return s;
    if (at < s.updated) return this.queue.move(s.shiftId, "clock", at);
    if (at >= s.deadline || elapsed >= this.until)
      return this.queue.move(s.shiftId, "deadline", at);
    return s;
  }
  private fault() {
    this.error = true;
    this.abort?.abort();
  }
  private safePulse() {
    try {
      this.pulse();
    } catch {
      this.fault();
    }
  }
  pulse() {
    if (!this.ready) return;
    const active = this.queue.pulse(this.clock.now());
    if (!active) return;
    const s = this.expire(active);
    this.sync(s);
    if (s.desired === "end") this.kick();
    else if (this.work && !this.work.renew()) this.loseLease();
  }
  private loseLease() {
    this.lost = true;
    this.abort?.abort();
  }
  private kick() {
    this.pending = true;
    if (this.running) return;
    this.running = Promise.resolve()
      .then(async () => {
        do {
          this.pending = false;
          await this.pump();
        } while (this.pending && this.ready);
      })
      .catch(() => this.fault())
      .finally(() => {
        this.running = undefined;
        if (this.pending && this.ready) this.kick();
      });
  }
  async idle() {
    while (this.running) await this.running;
  }
  async close() {
    this.closed = true;
    clearTimeout(this.alarm);
    clearInterval(this.beat);
    this.abort?.abort();
    await this.idle();
  }
  private daemonBinding(shiftId: string) {
    return (binding: string) => {
      const result = this.vault.db
        .query(
          "UPDATE worker_origins SET daemon=? WHERE shiftId=? AND (daemon IS NULL OR daemon=?)",
        )
        .run(binding, shiftId, binding);
      if (result.changes !== 1) throw Error("Original Docker daemon required");
    };
  }
  private async reap(
    s: Snapshot,
    legacy = false,
    pin = this.daemonBinding(s.shiftId),
  ) {
    const count = await this.runtime.reap(owner(s), legacy, pin);
    if (count)
      this.queue.atomic(() =>
        this.queue.append(s, this.clock.now(), {
          kind: "recovery",
          message:
            "Reclaimed " +
            count +
            (count === 1 ? " worker container" : " worker containers"),
        }),
      );
  }
  private async finish(s: Snapshot) {
    this.execute = undefined;
    this.signals = undefined;
    clearTimeout(this.alarm);
    this.queue.ledger.recover(s.shiftId, Math.max(this.clock.now(), s.updated));
    let failed = false;
    try {
      await this.reap(s);
    } catch {
      failed = true;
    }
    this.queue.atomic(() => {
      const final = this.queue.move(
        s.shiftId,
        "finish",
        this.clock.now(),
        failed,
      );
      this.requestBackup(s.shiftId);
      if (failed) {
        this.vault.db
          .query("INSERT INTO shift_cleanup(shiftId) VALUES(?)")
          .run(s.shiftId);
        this.queue.append(final, this.clock.now(), {
          kind: "recovery",
          message: "Worker cleanup pending",
          outcome: "failed",
        });
      }
    });
    this.flushBackups();
    if (failed) this.fault();
  }
  private preparing(lease: Snapshot) {
    if (!this.ready) return false;
    const current = this.expire(this.queue.get(lease.shiftId));
    return (
      current.epoch === lease.epoch &&
      current.desired === "run" &&
      (current.state === "preparing" || current.state === "recovering")
    );
  }
  private async ranking(s: Snapshot, signal: AbortSignal) {
    if (s.schedule) return loadRanking(this.vault, s);
    if (!this.runtime.rank || !this.queue.canSchedule(s)) return;
    const history = await priorSurvivors(this.vault, this.queue, s, signal);
    if (!this.preparing(s)) return;
    const result = await this.runtime.rank(
      [...s.plan.modules],
      history,
      signal,
    );
    return validateRanking(s, result);
  }
  private readySession(
    s: Snapshot,
    ranking: Ranking | undefined,
    execute: Unit,
  ) {
    this.queue.atomic(() => {
      if (ranking && !s.schedule) {
        const ref = this.vault.write(ranking);
        if (!this.preparing(s)) throw Error("Preparation interrupted");
        const order = ranking.rows.map((row) => row.module);
        this.queue.pinSchedule(s, { ref, order }, this.clock.now());
      }
      this.queue.move(s.shiftId, "prepared", this.clock.now());
    });
    this.signals =
      ranking && new Map(ranking.rows.map((row) => [row.module, row.signals]));
    this.execute = execute;
  }
  private async setup(s: Snapshot) {
    this.abort = new AbortController();
    this.drain = this.abort;
    try {
      if (s.plan.target.baseSha !== forkBase) throw Error("Outdated fork base");
      if (s.plan.output === "draft") {
        if (!this.runtime.checkDraft) throw Error("Fork unavailable");
        await this.runtime.checkDraft(this.abort.signal);
        if (!this.preparing(s)) return;
      }
      const execute = await this.runtime.prepare(
        owner(s),
        this.abort.signal,
        this.daemonBinding(s.shiftId),
      );
      if (!this.preparing(s)) return;
      if (s.plan.output === "draft" && !execute.publish)
        throw Error("Publisher unavailable");
      const ranking = await this.ranking(s, this.abort.signal);
      if (
        (s.plan.onUncertainModel || s.plan.onForkUnavailable) &&
        (!ranking || !execute.scan)
      )
        throw Error("Local scan unavailable");
      if (this.preparing(s)) this.readySession(s, ranking, execute);
    } catch {
      if (this.preparing(s))
        this.queue.move(s.shiftId, "preflight", this.clock.now());
    } finally {
      this.abort = undefined;
      this.drain = undefined;
    }
  }
  private async pump() {
    while (this.ready) {
      const active = this.queue.active();
      if (!active) return;
      const s = this.expire(active);
      switch (s.state) {
        case "draining":
          await this.finish(s);
          return;
        case "pausing":
          this.execute = undefined;
          this.signals = undefined;
          this.queue.move(s.shiftId, "boundary", this.clock.now());
          return;
        case "paused":
          return;
        case "preparing":
        case "recovering":
          await this.setup(s);
          break;
        case "running":
          await this.investigate(s);
          break;
        default:
          throw Error("Invalid active shift");
      }
    }
  }
  private failed(work: Work, error: unknown) {
    const { lease, failure } = work;
    const id = lease.shiftId;
    const now = this.clock.now();
    const current = this.expire(this.queue.get(id));
    if (current.desired === "end") return;
    if (failure === "held" && modelRoute(this.queue, current) === "block") {
      blockHeldSlot(this.queue, lease, now);
      return;
    }
    if (failure === "preflight" && work.offlineKey) {
      blockOfflineSlot(this.queue, lease, now, work.offlineKey);
      return;
    }
    if (failure === "held" || failure === "limited") {
      this.stopForLimit(current, "budget", now);
      return;
    }
    if (failure === "storage" || failure === "busy") {
      this.queue.move(id, "storage", now);
      return;
    }
    if (current.desired === "pause") return;
    if (failure === "preflight") {
      this.queue.move(id, "preflight", now);
      return;
    }
    if (failure === "rejected") {
      this.queue.settle(lease, now, { reason: "model" });
      return;
    }
    if (error instanceof DurableStateError) {
      this.queue.move(id, "incompatible", now);
      return;
    }
    const reason =
      error instanceof Error && error.message === "Baseline failed"
        ? "baseline"
        : "worker";
    this.queue.settle(lease, now, { reason });
  }
  private mayDispatch(id: string, charge?: Charge) {
    if (!this.ready || this.lost) return false;
    const s = this.queue.get(id);
    const now = this.clock.now();
    const elapsed = this.clock.elapsed();
    if (this.expire(s, now, elapsed).desired !== "run") return false;
    if (!charge) return true;
    const message = modelSkipReason(charge, {
      wallDeadlineMs: s.deadline,
      monotonicDeadlineMs: this.until,
      wallNowMs: now,
      monotonicNowMs: elapsed,
    });
    if (!message) return true;
    this.queue.append(s, now, {
      jobId: s.slot + ".deadline." + charge,
      kind: "state",
      outcome: "skipped",
      message,
    });
    this.stopForLimit(s, "deadline", now);
    return false;
  }
  private stopForLimit(s: Snapshot, stop: "budget" | "deadline", now: number) {
    // Keep the original study when a failed gate cannot be repaired.
    // Any uncertain charge stays reserved in the ledger.
    const ref = s.plan.output === "draft" && this.work?.ref("publish");
    if (ref && new Publications(this.queue).current(s)?.state === "failed")
      this.queue.settle(s, now, { ref, stop });
    else this.queue.move(s.shiftId, stop, now);
  }
  private async publish(work: Work, study: Study) {
    const { lease } = work;
    const id = lease.shiftId;
    if (!this.mayDispatch(id)) return false;
    try {
      await this.execute!.publish!(work, study, this.drain!.signal);
    } catch (error) {
      if (!this.mayDispatch(id)) return false;
      if (error instanceof ForkBaseError || work.failure === "preflight") {
        work.stopForFork(this.clock.now());
        return false;
      }
      if (!work.failure) {
        this.queue.move(id, "storage", this.clock.now());
        return false;
      }
      if (work.failure !== "exhausted" && work.failure !== "rejected")
        throw error;
      this.queue.atomic(() =>
        this.queue.append(lease, this.clock.now(), {
          kind: "publication",
          role: "publisher",
          outcome: "failed",
          message: "Draft verification failed, local proof retained",
        }),
      );
    }
    return this.mayDispatch(id);
  }
  private async complete(work: Work, study: Study | null) {
    const s = this.expire(this.queue.get(work.lease.shiftId));
    if (s.desired === "end") return;
    if (!study) {
      if (s.desired === "run") throw Error("Unexpected pause");
      return;
    }
    const ref = fingerprint(study);
    if (ref !== work.ref("publish")) throw Error("Missing committed study");
    try {
      await this.runtime.save(study);
    } catch {
      if (this.ready && this.queue.get(s.shiftId).desired !== "end")
        this.queue.move(s.shiftId, "storage", this.clock.now());
      return;
    }
    if (
      s.plan.output === "draft" &&
      study.finding?.proof.verdict === "verified" &&
      !(await this.publish(work, study))
    )
      return;
    if (
      this.ready &&
      !this.lost &&
      this.expire(this.queue.get(s.shiftId)).desired !== "end"
    )
      this.queue.settle(s, this.clock.now(), { ref });
  }
  private async investigate(s: Snapshot) {
    if (!this.execute) throw Error("Missing preflight");
    const route = modelRoute(this.queue, s);
    if (route === "block") {
      // Recovery can discover a missing receipt before resuming the old graph.
      blockHeldSlot(this.queue, s, this.clock.now());
      return;
    }
    if (route === "stop") {
      this.stopForLimit(s, "budget", this.clock.now());
      return;
    }
    const run = route === "scan" ? this.execute.scan : this.execute;
    if (!run) throw Error("Local scan unavailable");
    this.abort = new AbortController();
    this.drain = new AbortController();
    const work = new Work(this.queue, this.vault, s, {
      now: this.clock.now,
      mayDispatch: (charge) => this.mayDispatch(s.shiftId, charge),
      signal: this.abort.signal,
      signals: this.signals?.get(scheduledWork(s, s.slot).module),
      onLeaseLost: () => {
        if (this.work === work && !this.abort?.signal.aborted) this.loseLease();
      },
    });
    this.work = work;
    try {
      const result = await run(work, this.drain.signal);
      if (this.ready && !this.lost) await this.complete(work, result);
    } catch (error) {
      if (this.ready && !this.lost) this.failed(work, error);
    } finally {
      this.work = undefined;
      this.drain = undefined;
      this.abort = undefined;
    }
    if (this.lost && this.ready) {
      this.lost = false;
      this.queue.restart(this.clock.now());
      await this.reap(s);
    }
  }
}
