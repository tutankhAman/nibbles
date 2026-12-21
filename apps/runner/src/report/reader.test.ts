import { Database } from "bun:sqlite";
import { expect, onTestFinished, spyOn, test } from "bun:test";
import {
  fingerprint,
  forkBase,
  trialPlan,
} from "../../../../packages/contracts/src";
import { ledgerSql } from "../../../../packages/storage/src/ledger";
import {
  Queue,
  resultSql,
} from "../../../../packages/storage/src/shifts/queue";
import { shiftSql } from "../../../../packages/storage/src/shifts/registry";
import type { Vault } from "../../../../packages/storage/src/vault";
import { sandbox } from "../publish/sandbox";
import { recording } from "./recordings";
import { createReportReader } from "./reader";

const name = "isWithinInterval";
const { study } = recording();
const id = study.finding!.mutation.id;
function fixture(modules = [name, "getMonth"], timezones = ["UTC"]) {
  const db = new Database(":memory:", { strict: true });
  onTestFinished(() => db.close());
  db.exec(ledgerSql + shiftSql + resultSql);
  const queue = new Queue(db);
  const records = new Map<string, unknown>();
  const reads: string[] = [];
  const vault: Vault = {
    db,
    root: "",
    write(value) {
      const key = fingerprint(value);
      records.set(key, value);
      return key;
    },
    read<T>(key: string) {
      reads.push(key);
      if (!records.has(key)) throw Error("private-vault-diagnostics");
      return records.get(key) as T;
    },
    close() {
      throw Error("Unexpected close");
    },
    backup() {
      throw Error("Unexpected backup");
    },
  };
  const plan = { ...trialPlan(name), mode: "shift", modules, timezones };
  const { shiftId } = queue.start("start", plan, 1000);
  let lease = queue.move(shiftId, "prepared", 1100);
  let now = 1100;
  function commit(timezone: string, stop?: "preflight") {
    const ref = vault.write({ ...study, shiftId, timezone });
    const job = queue.ledger.begin({
      shiftId,
      jobId: lease.slot + ".publish",
      digest: ref,
      deadline: lease.deadline,
      now: ++now,
    });
    if (job.kind !== "claimed") throw Error("Unclaimed study");
    queue.ledger.finish(job.claim, ++now, ref);
    lease = queue.settle(lease, ++now, { ref, stop });
    return ref;
  }
  function block() {
    lease = queue.settle(lease, ++now, { reason: "worker" });
  }
  return {
    queue,
    shiftId,
    reads,
    records,
    commit,
    block,
    vault,
    read: createReportReader(queue, vault),
  };
}

test("draft checks are read once per publication change and never refreshed from outside", async () => {
  const { queue, vault, shiftId, current, book, work, remote } =
    await sandbox();
  const reads = spyOn(vault, "read");
  const read = createReportReader(queue, vault);
  const first = await read(shiftId);
  expect(first.report.checks.publications[0].state).toBe("prepared");
  const cold = reads.mock.calls.length;
  expect(cold).toBeGreaterThan(0);
  queue.pulse(1500);
  expect((await read(shiftId)).report.checks).toEqual(first.report.checks);
  expect(reads).toHaveBeenCalledTimes(cold);
  book.mark(work.lease, current(), 1600, { state: "blocked" });
  const last = await read(shiftId);
  expect(last.report.checks.publications[0].state).toBe("blocked");
  expect(first.report.checks.publications[0].state).toBe("prepared");
  expect(remote.inspect).not.toHaveBeenCalled();
});

test("a preflight stop keeps its accepted study, original proof and unfinished scopes", async () => {
  const { queue, shiftId, commit, read } = fixture();
  const ref = commit("UTC", "preflight");
  for (const state of ["draining", "partial"]) {
    const view = await read(shiftId);
    expect(view.report).toMatchObject({
      state,
      reason: "preflight",
      accepted: 1,
      remaining: 1,
      plan: { target: { baseSha: forkBase } },
    });
    expect(view.proof(0, id).studyRef).toBe(ref);
    if (state === "draining") queue.move(shiftId, "finish", 1400);
  }
});

