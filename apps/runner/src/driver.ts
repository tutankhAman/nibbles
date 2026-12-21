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
import { runScope } from "./scope";
import type { Work } from "./work";

export type Session = (work: Work, drain: AbortSignal) => Promise<Study | null>;
type Pin = (binding: string) => void;
export type Runtime = {
  reap: (owner: string, legacy?: boolean, pin?: Pin) => Promise<number>;
  prepare: (owner: string, signal: AbortSignal, pin?: Pin) => Promise<Session>;
  save: (study: Study) => Promise<void>;
};

type Dependencies = {
  exec: Execute;
  cleanupOwned: typeof cleanupOwned;
  prepare: typeof prepare;
  livePorts: (
    install: Installation,
    timezone: string,
    signal: AbortSignal | undefined,
    options: { owner: string; lab: Lab },
  ) => Ports;
  transport: Transport;
};
const defaults: Dependencies = {
  exec: execute,
  cleanupOwned,
  prepare,
  livePorts,
  transport: fetch,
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
    async prepare(owner, signal, pin) {
      const { cache, daemon, confirm } = await binding(owner, signal);
      confirm(pin);
      const install = await deps.prepare(cache, toolchain, {
        owner,
        signal,
        exec: daemon.exec,
      });
      signal.throwIfAborted();
      return async (work, drain) => {
        const active = work.options.signal;
        await daemon.verify(active);
        const provider = createMetaProvider(
          apiKey,
          scopedTransport(deps.transport, active),
        );
        const { timezone } = work.scope;
        const lab = new Lab(install, {
          timezone,
          owner,
          signal: active,
          exec: daemon.exec,
        });
        const ports = deps.livePorts(install, timezone, active, { owner, lab });
        return runScope(work, provider, ports, { drain });
      };
    },
    async save(study) {
      const id = shiftSchema.shape.shiftId.parse(study.shiftId);
      const dir = join(directory("runs"), id);
      ensureDirectory(dir);
      await saveStudy(dir, study);
    },
  };
}
