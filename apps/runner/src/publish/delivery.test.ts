import { ForkBaseError } from "../../../../packages/adapters/src/fork/access";
import { expect, test } from "bun:test";
import { fingerprint } from "../../../../packages/contracts/src";
import { deliver, job } from "./delivery";
import { sandbox } from "./sandbox";

test("dispatch only after durable intent and pin the exact witnessed PR", async () => {
  const {
    work,
    queue,
    remote,
    change,
    current,
    shiftId,
    setState,
    restart,
    identity,
  } = await sandbox();
  let push = "",
    create = "";
  remote.push.mockImplementationOnce(async (item, id) => {
    push = queue.status()?.activeJob ?? "";
    expect(id).toEqual(identity);
    expect(fingerprint(item)).toBe(current().changeRef);
    setState({ state: "branch", head: change.head });
  });
  remote.create.mockImplementationOnce(async (draft) => {
    create = queue.status()?.activeJob ?? "";
    expect(draft.body).toContain(identity.marker);
    expect(queue.ledger.totals(shiftId).reservedPrs).toBe(1);
    setState({ state: "draft", pr: 7, head: change.head });
  });
  const row = await deliver(work, change, remote);
  expect(row).toMatchObject({ state: "draft", pr: 7, head: change.head });
  expect(push).toBe("0.fork.0.push");
  expect(create).toBe("0.fork.0.pr");
  expect(queue.ledger.totals(shiftId)).toMatchObject({
    prs: 1,
    unknown: 0,
    reservedPrs: 0,
  });
  expect(await deliver(restart(), change, remote)).toEqual(row);
  expect(remote.push).toHaveBeenCalledTimes(1);
  expect(remote.create).toHaveBeenCalledTimes(1);
  expect(remote.authorize).toHaveBeenCalledTimes(2);
});

test.each(["push", "create"] as const)(
  "lost %s response reconciles one matching branch and pull request",
  async (op) => {
    const { remote, work, change, setState, queue, shiftId } = await sandbox();
    remote[op].mockImplementationOnce(async () => {
      setState(
        op === "push"
          ? { state: "branch", head: change.head }
          : { state: "draft", pr: 7, head: change.head },
      );
      throw Error("private");
    });
    expect(await deliver(work, change, remote)).toMatchObject({
      state: "draft",
      pr: 7,
    });
    expect(remote[op]).toHaveBeenCalledTimes(1);
    expect(queue.ledger.totals(shiftId)).toMatchObject({ unknown: 0, prs: 1 });
    expect(JSON.stringify(queue.events(shiftId))).not.toContain("private");
  },
);

test.each(["push", "create"] as const)(
  "lost %s acknowledgement holds its reservation until an independent read confirms it",
  async (op) => {
    const { remote, work, change, setState, queue, shiftId, restart } =
      await sandbox();
    remote[op].mockRejectedValueOnce(Error("private"));
    expect(await deliver(work, change, remote)).toMatchObject({
      state: "uncertain",
    });
    expect(await deliver(restart(), change, remote)).toMatchObject({
      state: "uncertain",
    });
    expect(queue.ledger.totals(shiftId)).toMatchObject({
      unknown: 1,
      prs: 0,
      reservedPrs: op === "create" ? 1 : 0,
    });
    setState(
      op === "push"
        ? { state: "branch", head: change.head }
        : { state: "draft", pr: 7, head: change.head },
    );
    expect(await deliver(restart(), change, remote)).toMatchObject({
      state: "draft",
      pr: 7,
    });
    expect(queue.ledger.totals(shiftId)).toMatchObject({
      unknown: 0,
      prs: 1,
      reservedPrs: 0,
    });
    expect(remote.push).toHaveBeenCalledTimes(1);
    expect(remote.create).toHaveBeenCalledTimes(1);
  },
);

test("local mode, wrong commits and missing journal entries cannot acquire a write capability", async () => {
  for (const local of [true, false]) {
    const { work, remote, change, save } = await sandbox(local, false);
    await expect(deliver(work, change, remote)).rejects.toThrow();
    if (!local) {
      save();
      await expect(
        deliver(work, { ...change, head: "e".repeat(40) }, remote),
      ).rejects.toThrow();
    }
    expect(remote.push).not.toHaveBeenCalled();
    expect(remote.create).not.toHaveBeenCalled();
  }
});

test.each([
  "closed",
  "human",
  "merged",
  "draft",
  "branch",
  "conflict",
] as const)(
  "a prior %s on the same branch is never overwritten or recreated",
  async (state) => {
    const { work, remote, change, setState } = await sandbox();
    const head = "b".repeat(40);
    setState(
      state === "branch"
        ? { state, head }
        : state === "conflict"
          ? { state }
          : { state, head, pr: 3 },
    );
    const result = await deliver(work, change, remote);
    expect(["conflict", "closed", "human", "merged"]).toContain(result.state);
    expect(remote.push).not.toHaveBeenCalled();
    expect(remote.create).not.toHaveBeenCalled();
  },
);

test.each(["authorize", "inspect", "verify"] as const)(
  "block safely on failed %s before a write",
  async (key) => {
    const { work, remote, change, queue, shiftId } = await sandbox();
    remote[key].mockRejectedValueOnce(Error("private"));
    expect(await deliver(work, change, remote)).toMatchObject({
      state: "blocked",
    });
    expect(queue.ledger.totals(shiftId)).toMatchObject({ unknown: 0, prs: 0 });
    expect(remote.push).not.toHaveBeenCalled();
    expect(remote.create).not.toHaveBeenCalled();
  },
);

