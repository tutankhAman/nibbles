import { resolve } from "node:path";
import { prepare } from "../../../packages/adapters/src/host";
import { livePorts, replayPorts } from "../../../packages/workflows/src/live";
import { createMetaProvider } from "../../../packages/workflows/src/meta";
import { commands, type Io } from "./commands";
import { reconcile } from "./reconcile";
import { snapshots } from "./snapshots";
import { foreground } from "../../runner/src/service";

export async function local(
  command: string,
  args: string[],
  client: Pick<Io, "dataRoot" | "out" | "progress"> & { signal: AbortSignal },
): Promise<number> {
  const io: Io & { signal: AbortSignal } = {
    ...client,
    toolchain: resolve("tools/mutation"),
    apiKey:
      command === "runner" || args.includes("--live")
        ? Bun.env.OMEGA_MODEL_API_KEY
        : undefined,
    prepare,
    livePorts,
    replayPorts,
    provider: createMetaProvider,
  };

  if (command === "runner") return foreground(args, io);
  if (command === "reconcile") return reconcile(args, io);
  if (command === "backup" || command === "restore") return snapshots(args, io);
  return commands(args, io);
}
