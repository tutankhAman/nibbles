import { resolve } from "node:path";
import { prepare } from "../../../packages/adapters/src/host";
import { livePorts, replayPorts } from "../../../packages/workflows/src/live";
import { createMetaProvider } from "../../../packages/workflows/src/meta";
import { commands } from "./commands";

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
    return await commands(args, {
      dataRoot: resolve(Bun.env.NIBBLES_HOME?.trim() || ".nibbles"),
      toolchain: resolve("tools/mutation"),
      apiKey: args.includes("--live") ? Bun.env.OMEGA_MODEL_API_KEY : undefined,
      signal: controller.signal,
      out: (line) => console.log(line),
      progress: (line) => console.error(line),
      prepare,
      livePorts,
      replayPorts,
      provider: createMetaProvider,
    });
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}

if (import.meta.main) process.exitCode = await main(Bun.argv.slice(2));