test("a crash during PR creation reconciles the held intent even after manual closure", async () => {
  const { work, remote, change, queue, restart, shiftId, setState } =
    await sandbox();
  remote.create.mockImplementationOnce(async () => {
    setState({ state: "closed", pr: 7, head: change.head });
    queue.restart(1400);
  });
  await expect(deliver(work, change, remote)).rejects.toThrow();
  expect(queue.ledger.totals(shiftId)).toMatchObject({
    unknown: 1,
    reservedPrs: 1,
  });
  expect(await deliver(restart(), change, remote)).toMatchObject({
    state: "closed",
    pr: 7,
  });
  expect(queue.ledger.totals(shiftId)).toMatchObject({ unknown: 0, prs: 1 });
  expect(remote.create).toHaveBeenCalledTimes(1);
});

test("a failed intent transaction cannot dispatch and a changed head between push and creation blocks the draft", async () => {
  const { work, remote, change, queue, setState } = await sandbox();
  queue.db.exec(
    "CREATE TRIGGER failintent BEFORE INSERT ON shift_events BEGIN SELECT RAISE(ABORT,'lost');END",
  );
  await expect(deliver(work, change, remote)).rejects.toThrow();
  expect(remote.push).not.toHaveBeenCalled();
  queue.db.exec("DROP TRIGGER failintent");
  remote.authorize
    .mockImplementationOnce(async () => {})
    .mockImplementationOnce(async () => {
      setState({ state: "branch", head: "f".repeat(40) });
    });
  expect(await deliver(work, change, remote)).toMatchObject({
    state: "conflict",
  });
  expect(remote.create).not.toHaveBeenCalled();
});

test("a delayed preflight cannot dispatch once another worker blocks the same publication", async () => {
  const { work, remote, change, queue, shiftId } = await sandbox();
  const entered = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  remote.inspect.mockImplementationOnce(async () => {
    entered.resolve();
    await finish.promise;
    return { state: "absent" as const };
  });
  const pending = deliver(work, change, remote);
  await entered.promise;
  remote.authorize.mockRejectedValueOnce(Error("private"));
  expect(await deliver(work, change, remote)).toMatchObject({
    state: "blocked",
  });
  finish.resolve();
  await expect(pending).rejects.toThrow("Publication changed");
  expect(queue.ledger.intent(shiftId, "0.fork.0.push")).toBeUndefined();
  expect(remote.push).not.toHaveBeenCalled();
});

test("a delayed preflight error cannot hide another worker's admitted push", async () => {
  const { work, remote, change, current, queue } = await sandbox();
  const entered = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<never>();
  remote.inspect.mockImplementationOnce(() => {
    entered.resolve();
    return finish.promise;
  });
  const pending = deliver(work, change, remote);
  await entered.promise;
  const intent = job(current(), "push");
  expect(
    queue.ledger.begin({ ...intent, now: 1400, deadline: work.lease.deadline })
      .kind,
  ).toBe("claimed");
  finish.reject(Error("private"));
  await expect(pending).rejects.toThrow("Publication changed");
  expect(current().state).toBe("prepared");
  expect(remote.push).not.toHaveBeenCalled();
});

test("a failed fork stop rolls back the blocked marker when local proof is missing", async () => {
  const { work, remote, change, current, queue, shiftId } = await sandbox();
  const before = queue.events(shiftId);
  remote.authorize.mockRejectedValueOnce(new ForkBaseError());
  await expect(deliver(work, change, remote)).rejects.toThrow(
    "Missing committed study",
  );
  expect(current().state).toBe("prepared");
  expect(queue.events(shiftId)).toEqual(before);
  expect(queue.results(shiftId)).toEqual([]);
  expect(remote.push).not.toHaveBeenCalled();
  expect(queue.ledger.intent(shiftId, "0.fork.0.push")).toBeUndefined();
});

test.each(["push", "pr"])(
  "the controller learns of a changed base before %s without reserving a write",
  async (method) => {
    const { work, remote, change, current, queue, shiftId, study } =
      await sandbox();
    await work.perform(
      {
        key: "publish",
        role: "publisher",
        summary: "Save local study",
        input: {},
      },
      async () => study,
    );
    if (method === "pr") remote.authorize.mockResolvedValueOnce(undefined);
    remote.authorize.mockRejectedValueOnce(new ForkBaseError());
    await expect(deliver(work, change, remote)).rejects.toThrow(ForkBaseError);
    expect(current().state).toBe("blocked");
    expect(queue.ledger.intent(shiftId, "0.fork.0." + method)).toBeUndefined();
    expect(remote.push).toHaveBeenCalledTimes(method === "push" ? 0 : 1);
    expect(remote.create).not.toHaveBeenCalled();
    // Restart before the controller gets a chance to handle the rejected delivery.
    const stopped = queue.restart(1500);
    expect(stopped).toMatchObject({
      state: "draining",
      reason: "preflight",
      accepted: 1,
    });
    expect(queue.results(shiftId).map((result) => result.ref)).toEqual([
      fingerprint(study),
    ]);
    expect(queue.move(shiftId, "finish", 1510).state).toBe("partial");
    expect(
      queue.events(shiftId).filter((e) => e.kind === "scope"),
    ).toHaveLength(1);
  },
);
