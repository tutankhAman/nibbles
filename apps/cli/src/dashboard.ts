import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface, type Interface } from "node:readline";
import { startDashboard } from "../../web/server/server";
import type { Io } from "./commands";
import { launchFile } from "./dashboard-launch";
import { dashboardService } from "./dashboard-service";

type DashboardIo = Pick<Io, "dataRoot" | "toolchain" | "out" | "progress"> & {
  signal: AbortSignal;
};
const usage = "Expected dashboard [--port n] in a terminal";

export function dashboardPort(args: readonly string[]) {
  if (args[0] !== "dashboard") return;
  if (args.length === 1) return 4318;
  if (args.length !== 3 || args[1] !== "--port") return;
  if (!/^(?:0|[1-9][0-9]{0,4})$/.test(args[2])) return;
  const port = Number(args[2]);
  return port <= 65535 ? port : undefined;
}

type Terminal = {
  stdin: NodeJS.ReadableStream & { isTTY?: boolean };
  stderr: NodeJS.WritableStream & { isTTY?: boolean };
};

export async function operatorSession(
  { stdin, stderr }: Terminal,
  server: Pick<ReturnType<typeof startDashboard>, "port" | "issue">,
  signal: AbortSignal,
) {
  const done = Promise.withResolvers<void>();
  const stop = () => done.resolve();
  let input: Interface | undefined;

  function fail() {
    input?.off("line", issue);
    done.reject(new Error("Terminal unavailable"));
  }

  function issue(line: string) {
    if (line !== "" || signal.aborted) return;
    if (!stderr.isTTY) return fail();
    try {
      stderr.write("Pairing code · " + server.issue() + "\n");
    } catch {
      fail();
    }
  }

  signal.addEventListener("abort", stop, { once: true });
  stderr.on("error", fail);
  try {
    if (signal.aborted) return;
    if (stdin.isTTY) {
      input = createInterface({
        input: stdin,
        terminal: false,
        historySize: 0,
      });
      input.on("line", issue);
      input.once("error", fail);
      input.once("close", stop);
    }
    stderr.write("Dashboard · http://127.0.0.1:" + server.port + "/\n");
    stderr.write("Live controls · http://127.0.0.1:" + server.port + "/pair\n");
    stderr.write(
      "Use the code only if prompted. It expires after two minutes or when connected." +
        (input ? " Press Enter for a new code." : "") +
        " Ctrl+C stops the dashboard.\n",
    );
    issue("");
    await done.promise;
  } finally {
    signal.removeEventListener("abort", stop);
    stderr.off("error", fail);
    input?.off("line", issue);
    input?.close();
  }
}

function openDashboard(server: ReturnType<typeof startDashboard>) {
  if (
    !process.stdin.isTTY ||
    process.env.CI ||
    process.env.NIBBLES_NO_OPEN === "1"
  )
    return;
  let file: ReturnType<typeof launchFile> | undefined;
  try {
    file = launchFile(server.port, server.issueLaunch());
    const browser = spawn(
      process.platform === "darwin" ? "open" : "xdg-open",
      process.platform === "darwin" && process.env.NIBBLES_BROWSER
        ? ["-a", process.env.NIBBLES_BROWSER, file.path]
        : [file.path],
      { stdio: "ignore", detached: true },
    );
    browser.once("error", file.close);
    browser.once("exit", (code) => {
      if (code !== 0) file?.close();
    });
    browser.unref();
    return file.close;
  } catch {
    // The terminal always includes a manual fallback, even without an opener.
    file?.close();
  }
}

export async function dashboard(args: string[], io: DashboardIo) {
  const port = dashboardPort(args);
  if (port === undefined || !process.stderr.isTTY) {
    if (args.includes("--json"))
      io.out(JSON.stringify({ step: "arguments", error: usage }));
    else io.progress("Nibbles · " + usage);
    return 1;
  }
  if (io.signal.aborted) return 0;
  try {
    if (
      (Bun.main.endsWith("/nibbles.ts") ||
        !existsSync(resolve("dist/web/.vite/manifest.json"))) &&
      existsSync(resolve("apps/web/client/build.ts"))
    ) {
      io.progress("Building the dashboard…");
      const build = Bun.spawn(
        [process.execPath, "--no-env-file", "apps/web/client/build.ts"],
        { signal: io.signal, stdout: "ignore", stderr: "ignore" },
      );
      if ((await build.exited) !== 0)
        throw Error("Dashboard assets unavailable");
    }
    const service = dashboardService(io);
    const server = startDashboard({
      port,
      root: resolve("dist/web"),
      ...service,
    });
    let cleanup: (() => void) | undefined;
    try {
      const terminal = operatorSession(process, server, io.signal);
      if (!io.signal.aborted) cleanup = openDashboard(server);
      await terminal;
      return 0;
    } finally {
      cleanup?.();
      try {
        await server.close();
      } finally {
        await service.dispose();
      }
    }
  } catch (error) {
    let message = "Dashboard unavailable. Check the port and terminal.";
    if (
      error instanceof Error &&
      error.message === "Dashboard assets unavailable"
    )
      message = "Dashboard assets unavailable. Run bun run build first.";
    if (error instanceof Error && error.message === "Invalid dashboard home")
      message = "Dashboard requires a private NIBBLES_HOME directory.";
    io.progress("Nibbles · " + message);
    return 1;
  }
}
