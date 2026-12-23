import { existsSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import type { Io } from "./commands";
import { remote } from "./remote";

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
  const command = args.find((a) => a !== "--json") ?? "";
  // Switch only to the platform package installed alongside this CLI by the
  // workspace lockfile. Avoid loading a second environment or wrapping the TTY.
  if (Bun.version !== "1.5.0") {
    const arch = process.arch === "arm64" ? "aarch64" : process.arch;
    const runtime = resolve(
      import.meta.dir,
      "../node_modules/@oven/bun-" + process.platform + "-" + arch + "/bin/bun",
    );
    if (
      existsSync(runtime) &&
      realpathSync(runtime) !== realpathSync(process.execPath)
    ) {
      process.execve?.(
        runtime,
        [runtime, "--no-env-file", Bun.main, ...args],
        process.env,
      );
    }
  }
  if (Bun.version !== "1.5.0" && command !== "doctor") {
    const error =
      "Nibbles requires Bun 1.5.0. Run bun install to get the workspace runtime.";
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
    const io: Pick<Io, "dataRoot" | "out" | "progress"> & {
      signal: AbortSignal;
    } = {
      dataRoot: resolve(Bun.env.NIBBLES_HOME?.trim() || ".nibbles"),
      signal: controller.signal,
      out: (line) => console.log(line),
      progress: (line) => console.error(line),
    };
    if (["setup", "run", "doctor", "providers", "config"].includes(command)) {
      const { setupCLI } = await import("./setup");
      return await setupCLI(args, io);
    }
    if (command === "project-report") {
      const { readRun } = await import("../../web/server/run-store");
      const run = args.length === 2 ? readRun(io.dataRoot, args[1]) : undefined;
      if (!run) {
        io.progress("Expected project-report <repository run ID>");
        return 1;
      }
      io.out(JSON.stringify(run));
      return 0;
    }
    if (clients.has(command)) return await remote(args, io);
    if (command === "dashboard") {
      const { dashboard } = await import("./dashboard");
      return await dashboard(args, {
        ...io,
        toolchain: resolve("tools/mutation"),
      });
    }
    const { local } = await import("./local");
    return await local(command, args, io);
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}

if (import.meta.main) process.exitCode = await main(Bun.argv.slice(2));
