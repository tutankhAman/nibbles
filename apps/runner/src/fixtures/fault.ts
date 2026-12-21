import type { ModelProvider } from "@future-agi/omega-core";
import { Queue } from "../../../../packages/storage/src/shifts/queue";
import { openVault } from "../../../../packages/storage/src/vault";
import { example } from "../../../../packages/workflows/src/bundle/example";
import type { Ports } from "../../../../packages/workflows/src/investigate";
import { migrations, runScope } from "../scope";
import { Work } from "../work";

export function fixture(
  root: string,
  interrupt?: (point: string, calls: string[]) => void,
) {
  const calls: string[] = [];
  const boundary = (point: string) => interrupt?.(point, calls);
  const vault = openVault(root, migrations, { boundary });
  const queue = new Queue(vault.db);
  function prepare() {
    const id = queue.active()!.shiftId;
    const lease = queue.move(id, "prepared", Date.now());
    return new Work(queue, vault, lease, { now: Date.now, boundary });
  }
  async function run(
    work: Work,
    drain?: AbortSignal,
    verifyBase?: Ports["verifyBase"],
  ) {
    const { study, test, patch, originalTest, testSource } = await example();
    const { reportDigest, mutations, signals, proposal } = study;
    const provider: ModelProvider = {
      id: "offline",
      supports: ["text"],
      async generate({ agent }) {
        calls.push(agent.id);
        return {
          content: agent.id === "planner" ? "boundary" : "1",
          usage: { totalTokens: 7 },
        };
      },
    };
    const sample = {
      failed: false,
      numRuns: 100,
      counterexample: null,
      reportDigest,
    };
    const ports: Ports = {
      verifyBase,
      test,
      signals: async () => signals,
      scan: async () => {
        calls.push("scan");
        return { mutations, reportDigest };
      },
      generate: async () => {
        calls.push("engineer");
        return proposal!;
      },
      patch: async () => ({ patch, originalTest, testSource }),
      property: async () => ({ seed: 1729, original: sample, mutant: sample }),
    };
    return runScope(work, provider, ports, { boundary, drain });
  }
  return { queue, vault, prepare, run, calls };
}
