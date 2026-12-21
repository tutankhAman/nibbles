// Local Playwright fixture. Only reviewed evidence can cross this private RPC.
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { recording } from "../apps/runner/src/report/recordings";
import { projectReport } from "../apps/runner/src/report";
import {
  serveRunner,
  sendRunner,
  type RequestData,
} from "../apps/runner/src/rpc";
import { dashboardBridge } from "../apps/web/server/bridge";
import { startDashboard } from "../apps/web/server/server";

const { input, status, events, study } = recording("draft");
const { shiftId } = status;
const projection = projectReport(input);

function unsupported(): never {
  throw new Error("Unsupported test fixture request");
}

function recorded(request: RequestData) {
  if ("shiftId" in request && request.shiftId && request.shiftId !== shiftId)
    unsupported();
  switch (request.op) {
    case "health":
      return { live: true, ready: true, pid: process.pid };
    case "status":
      return status;
    case "history": {
      const { latest, checkpoint, totals, activeJob, ...row } = status;
      return request.offset ? [] : [row];
    }
    case "events":
      return events.slice(request.after, request.after + request.limit);
    case "report":
      return projection.report;
    case "findings":
      return projection.findings(request.query);
    case "proof":
      return projection.proof(request.slot, request.mutationId);
    default:
      unsupported();
  }
}

async function cli(home: string, args: string[]) {
  const child = Bun.spawn(
    [process.execPath, "--no-env-file", resolve("dist/nibbles.js"), ...args],
    {
      env: { NIBBLES_HOME: home },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      timeout: 8000,
    },
  );
  const [exit, text] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
  ]);
  if (exit !== 0 || !text) throw new Error("Recorded CLI read failed");
  return text;
}

async function run(home: string) {
  if (!process.send) throw new Error("Run through Playwright");
  const done = Promise.withResolvers<void>();
  const stop = () => done.resolve();
  process.once("disconnect", stop);
  process.once("SIGTERM", stop);
  const runner = serveRunner(home, recorded);
  try {
    const [log, markdown] = await Promise.all([
      cli(home, ["export", shiftId]),
      cli(home, ["report", shiftId, "--markdown"]),
    ]);
    const patch = study.finding?.patch.diff;
    if (!patch || study.finding?.proof.verdict !== "verified") unsupported();
    const bridge = dashboardBridge({
      send: (request, signal) => sendRunner(home, request, signal),
      setup: {
        plan: unsupported,
        async request(body) {
          if (
            typeof body !== "object" ||
            body === null ||
            !("action" in body) ||
            body.action !== "load"
          )
            unsupported();
          return { account: null, draft: null, checkout: false };
        },
      },
    });
    const server = startDashboard({
      root: resolve("dist/web"),
      port: 0,
      ...bridge,
    });
    try {
      // A dedicated memory channel keeps pairing values out of stdout, files and URLs.
      process.on("message", (message) => {
        if (message === "issue") process.send?.({ code: server.issue() });
      });
      process.send({ port: server.port, shiftId, log, markdown, patch });
      await done.promise;
    } finally {
      await server.close();
    }
  } finally {
    await runner.close();
  }
}

const home = mkdtempSync(join(realpathSync(tmpdir()), "nibbles-recorded-"));
try {
  await run(home);
} finally {
  rmSync(home, { recursive: true, force: true });
  if (process.connected) process.disconnect?.();
}
