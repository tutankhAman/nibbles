import { expect, onTestFinished, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fingerprint, trialPlan } from "../../../../packages/contracts/src";
import type { TimelineEvent as Event } from "../../../../packages/contracts/src/timeline";
import { fixture } from "../../../runner/src/fixtures/fault";
import { recording } from "../../../runner/src/report/recordings";
import { inspect } from "./timeline";

const { status, events } = recording();
// Keep sequence counters coherent so the tests exercise the actual graph.
function replay(edits: Event[]) {
  let checkpoint = 0;
  const rows = edits.map((e, i) => ({
    ...e,
    seq: i + 1,
    ...(e.kind === "checkpoint" && { checkpoint: ++checkpoint }),
  }));
  return inspect(
    {
      ...status,
      ended: status.ended!,
      reason: status.reason!,
      checkpoint,
      latest: rows.at(-1)!,
    },
    rows,
  );
}

test.each(["999", "6", "00"])(
  "rejects Omega step %s in place of input",
  (index) => {
    const changed = events.map((e) =>
      e.checkpoint === 1 ? { ...e, message: "Omega step " + index } : e,
    );
    expect(() => replay(changed)).toThrow("checkpoint_order");
  },
);

test.each([
  [1, "signals"],
  [2, "planner"],
  [6, "verify"],
  [7, "publish"],
] as const)("checkpoint %i needs the earlier %s receipt", (seq, key) => {
  const cp = events.find((e) => e.checkpoint === seq)!;
  const rows = events.filter((e) => e !== cp);
  const i = rows.findIndex((e) => e.jobId === "0." + key);
  rows.splice(i, 0, { ...cp, at: rows[i].at });
  expect(() => replay(rows)).toThrow("checkpoint_receipt");
});

test("a successful publish cannot replace the final node", () => {
  expect(() =>
    replay(events.filter((e) => e.message !== "Omega step 7")),
  ).toThrow("checkpoint_order");
  for (const message of ["Omega step 7", "Omega finished"]) {
    const i = events.findIndex((e) => e.message === message);
    expect(() => replay(events.toSpliced(i, 0, events[i]))).toThrow(
      "checkpoint_order",
    );
  }
});

test("a failed graph cannot advance in the same generation", () => {
  const i = events.findIndex((e) => e.message === "Omega step 5");
  const failed = { ...events[i], message: "Omega failed" };
  expect(() => replay(events.toSpliced(i, 0, failed))).toThrow(
    "failed_checkpoint",
  );
  expect(() =>
    replay(events.toSpliced(i, 0, { ...failed, outcome: "failed" })),
  ).toThrow("checkpoint_order");
});

async function restart(corrupt: number, pause: boolean) {
  const root = mkdtempSync(join(import.meta.dir, ".omega-check-"));
  const drain = new AbortController();
  const f = fixture(root, (point, calls) => {
    if (
      pause &&
      point === "after-checkpoint" &&
      calls.at(-1) === "investigator"
    )
      drain.abort();
  });
  onTestFinished(() => {
    f.vault.close();
    rmSync(root, { recursive: true, force: true });
  });
  const { shiftId } = f.queue.start(
    "test",
    trialPlan("isWithinInterval"),
    Date.now(),
  );
  const first = await f.run(f.prepare(), drain.signal);
  expect(first === null).toBe(pause);
  const before = pause ? 4 : 9;
  expect(f.queue.status()?.checkpoint).toBe(before);
  f.vault.db.run("UPDATE omega_checkpoints SET checksum='bad' WHERE seq>?", [
    before - corrupt,
  ]);
  f.queue.restart(Date.now());
  const work = f.prepare();
  const study = await f.run(work);
  f.queue.settle(work.lease, Date.now(), { ref: fingerprint(study) });
  f.queue.move(shiftId, "finish", Date.now());
  const final = f.queue.status(shiftId)!;
  const closed = { ...final, ended: final.ended!, reason: final.reason! };
  const rows = f.queue.events(shiftId);
  expect(f.calls).toEqual(["planner", "scan", "investigator", "engineer"]);
  expect(inspect(closed, rows).activity.scopes.size).toBe(1);
  return { closed, rows };
}

test("a restart restores one of the last three snapshots and reuses committed results", async () => {
  const { closed, rows } = await restart(2, true);
  expect(rows.find((e) => e.checkpoint === 5)?.message).toBe("Omega step 2");
  const tooFar = rows.map((e) =>
    e.checkpoint === 5 ? { ...e, message: "Omega step 1" } : e,
  );
  expect(() => inspect(closed, tooFar)).toThrow("checkpoint_order");
});

test.each([0, 1, 2])(
  "restore before scope settlement with %i bad snapshots",
  async (corrupt) => {
    const { closed } = await restart(corrupt, false);
    expect(closed.checkpoint).toBe(9 + corrupt);
  },
);
