import { checkFork } from "../../../../packages/adapters/src/fork/access";
import { observe } from "../../../../packages/adapters/src/fork/observe";
import { pushTestCommit } from "../../../../packages/adapters/src/fork/push";
import { forkApi } from "../../../../packages/adapters/src/fork/transport";
import { readGate } from "../../../../packages/adapters/src/gate";
import type {
  Installation,
  Execute,
} from "../../../../packages/adapters/src/host";
import {
  prepareChange,
  verifyChange,
} from "../../../../packages/workflows/src/change";
import type { Ports } from "../../../../packages/workflows/src/investigate";
import { repair } from "../../../../packages/workflows/src/repair";
import type { Work } from "../work";
import type { Publisher } from "./index";

const defaults = {
  forkApi,
  checkFork,
  observe,
  pushTestCommit,
  readGate,
  prepareChange,
  verifyChange,
  repair,
};
type Bound = {
  install: Installation;
  owner: string;
  exec: Execute;
  ports: Ports;
};

export function livePublisher(
  work: Work,
  { install, owner, exec, ports }: Bound,
  deps = defaults,
): Publisher {
  const { signal } = work.options;
  const api = deps.forkApi(install.root, signal);
  return {
    authorize: () => deps.checkFork(api),
    inspect: (identity) => deps.observe(api.github, identity),
    prepare: (study, parent, at) =>
      deps.prepareChange(install, [study], {
        owner,
        exec,
        signal,
        base: work.lease.plan.target.baseSha,
        parent,
        at,
      }),
    verify: (change) => deps.verifyChange(install, change, { signal }),
    push: ({ head, parent }, identity) =>
      deps.pushTestCommit(install, { identity, head, parent }, { signal }),
    create: api.create,
    read: (expected) => deps.readGate(expected, api),
    revise: (study, change, gate, attempt) =>
      deps.repair(study, change, gate, attempt, ports, work),
  };
}
