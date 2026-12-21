import { forkBase } from "../../../contracts/src";
import {
  advance,
  isFinal,
  TransitionError,
  type Transition,
  type Action,
  type Lifecycle,
} from "./lifecycle";
import { Registry, receipt, type Snapshot } from "./registry";

const commands = {
  pause: "Pause requested",
  resume: "Resume requested",
  end: "End requested",
};
function expired(s: Snapshot, now: number) {
  if (s.state === "draining" || isFinal(s.state)) return null;
  if (now < s.updated) return "clock";
  return now >= s.deadline ? "deadline" : null;
}

export class Control extends Registry {
  private persist(
    s: Snapshot,
    after: Lifecycle,
    action: Transition,
    now: number,
  ) {
    const at = Math.max(s.updated, now);
    const bump = Number(action === "restart" || action === "resume");
    this.db
      .query(
        `
    UPDATE shifts SET state=?,desired=?,reason=?,revision=revision+1,updated=?,heartbeat=?,ended=?,epoch=epoch+? WHERE shiftId=?
   `,
      )
      .run(
        after.state,
        after.desired,
        after.reason,
        at,
        at,
        isFinal(after.state) ? at : null,
        bump,
        s.shiftId,
      );
    const next = this.get(s.shiftId);
    if (action === "pause" || action === "resume" || action === "end") {
      this.append(next, at, { kind: "command", message: commands[action] });
    } else if (action === "incompatible") {
      this.append(next, at, {
        kind: "state",
        message: "Incompatible checkpoint, shift paused",
        outcome: "inconclusive",
      });
    } else {
      const suffix = after.reason ? " (" + after.reason + ")" : "";
      this.append(next, at, {
        kind: action === "restart" ? "recovery" : "state",
        message:
          (action === "restart" ? "Controller restarted, " : "Shift ") +
          after.state +
          suffix,
        outcome: after.state === "failed" ? "failed" : "succeeded",
      });
    }
    return next;
  }
  move(
    id: string,
    action: Exclude<Transition, Action>,
    now: number,
    cleanupFailed = false,
  ) {
    return this.atomic(() => {
      const s = this.get(id);
      const after = advance(s, action, {
        accepted: s.accepted,
        blocked: s.blocked,
        cleanupFailed,
      });
      if (action === "prepared" && expired(s, now)) throw new TransitionError();
      return this.persist(s, after, action, now);
    });
  }
  private timed(s: Snapshot, now: number) {
    const stop = expired(s, now);
    return stop ? this.move(s.shiftId, stop, now) : s;
  }
  act(
    key: string,
    shiftId: string,
    action: Action,
    revision: number,
    now: number,
    observed = false,
  ) {
    // A CLI read is a precondition on the initial action, not part of the user's command.
    const request = {
      shiftId,
      action,
      revision: observed ? "observed" : revision,
    };
    return this.once(key, request, () => {
      const s = this.timed(this.get(shiftId), now);
      if (
        s.revision !== revision ||
        (action === "resume" && s.plan.target.baseSha !== forkBase)
      )
        return receipt(s, "conflict");
      try {
        return receipt(this.persist(s, advance(s, action), action, now));
      } catch (error) {
        if (error instanceof TransitionError) return receipt(s, "conflict");
        throw error;
      }
    });
  }
  private interruption(s: Snapshot, now: number) {
    this.append(s, Math.max(now, s.updated), {
      kind: "interruption",
      message: "Observation gap",
      gapMs: Math.max(0, now - s.heartbeat),
      outcome: "inconclusive",
    });
  }
  restart(now: number) {
    return this.atomic(() => {
      const s = this.active();
      if (!s) return null;
      this.ledger.recover(s.shiftId, Math.max(now, s.updated));
      this.interruption(s, now);
      return this.move(this.timed(s, now).shiftId, "restart", now);
    });
  }
  pulse(now: number) {
    return this.atomic(() => {
      const s = this.active();
      if (!s) return null;
      if (now - s.heartbeat >= 30000) this.interruption(s, now);
      const seen = this.timed(s, now);
      if (seen.desired === "end") return seen;
      this.db
        .query("UPDATE shifts SET heartbeat=?,updated=? WHERE shiftId=?")
        .run(now, now, s.shiftId);
      this.append(s, now, {
        kind: "heartbeat",
        message: "Controller " + s.state,
      });
      return { ...seen, heartbeat: now, updated: now };
    });
  }
}
