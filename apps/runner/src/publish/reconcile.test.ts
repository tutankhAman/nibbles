import { expect, test } from "bun:test";
import { deliver } from "./delivery";
import { sandbox } from "./sandbox";
import { recordedChecks } from "./summary";
import { reconcileFork } from "./reconcile";

type Scene = Awaited<ReturnType<typeof sandbox>>;
function finish({ queue, shiftId }: Scene) {
  queue.move(shiftId, "user", 1500);
  queue.ledger.recover(shiftId, 1510);
  queue.move(shiftId, "finish", 1520);
}
async function uncertain(action: "push" | "create") {
  const s = await sandbox();
  s.remote[action].mockRejectedValueOnce(Error("unknown outcome"));
  expect((await deliver(s.work, s.change, s.remote)).state).toBe("uncertain");
  return s;
}
function reconcile({ vault, queue, shiftId, remote }: Scene) {
  return reconcileFork(vault, queue, shiftId, remote.inspect, () => 1600);
}
function frozen({ vault, queue, shiftId }: Scene) {
  return {
    shift: queue.get(shiftId),
    results: queue.results(shiftId),
    report: recordedChecks(vault, queue, shiftId),
  };
}

test.each(["push", "create"] as const)(
  "terminal recovery confirms only a held %s and freezes the publication report",
  async (op) => {
    const s = await uncertain(op);
    finish(s);
    const before = frozen(s);
    const jobId = op === "push" ? "0.fork.0.push" : "0.fork.0.pr";
    const seen =
      op === "push"
        ? { state: "branch" as const, head: s.change.head }
        : { state: "closed" as const, head: s.change.head, pr: 7 };
    s.setState(seen);
    s.remote.inspect.mockClear();
    expect(await reconcile(s)).toEqual({ confirmed: 1, held: 0 });
    expect(await reconcile(s)).toEqual({ confirmed: 0, held: 0 });
    expect(s.remote.inspect.mock.calls).toEqual([[s.identity]]);
    expect(s.remote.push).toHaveBeenCalledTimes(1);
    expect(s.remote.create).toHaveBeenCalledTimes(op === "push" ? 0 : 1);
    expect(frozen(s)).toEqual(before);
    const ref = s.queue.ledger.ref(s.shiftId, jobId)!;
    expect(s.vault.read(ref)).toEqual({
      ...seen,
      key: s.identity.key,
      state: op === "push" ? "pushed" : "closed",
    });
    expect(s.queue.ledger.totals(s.shiftId)).toMatchObject({
      unknown: 0,
      prs: op === "push" ? 0 : 1,
      reservedPrs: 0,
    });
    expect(
      s.queue.events(s.shiftId).filter((e) => e.kind === "recovery"),
    ).toMatchObject([
      {
        kind: "recovery",
        role: "publisher",
        outcome: "succeeded",
        jobId,
        resultRef: ref,
      },
    ]);
  },
);

test("running, paused and draining shifts stay with the worker", async () => {
  const s = await uncertain("push");
  const { queue, shiftId } = s;
  s.remote.inspect.mockClear();
  await expect(reconcile(s)).rejects.toThrow();
  queue.act("pause", shiftId, "pause", queue.get(shiftId).revision, 1450);
  queue.move(shiftId, "boundary", 1451);
  await expect(reconcile(s)).rejects.toThrow();
  queue.move(shiftId, "user", 1500);
  await expect(reconcile(s)).rejects.toThrow();
  expect(s.remote.inspect).not.toHaveBeenCalled();
  expect(queue.ledger.totals(shiftId).unknown).toBe(1);
});