test("large reads yield between pages, fix the cursor and process only new work on the next heartbeat", async () => {
  const modules = [
    name,
    ...Array.from({ length: 219 }, (_, i) => "sample" + i),
  ];
  const zones = ["UTC", "Europe/Paris", "Asia/Kolkata"];
  const { queue, shiftId, commit, block, reads, read } = fixture(
    modules,
    zones,
  );
  const refs: string[] = [];
  for (let index = 0; index < 650; index++) {
    if (index % modules.length) block();
    else refs.push(commit(zones[index / modules.length]));
  }
  const first = queue.status(shiftId)!;
  const results = spyOn(queue, "results");
  const events = spyOn(queue, "events");
  let tick = false;
  setImmediate(() => {
    tick = true;
  });
  const pending = read(shiftId);
  const concurrent = read(shiftId);
  block();
  const [view, other] = await Promise.all([pending, concurrent]);
  expect(tick).toBeTrue();
  expect(view.report).toEqual(other.report);
  expect(view.report).toMatchObject({
    cursor: first.latest!.seq,
    accepted: 3,
    blocked: 647,
    remaining: 10,
    summary: { total: 20, detected: 1 },
  });
  expect(view.report.blockers).toHaveLength(10);
  expect(reads).toEqual(refs);
  expect(results.mock.calls.map((call) => call[1])).toEqual([0, 300, 600]);
  expect(events.mock.calls.map((call) => call[1])).toEqual([0, 300, 600]);
  queue.pulse(3000);
  const next = await read(shiftId);
  expect(next.report).toMatchObject({
    cursor: first.latest!.seq + 2,
    blocked: 648,
    remaining: 9,
  });
  expect(reads).toEqual(refs);
  expect(events.mock.calls.at(-1)).toEqual([shiftId, first.latest!.seq, 2]);
  expect(results.mock.calls.at(-1)).toEqual([shiftId, 650, 1]);
  queue.pulse(4000);
  await read(shiftId);
  expect(results).toHaveBeenCalledTimes(4);
  expect(reads).toEqual(refs);
  expect(next.proof(440, id).observations.map((o) => o.timezone)).toEqual(
    zones,
  );
  expect(reads).toEqual([...refs, refs[2]]);
}, 15000);

test("a later zone cannot change an earlier proof or add a new slot to its report", async () => {
  const { shiftId, commit, read } = fixture([name], ["UTC", "Europe/Paris"]);
  commit("UTC");
  const first = read(shiftId);
  commit("Europe/Paris");
  const [original, next] = await Promise.all([first, read(shiftId)]);
  expect(original.proof(0, id).observations).toHaveLength(1);
  expect(() => original.proof(1, id)).toThrow("Invalid report data");
  expect(next.proof(1, id).observations).toHaveLength(2);
  expect(next.report.summary.total).toBe(original.report.summary.total);
});

test("coalesced readers discard invalid pages and mismatched publication receipts together", async () => {
  const { queue, shiftId, commit, read } = fixture();
  commit("UTC");
  async function rejectBoth() {
    const errors = await Promise.allSettled([read(shiftId), read(shiftId)]);
    expect(
      errors.map((x) => x.status === "rejected" && x.reason.message),
    ).toEqual(["Invalid report data", "Invalid report data"]);
  }
  spyOn(queue, "events").mockReturnValueOnce([]);
  await rejectBoth();
  spyOn(queue.ledger, "ref").mockReturnValueOnce("0".repeat(64));
  await rejectBoth();
  expect((await read(shiftId)).report.accepted).toBe(1);
});

test("a failed read cannot seed a partial index or expose private evidence errors", async () => {
  const { shiftId, read, records, commit } = fixture();
  const ref = commit("UTC");
  const saved = records.get(ref);
  records.delete(ref);
  await expect(read(shiftId)).rejects.toThrow("Invalid report data");
  records.set(ref, saved);
  const projected = await read(shiftId);
  expect(projected.report.accepted).toBe(1);
  records.delete(ref);
  expect(() => projected.proof(0, id)).toThrow("Invalid report data");
});
