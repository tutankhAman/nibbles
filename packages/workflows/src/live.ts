import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readSync,
  realpathSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  createPatch,
  proposalSchema,
  prepareProposal,
  renderTest,
  type Proposal,
} from "../../adapters/src/engineer";
import {
  execute,
  withWorktree,
  type Execute,
  type Installation,
} from "../../adapters/src/host";
import { verifyForkTip } from "../../adapters/src/host/git";
import { Lab } from "../../adapters/src/lab";
import { readSignals } from "../../adapters/src/signals";
import {
  digest,
  moduleName,
  mutationSchema,
  patchSchema,
  type Mutation,
} from "../../contracts/src";
import { AccountedRejection } from "../../contracts/src/rejection";
import type { TrialTest } from "./proof";
import type { ForkReadRetry } from "./investigate";

type LocalAdapters = {
  owner?: string;
  lab?: Pick<Lab, "test" | "scan" | "property">;
  checkout?: typeof withWorktree;
  createPatch?: typeof createPatch;
};
type LiveAdapters = LocalAdapters & {
  signals?: typeof readSignals;
  exec?: Execute;
};

const offlineGit: Execute = (command) =>
  execute({ ...command, env: { ...command.env, GIT_ALLOW_PROTOCOL: "" } });

function readSource(
  dir: string,
  module: string,
  file: "index.ts" | "test.ts",
  limit: number,
) {
  const path = join(dir, "pkgs/core/src", module, file);
  if (realpathSync(path) !== path) throw Error();
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit) throw Error();
    const bytes = Buffer.alloc(stat.size + 1);
    if (readSync(fd, bytes, 0, bytes.length, 0) !== stat.size) throw Error();
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      bytes.subarray(0, stat.size),
    );
  } finally {
    closeSync(fd);
  }
}

function active(signal?: AbortSignal) {
  if (signal?.aborted) throw Error("Command cancelled");
}

function proposalError(error: unknown) {
  return error instanceof AccountedRejection && error.provider === "tirion"
    ? error
    : Error("Invalid proposal");
}

function local(
  install: Installation,
  timezone: string,
  signal: AbortSignal | undefined,
  adapters: LocalAdapters,
) {
  const { owner } = adapters;
  const lab = adapters.lab ?? new Lab(install, { timezone, signal, owner });
  async function run<T>(
    module: string,
    message: string,
    operation: () => Promise<T>,
  ) {
    active(signal);
    if (!moduleName.safeParse(module).success) throw Error("Invalid module");
    try {
      const result = await operation();
      active(signal);
      return result;
    } catch {
      active(signal);
      throw Error(message);
    }
  }
  function checkout<T>(operation: (dir: string) => Promise<T>) {
    return (adapters.checkout ?? withWorktree)(
      install,
      async (dir) => {
        active(signal);
        if (dirname(dir) !== install.root) throw Error();
        return operation(dir);
      },
      { offline: true, signal, exec: offlineGit, owner },
    );
  }
  const test: TrialTest = (module, options) =>
    run(module, "Test failed", () => lab.test(module, options));
  const scan = (module: string) =>
    run(module, "Scan failed", () => lab.scan(module));
  function patch(module: string, input: Proposal) {
    return run(module, "Patch rejected", async () => {
      const proposal = proposalSchema.parse(input);
      return checkout(async (dir) => {
        const originalTest = readSource(dir, module, "test.ts", 131072);
        const { testSource, title } = renderTest(
          module,
          originalTest,
          proposal,
        );
        active(signal);
        const result = await (adapters.createPatch ?? createPatch)(
          dir,
          module,
          proposal,
        );
        active(signal);
        const patch = patchSchema.parse(result);
        if (
          patch.module !== module ||
          patch.title !== title ||
          patch.beforeDigest !== digest(originalTest) ||
          patch.afterDigest !== digest(testSource) ||
          patch.testId !== digest(testSource.slice(originalTest.length)) ||
          readSource(dir, module, "test.ts", Buffer.byteLength(testSource)) !==
            testSource
        )
          throw Error();
        return { patch, originalTest, testSource };
      });
    });
  }
  return { ports: { test, scan, patch }, lab, run, checkout };
}

export function replayPorts(
  install: Installation,
  timezone: string,
  signal?: AbortSignal,
  adapters: LocalAdapters = {},
) {
  return local(install, timezone, signal, adapters).ports;
}

export function livePorts(
  install: Installation,
  timezone: string,
  signal?: AbortSignal,
  adapters: LiveAdapters = {},
) {
  const { ports, lab, run, checkout } = local(
    install,
    timezone,
    signal,
    adapters,
  );
  function prepareGeneration(input: Mutation, feedback?: string) {
    return run(input?.module, "Invalid proposal", async () => {
      const mutation = mutationSchema.parse(input);
      const { module } = mutation;
      const files = await checkout(async (dir) => ({
        source: readSource(dir, module, "index.ts", 65536),
        tests: readSource(dir, module, "test.ts", 131072),
      }));
      const send = prepareProposal(
        { ...files, module, mutation, timezone, feedback },
        { signal, exec: adapters.exec },
      );
      return async () => {
        active(signal);
        try {
          const result = await send();
          active(signal);
          return result;
        } catch (error) {
          active(signal);
          throw proposalError(error);
        }
      };
    });
  }
  return {
    ...ports,
    verifyBase: (onRetry?: ForkReadRetry) =>
      verifyForkTip(install, { signal, exec: adapters.exec, onRetry }),
    signals: (module: string) =>
      run(module, "Signals unavailable", () =>
        (adapters.signals ?? readSignals)(module, signal),
      ),
    property: (mutation: Mutation) =>
      run(mutation?.module, "Property failed", () =>
        lab.property(mutationSchema.parse(mutation)),
      ),
    prepareGeneration,
    async generate(input: Mutation, feedback?: string) {
      const send = await prepareGeneration(input, feedback);
      return send();
    },
  };
}
