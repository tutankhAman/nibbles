import { fingerprint } from "../../../packages/contracts/src";
import type { Vault } from "../../../packages/storage/src/vault";
import { Queue } from "../../../packages/storage/src/shifts/queue";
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
      const result = this.queue.start(key, plan, this.clock.now());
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
  private expire(s: Snapshot) {
    if (s.desired === "end") return s;
    const at = this.clock.now();
    if (at < s.updated) return this.queue.move(s.shiftId, "clock", at);
    if (at >= s.deadline || this.clock.elapsed() >= this.until)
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
  private async setup(s: Snapshot) {
    this.abort = new AbortController();
    try {
      this.execute = await this.runtime.prepare(
        owner(s),
        this.abort.signal,
        this.daemonBinding(s.shiftId),
      );
      if (
        this.ready &&
        this.expire(this.queue.get(s.shiftId)).desired === "run"
      )
        this.queue.move(s.shiftId, "prepared", this.clock.now());
    } catch {
      if (
        this.ready &&
        this.expire(this.queue.get(s.shiftId)).desired === "run"
      )
        this.queue.move(s.shiftId, "preflight", this.clock.now());
    } finally {
      this.abort = undefined;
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
    if (failure === "held" || failure === "limited") {
      this.queue.move(id, "budget", now);
      return;
    }
    if (failure === "storage" || failure === "busy") {
      this.queue.move(id, "storage", now);
      return;
    }
    if (current.desired === "pause") return;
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
    if (this.ready && this.expire(this.queue.get(s.shiftId)).desired !== "end")
      this.queue.settle(s, this.clock.now(), { ref });
  }
  private async investigate(s: Snapshot) {
    if (!this.execute) throw Error("Missing preflight");
    this.abort = new AbortController();
    this.drain = new AbortController();
    const work = new Work(this.queue, this.vault, s, {
      now: this.clock.now,
      signal: this.abort.signal,
      onLeaseLost: () => {
        if (this.work === work && !this.abort?.signal.aborted) this.loseLease();
      },
    });
    this.work = work;
    try {
      const result = await this.execute(work, this.drain.signal);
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
