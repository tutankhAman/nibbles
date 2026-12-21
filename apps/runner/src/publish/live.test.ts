import { expect, mock, test } from "bun:test";
import type { Execute } from "../../../../packages/adapters/src/host";
import { expected } from "../../../../packages/adapters/src/gate/example";
import type { Gate } from "../../../../packages/adapters/src/gate";
import { digest } from "../../../../packages/contracts/src";
import type { Ports } from "../../../../packages/workflows/src/investigate";
import { sandbox } from "./sandbox";
import { draftNote } from "./note";
import { livePublisher } from "./live";

test("the publisher binds one worker and one abort signal to the current proof and remote", async () => {
  const { work, study, change, identity } = await sandbox(false, false);
  const signal = new AbortController().signal;
  work.options.signal = signal;
  const root = "/fixture";
  const install = { root, gitDir: root, targetDir: root, toolsDir: root };
  const exec: Execute = async () => {
    throw Error("Unexpected worker");
  };
  const owner = digest("worker");
  const ports = {} as Ports;
  const gate = { status: "failed" } as Gate;
  const create = mock(async () => ({ number: 1 }));
  const api = {
    create,
    viewer: async () => ({}),
    github: async () => [],
    sonar: async () => ({}),
  };
  const deps = {
    forkApi: mock(() => api),
    checkFork: mock(async () => {}),
    observe: mock(async () => ({ state: "absent" as const })),
    prepareChange: mock(async () => change),
    verifyChange: mock(async () => {}),
    pushTestCommit: mock(async () => {}),
    readGate: mock(async () => gate),
    repair: mock(async () => study),
  };
  const live = livePublisher(work, { install, owner, exec, ports }, deps);
  expect(deps.forkApi).toHaveBeenCalledWith(root, signal);
  expect(deps.checkFork).not.toHaveBeenCalled();
  await live.authorize();
  expect(deps.checkFork).toHaveBeenCalledWith(api);
  expect(await live.inspect(identity)).toEqual({ state: "absent" });
  expect(deps.observe).toHaveBeenCalledWith(api.github, identity);
  expect(await live.prepare(study, change.parent, 42)).toBe(change);
  expect(deps.prepareChange).toHaveBeenCalledWith(install, [study], {
    owner,
    exec,
    signal,
    base: work.lease.plan.target.baseSha,
    parent: change.parent,
    at: 42,
  });
  await live.verify(change);
  expect(deps.verifyChange).toHaveBeenCalledWith(install, change, { signal });
  await live.push(change, identity);
  expect(deps.pushTestCommit).toHaveBeenCalledWith(
    install,
    { identity, head: change.head, parent: change.parent },
    { signal },
  );
  const note = draftNote(change);
  await live.create(note);
  expect(create).toHaveBeenCalledWith(note);
  expect(await live.read(expected)).toBe(gate);
  expect(deps.readGate).toHaveBeenCalledWith(expected, api);
  expect(await live.revise(study, change, gate, 2)).toBe(study);
  expect(deps.repair).toHaveBeenCalledWith(study, change, gate, 2, ports, work);
});
