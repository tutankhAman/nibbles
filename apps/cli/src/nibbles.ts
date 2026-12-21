import { resolve } from "node:path";
import { prepare } from "../../../packages/adapters/src/host";
import { livePorts, replayPorts } from "../../../packages/workflows/src/live";
import { createMetaProvider } from "../../../packages/workflows/src/meta";
import { commands, type Io } from "./commands";
import { remote } from "./remote";
import { reconcile } from "./reconcile";
import { snapshots } from "./snapshots";
import { foreground } from "../../runner/src/service";
const clients = new Set([
  "health",
  "start",
  "status",
  "history",
  "pause",
  "resume",
  "end",
  "checks",
  "events",
  "logs",
  "report",
  "export",
]);

async function main(args: string[]) {
  if (Bun.version !== "1.5.0") {
    const error = "Nibbles requires Bun 1.5.0";
    if (args.includes("--json"))
      console.log(JSON.stringify({ step: "runtime", error }));
    else console.error(error);
    return 1;
  }
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    const command = args.find((a) => a !== "--json") ?? "";
    const io: Io & { signal: AbortSignal } = {
      dataRoot: resolve(Bun.env.NIBBLES_HOME?.trim() || ".nibbles"),
      toolchain: resolve("tools/mutation"),
      apiKey:
        command === "runner" || args.includes("--live")
          ? Bun.env.OMEGA_MODEL_API_KEY
          : undefined,
      signal: controller.signal,
      out: (line) => console.log(line),
      progress: (line) => console.error(line),
      prepare,
      livePorts,
      replayPorts,
      provider: createMetaProvider,
    };
    if (command === "dashboard") {
      const { dashboard } = await import("./dashboard");
      return await dashboard(args, io);
    }
    if (command === "runner") return await foreground(args, io);
    if (command === "reconcile") return await reconcile(args, io);
    if (command === "backup" || command === "restore")
      return await snapshots(args, io);
    if (clients.has(command)) return await remote(args, io);
    return await commands(args, io);
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}

if (import.meta.main) process.exitCode = await main(Bun.argv.slice(2));
