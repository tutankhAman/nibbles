import { join } from "node:path";
import {
  cleanupOwned,
  prepare,
  type Installation,
} from "../../../packages/adapters/src/host";
import { validateOwner } from "../../../packages/adapters/src/host/workers";
import { shiftSchema } from "../../../packages/contracts/src";
import { ensureDirectory, location } from "../../../packages/storage/src/owner";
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
export type Runtime = {
  reap: (owner: string, legacy?: boolean) => Promise<number>;
  prepare: (owner: string, signal: AbortSignal) => Promise<Session>;
  save: (study: Study) => Promise<void>;
};

type Dependencies = {
  cleanupOwned: typeof cleanupOwned;
  prepare: typeof prepare;
  livePorts: (
    install: Installation,
    timezone: string,
    signal: AbortSignal | undefined,
    options: { owner: string },
  ) => Ports;
  transport: Transport;
};
const defaults: Dependencies = {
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
  function directory(name: "cache" | "runs") {
    ensureDirectory(root);
    const path = join(root, name);
    ensureDirectory(path);
    return path;
  }
  return {
    async reap(owner, legacy = false) {
      validateOwner(owner);
      return deps.cleanupOwned(directory("cache"), owner, { legacy });
    },
    async prepare(owner, signal) {
      validateOwner(owner);
      signal.throwIfAborted();
      const install = await deps.prepare(directory("cache"), toolchain, {
        owner,
        signal,
      });
      signal.throwIfAborted();
      return async (work, drain) => {
        const active = work.options.signal;
        active?.throwIfAborted();
        const provider = createMetaProvider(
          apiKey,
          scopedTransport(deps.transport, active),
        );
        const ports = deps.livePorts(install, work.scope.timezone, active, {
          owner,
        });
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
