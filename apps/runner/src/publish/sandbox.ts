import { mock, onTestFinished } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  publication,
  type Identity,
} from "../../../../packages/adapters/src/fork/identity";
import type { Observation } from "../../../../packages/adapters/src/fork/observe";
import type { Draft } from "../../../../packages/adapters/src/fork/transport";
import { trialPlan } from "../../../../packages/contracts/src";
import { Publications } from "../../../../packages/storage/src/shifts/publications";
import { Queue } from "../../../../packages/storage/src/shifts/queue";
import { openVault } from "../../../../packages/storage/src/vault";
import type { Change } from "../../../../packages/workflows/src/change";
import { migrations } from "../scope";
import { Work } from "../work";
import { sample } from "./sample";

export async function sandbox(
  local = false,
  pin = true,
  durationSec = 300,
  extra: readonly string[] = [],
  requestLimit?: number,
) {
  const home = mkdtempSync(join(import.meta.dir, ".draft-"));
  const cleanup = new DisposableStack();
  onTestFinished(() => cleanup.dispose());
  cleanup.defer(() => rmSync(home, { recursive: true, force: true }));
  const vault = openVault(join(home, "state"), migrations);
  cleanup.defer(vault.close);
  const queue = new Queue(vault.db);
  const base = trialPlan("isWithinInterval");
  const plan = local
    ? base
    : {
        ...base,
        modules: [...base.modules, ...extra],
        mode: "shift",
        output: "draft",
        prLimit: 1,
        requestLimit: requestLimit ?? base.requestLimit,
        durationSec,
      };
  const { shiftId } = queue.start("run", plan, 1000, true);
  let time = 1400;
  const options = { now: () => time };
  const active = () =>
    new Work(queue, vault, queue.move(shiftId, "prepared", time), options);
  const work = active();
  const { study, change, test } = await sample(
    shiftId,
    work.lease.plan.target.baseSha,
  );
  const book = new Publications(queue);
  const identity = publication(change.mutationIds, change.base);
  const save = () =>
    book.pin(
      work.lease,
      {
        key: identity.key,
        head: change.head,
        parent: change.parent,
        changeRef: vault.write(change),
        studyRef: vault.write(study),
        round: 0,
      },
      time,
    );
  if (!local && pin) save();
  let state: Observation = { state: "absent" };
  const remote = {
    verify: mock(async (_change: Change) => {}),
    authorize: mock(async () => {}),
    inspect: mock(async (_id: Identity) => state),
    push: mock(async (item: Change, _id: Identity) => {
      state =
        state.state === "draft"
          ? { ...state, head: item.head }
          : { state: "branch", head: item.head };
    }),
    create: mock(async (_draft: Draft) => {
      state = { state: "draft", pr: 7, head: change.head };
    }),
  };
  function restart() {
    queue.restart(++time);
    time++;
    return active();
  }
  const current = () => book.entries(shiftId).at(-1)!;
  return {
    queue,
    book,
    vault,
    work,
    change,
    study,
    test,
    shiftId,
    remote,
    identity,
    current,
    restart,
    save,
    setState(next: Observation) {
      state = next;
    },
    tick(ms: number) {
      time += ms;
    },
  };
}
