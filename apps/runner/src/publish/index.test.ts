import { expect, mock, test } from "bun:test";
import { workflows } from "../../../../packages/adapters/src/gate/actions";
import { dashboard } from "../../../../packages/adapters/src/gate/sonar";
import { type Expected } from "../../../../packages/adapters/src/gate/models";
import { gateSchema } from "../../../../packages/adapters/src/gate";
import { fingerprint } from "../../../../packages/contracts/src";
import { sandbox } from "./sandbox";
import { publishStudy } from "./index";

async function fixture() {
  const ctx = await sandbox(false, false);
  const { work, study, remote, change } = ctx;
  await work.perform(
    {
      key: "publish",
      role: "publisher",
      summary: "Save local study",
      input: {},
    },
    async () => study,
  );
  const prepare = mock(async () => change);
  const revise = mock(async () => {
    throw Error("Invalid test");
  });
  const read = mock(async ({ head, pr, branch }: Expected) =>
    gateSchema.parse({
      pr,
      head,
      branch,
      status: "ready",
      url: "https://github.com/tutankhAman/date-fns/pull/" + pr,
      checks: workflows.map(([name], i) => ({
        name,
        status: "ready",
        runId: i + 1,
        attempt: 1,
      })),
      sonar: {
        status: "ready",
        url: dashboard(pr),
        revision: head,
        findings: [],
      },
    }),
  );
  const ports = { ...remote, prepare, revise, read };
  const drains = new AbortController();
  const run = (w = work) => publishStudy(w, study, ports, drains.signal);
  return { ...ctx, prepare, revise, read, drains, ports, run };
}

test("only a locally committed verified study reaches a bound draft, with proof preserved across recovery", async () => {
  const {
    run,
    current,
    queue,
    shiftId,
    study,
    work,
    prepare,
    remote,
    revise,
    restart,
    read,
  } = await fixture();
  const entry = await run();
  expect(entry).toEqual(current());
  expect(entry).toMatchObject({
    state: "ready",
    round: 0,
    pr: 7,
    studyRef: fingerprint(study),
  });
  expect(work.read(entry!.gateRef!)).toMatchObject({
    status: "ready",
    head: entry!.head,
  });
  expect(await run(restart())).toEqual(entry);
  expect(queue.ledger.totals(shiftId)).toMatchObject({ unknown: 0, prs: 1 });
  for (const fn of [prepare, remote.push, remote.create, read])
    expect(fn).toHaveBeenCalledTimes(1);
  expect(revise).not.toHaveBeenCalled();
});

test("no internal caller can promote a trial or an uncommitted finding to a fork write", async () => {
  const { work, study, prepare, ports } = await fixture();
  const local = await sandbox(true, false);
  const signal = new AbortController().signal;
  expect(
    await publishStudy(local.work, local.study, ports, signal),
  ).toBeUndefined();
  await expect(
    publishStudy(work, { ...study, focus: "conversion" }, ports, signal),
  ).rejects.toThrow();
  expect(prepare).not.toHaveBeenCalled();
});
test("mismatched changes, stop requests and verified duplicates cannot be pushed", async () => {
  const { prepare, change, run, remote } = await fixture();
  prepare.mockResolvedValueOnce({ ...change, timezone: "Asia/Kolkata" });
  await expect(run()).rejects.toThrow();
  expect(remote.push).not.toHaveBeenCalled();
  const blocked = await fixture();
  blocked.drains.abort();
  await expect(blocked.run()).rejects.toThrow();
  expect(blocked.prepare).not.toHaveBeenCalled();
});
test("a failure outside the test remains reviewable without requesting a repair", async () => {
  const { identity, change, run, revise, read } = await fixture();
  const expected = {
    pr: 7,
    head: change.head,
    branch: identity.branch,
    marker: identity.marker,
    paths: [change.path],
  };
  const ready = await read(expected);
  read.mockResolvedValueOnce({
    ...ready,
    status: "failed",
    sonar: { ...ready.sonar, status: "failed" },
  });
  expect(await run()).toMatchObject({ state: "failed", round: 0, pr: 7 });
  expect(revise).not.toHaveBeenCalled();
});
test("a verified problem on the new lines reaches the bounded engineer and leaves the original proof available on rejection", async () => {
  const { identity, change, run, revise, read, current, work } =
    await fixture();
  const ready = await read({
    pr: 7,
    head: change.head,
    branch: identity.branch,
    marker: identity.marker,
    paths: [change.path],
  });
  read.mockResolvedValue({
    ...ready,
    status: "failed",
    sonar: {
      ...ready.sonar,
      status: "failed",
      findings: [{ path: change.path, rule: "typescript:S1234", line: 4 }],
    },
  });
  expect(await run()).toMatchObject({ state: "failed", pr: 7, round: 0 });
  expect(revise).toHaveBeenCalledTimes(1);
  expect(work.read(current().changeRef)).toEqual(change);
});
