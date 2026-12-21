import { lstatSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import {
  cleanupOwned,
  dockerDaemon,
  execute,
  prepare,
  type Execute,
  type Installation,
} from "../../../packages/adapters/src/host";
import { validateOwner } from "../../../packages/adapters/src/host/workers";
import {
  rankModules,
  type Ranking,
} from "../../../packages/adapters/src/ranking";
import type { readSignals } from "../../../packages/adapters/src/signals";
import { Lab } from "../../../packages/adapters/src/lab";
import { fingerprint, shiftSchema } from "../../../packages/contracts/src";
import {
  check,
  ensureDirectory,
  guard,
  location,
  persist,
  privateDirectory,
  publish,
  readPrivate,
} from "../../../packages/storage/src/owner";
import { saveStudy, type Study } from "../../../packages/workflows/src/bundle";
import type { Ports } from "../../../packages/workflows/src/investigate";
import { livePorts } from "../../../packages/workflows/src/live";
import {
  createMetaProvider,
  type Transport,
} from "../../../packages/workflows/src/meta";
import { checkFork } from "../../../packages/adapters/src/fork/access";
import { forkApi } from "../../../packages/adapters/src/fork/transport";
import { publishStudy } from "./publish";
import { livePublisher } from "./publish/live";
import { runScanScope, runScope } from "./scope";
import type { Work } from "./work";

type RunSlot = (work: Work, drain: AbortSignal) => Promise<Study | null>;
export type Session = RunSlot & {
  scan?: RunSlot;
  publish?: (work: Work, study: Study, drain: AbortSignal) => Promise<void>;
};
type Pin = (binding: string) => void;
export type Runtime = {
  checkDraft?: (signal: AbortSignal) => Promise<void>;
  rank?: (
    modules: string[],
    history: Record<string, number>,
    signal: AbortSignal,
  ) => Promise<Ranking>;
  reap: (owner: string, legacy?: boolean, pin?: Pin) => Promise<number>;
  prepare: (owner: string, signal: AbortSignal, pin?: Pin) => Promise<Session>;
  save: (study: Study) => Promise<void>;
};

type PortOptions = { owner: string; lab: Lab; signals?: typeof readSignals };
type Dependencies = {
  checkDraft?: (root: string, signal: AbortSignal) => Promise<void>;
  publish?: typeof publishStudy;
  exec: Execute;
  cleanupOwned: typeof cleanupOwned;
  prepare: typeof prepare;
  rank: typeof rankModules;
  livePorts: (
    install: Installation,
    timezone: string,
    signal: AbortSignal | undefined,
    options: PortOptions,
  ) => Ports;
  transport: Transport;
};
const defaults: Dependencies = {
  exec: execute,
  cleanupOwned,
  prepare,
  livePorts,
  transport: fetch,
  rank: rankModules,
};

function scopedTransport(send: Transport, parent?: AbortSignal): Transport {
  if (!parent) return send;
  return async (url, init) => {
    const signal = init.signal
      ? AbortSignal.any([parent, init.signal])
      : parent;
    signal.throwIfAborted();
    return send(url, { ...init, signal });
  };
}

export function driver(
  home: string,
  toolchain: string,
  apiKey: string,
  deps: Dependencies = defaults,
): Runtime {
  const root = location(home);
  let installed: string | undefined;
  function directory(name: "cache" | "runs" | "worker-daemons") {
    ensureDirectory(root);
    const path = join(root, name);
    ensureDirectory(path);
    return path;
  }

  async function binding(owner: string, signal?: AbortSignal) {
    validateOwner(owner);
    signal?.throwIfAborted();
    const cache = directory("cache");
    const daemon = await dockerDaemon(cache, deps.exec, signal);
    signal?.throwIfAborted();
    const confirm = guard("Invalid worker binding", () => {
      const parent = directory("worker-daemons");
      const marker = join(parent, owner);
      const expected = fingerprint({ owner, cache, daemon: daemon.id });
      const existing = lstatSync(marker, { throwIfNoEntry: false });
      if (existing) {
        privateDirectory(marker);
        check(
          readPrivate(join(marker, "identity"), 64) === expected,
          "Original Docker daemon required",
        );
      }
      return (pin?: Pin, staged = false) => {
        pin?.(expected);
        if (existing || staged) return;
        guard("Invalid worker binding", () => {
          const stage = mkdtempSync(join(parent, ".binding-"));
          persist(join(stage, "identity"), expected);
          publish(stage, marker);
        });
      };
    });
    return { cache, daemon, confirm };
  }
  return {
    async checkDraft(signal) {
      if (deps.checkDraft) return deps.checkDraft(root, signal);
      await checkFork(forkApi(root, signal));
    },
    async reap(owner, legacy = false, pin) {
      const { cache, daemon, confirm } = await binding(owner);
      if (!legacy) confirm(pin);
      const count = await deps.cleanupOwned(cache, owner, {
        legacy,
        exec: daemon.exec,
      });
      await daemon.verify();
      if (legacy) confirm(pin, !!pin);
      return count;
    },
    async rank(modules, history, signal) {
      if (!installed) throw Error("Installation required");
      return deps.rank(modules, history, { root: installed, signal });
    },
    async prepare(owner, signal, pin) {
      installed = undefined;
      const { cache, daemon, confirm } = await binding(owner, signal);
      confirm(pin);
      const install = await deps.prepare(cache, toolchain, {
        owner,
        signal,
        exec: daemon.exec,
      });
      signal.throwIfAborted();
      installed = install.root;
      function portsFor(work: Work) {
        const active = work.options.signal;
        const { module, timezone } = work.scope;
        const fixed = work.options.signals;
        if (work.lease.schedule && !fixed)
          throw Error("Missing scheduled signals");
        const lab = new Lab(install, {
          timezone,
          owner,
          signal: active,
          exec: daemon.exec,
        });
        const adapters: PortOptions = { owner, lab };
        if (fixed)
          adapters.signals = async (name, signal) => {
            signal?.throwIfAborted();
            if (name !== module) throw Error("Unexpected scheduled module");
            return fixed;
          };
        return deps.livePorts(install, timezone, active, adapters);
      }
      const execute: Session = async (work, drain) => {
        const active = work.options.signal;
        await daemon.verify(active);
        const provider = createMetaProvider(
          apiKey,
          scopedTransport(deps.transport, active),
        );
        return runScope(work, provider, portsFor(work), { drain });
      };
      execute.scan = async (work, drain) => {
        await daemon.verify(work.options.signal);
        const { test, scan, signals } = portsFor(work);
        return runScanScope(work, { test, scan, signals }, drain);
      };
      execute.publish = async (work, study, drain) => {
        await daemon.verify(work.options.signal);
        const remote = livePublisher(work, {
          install,
          owner,
          exec: daemon.exec,
          ports: portsFor(work),
        });
        await (deps.publish ?? publishStudy)(work, study, remote, drain);
      };
      return execute;
    },
    async save(study) {
      const id = shiftSchema.shape.shiftId.parse(study.shiftId);
      const dir = join(directory("runs"), id);
      ensureDirectory(dir);
      await saveStudy(dir, study);
    },
  };
}
