// Local Playwright fixture. Only reviewed evidence can cross this private RPC.
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { launchFile } from "../apps/cli/src/dashboard-launch";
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
import { configuration, info } from "../packages/config/src";
import { providerReady } from "../packages/setup/src/ready";
import { setupService } from "../apps/web/server/setup";
import type { SetupDraft } from "../apps/web/src/setup/model";

const flow = process.argv[2];
const guided = flow === "save" || flow === "conflict" || flow === "provider";
const { input, study } = recording(guided ? "recovery" : "draft");
const { shiftId } = input.status;
const status = { ...input.status };
const events = [...input.events];
if (flow === "advance" || flow === "control") {
  events.pop();
  if (flow === "control") events.pop();
  const latest = events.at(-1)!;
  const at = Date.parse(latest.at);
  Object.assign(status, {
    latest,
    state: flow === "control" ? "running" : "draining",
    ...(flow === "control" ? { desired: "run", reason: null } : {}),
    updated: at,
    heartbeat: at,
    revision: status.revision - (flow === "control" ? 2 : 1),
    ended: null,
  });
}
let projection = projectReport({ ...input, status, events });

// Reveal the recorded completion, then simulate one later publisher observation.
function advance() {
  if (flow !== "advance") unsupported();
  if (status.ended === null) {
    Object.assign(status, input.status);
  } else {
    const observed = events.find(
      (e) => e.message === "Remote operation confirmed",
    );
    if (!observed || status.latest?.kind !== "state") unsupported();
    status.latest = {
      ...observed,
      kind: "recovery",
      message: "Remote operation confirmed after shift",
      seq: status.latest.seq + 1,
      at: new Date(status.ended + 1000).toISOString(),
    };
  }
  events.push(status.latest!);
  projection = projectReport({ ...input, status, events });
  return projection.report.cursor;
}

function unsupported(): never {
  throw new Error("Unsupported test fixture request");
}

// These synthetic starts only reveal a completed recording. No engine is instantiated.
let revealed = !guided;
let rejectedKey: string | undefined;
const conflictId = crypto.randomUUID();
function simulateStart({ key, plan }: Extract<RequestData, { op: "start" }>) {
  if (
    flow !== "conflict" ||
    revealed ||
    plan.mode !== "trial" ||
    plan.output !== "local" ||
    plan.modules.length !== 1 ||
    plan.modules[0] !== "isWithinInterval"
  )
    unsupported();
  rejectedKey ??= key;
  if (key === rejectedKey)
    return {
      kind: "conflict",
      shiftId: conflictId,
      revision: 1,
      state: "running",
    };
  revealed = true;
  return { kind: "accepted", shiftId, revision: 1, state: "preparing" };
}

function simulatedSetup(home: string) {
  // Keep all provider data in the temporary fixture. The test runs through
  // the real configuration service with an in-memory key store and fake model.
  const keys = new Map<string, string>();
  const { configure } = configuration(
    {
      async set({ name, value }) {
        keys.set(name, value);
      },
      async get({ name }) {
        return keys.get(name) ?? null;
      },
      async delete({ name }) {
        return keys.delete(name);
      },
    },
    async (url, request) => {
      if (
        url !== "https://fixture.invalid/v1/chat/completions" ||
        new Headers(request.headers).get("authorization") !==
          "Bearer fixture-key"
      )
        unsupported();
      return Response.json({
        choices: [
          { finish_reason: "stop", message: { content: '{"ok":true}' } },
        ],
        usage: { prompt_tokens: 5, completion_tokens: 4, total_tokens: 9 },
      });
    },
  );
  let draft: SetupDraft | null = null;
  let run: import("../apps/web/src/setup/project").ProjectRun | undefined;
  let failBaseline = flow === "save";
  return setupService({
    profiles:
      flow === "provider"
        ? {
            read: () => info(home),
            ready: () => providerReady(info(home)),
            execute: async (command, signal, active) => {
              if (
                command.command === "doctor" ||
                command.command === "startRunner"
              )
                return {
                  ...info(home),
                  diagnostics: [
                    {
                      name: "Runner",
                      ok: command.command === "startRunner",
                      detail: "Fixture",
                    },
                  ],
                };
              return configure(home, command, signal, active);
            },
          }
        : undefined,
    project: async (request) => {
      const id = "bb0e5809-ae6c-4016-bf08-3022b7e98935";
      if (
        request.action === "failures" &&
        request.id === id &&
        request.index === 0
      )
        return {
          failures: [{ file: "a.test.ts", name: "accepts the upper bound" }],
          replay: true,
        };
      if (
        request.action === "stop" &&
        request.id === id &&
        run?.preset === "shift"
      ) {
        run = {
          ...run,
          state: "stopped",
          ended: Date.now(),
          activity: "Stopped by operator",
          requests: 3,
          tokens: 60,
          checkpoint: "final",
          log: [
            {
              at: run.started,
              step: "publish",
              message: "Verified test saved for review",
            },
          ],
          calls: [
            {
              role: "planner",
              provider: "meta",
              started: run.started,
              status: "received",
              tokens: 20,
            },
            {
              role: "investigator",
              provider: "meta",
              started: run.started,
              status: "received",
              tokens: 20,
            },
            {
              role: "engineer",
              provider: "tirion",
              started: run.started,
              status: "received",
              tokens: 20,
              inputTokens: 15,
              outputTokens: 5,
            },
          ],
          findings: [
            {
              file: "a.ts",
              line: 7,
              before: "<",
              after: "<=",
              outcome: "Survived",
              failed: 0,
            },
          ],
          verified: [
            {
              index: 0,
              title: "Upper bound",
              file: "a.test.ts",
              block: 'it("Upper bound", () => expect(valid(5)).toBe(false));',
            },
          ],
        };
        return { run };
      }
      if (request.action === "stop" && request.id === id && run) {
        run = {
          ...run,
          state: "partial",
          activity: "Time limit reached",
          ended: run.deadline,
          baseline: {
            file: null,
            clean: true,
            passed: 7,
            failed: 0,
            skipped: 0,
            suites: 2,
            elapsed: 1,
          },
          requests: 3,
          missingReceipt: true,
          findings: [
            {
              file: "a.ts",
              line: 5,
              before: "<",
              after: "<=",
              failed: 1,
              outcome: "Detected",
            },
          ],
        };
        return { run };
      }
      if (request.action === "runs") return { runs: run ? [run] : [] };
      if (request.action === "run" && request.id === id && run) return { run };
      if (
        request.action === "launch" &&
        request.id === id &&
        request.file === null
      ) {
        const started = Date.now();
        run = {
          id,
          name: "demo/tools",
          sha: "a".repeat(40),
          file: null,
          preset: request.preset,
          started,
          tests: 2,
          deadline: started + (request.preset === "trial" ? 300000 : 21600000),
          state: "running",
          ended: null,
          requests: 0,
          tokens: 0,
          notes: [],
          missingReceipt: false,
          findings: [],
          activity: "Preparing isolated checkout",
        };
        return { started: id };
      }
      if (
        request.action === "discover" &&
        request.url === "https://github.com/demo/tools"
      )
        return {
          project: {
            id,
            name: "demo/tools",
            sha: "a".repeat(40),
            language: "TypeScript",
            framework: "Vitest",
            manager: "npm",
            tests: ["a.test.ts", "b.test.ts"],
            sources: 5,
          },
        };
      if (
        (request.action === "analysis" || request.action === "permission") &&
        request.id === id
      )
        return { passed: true };
      if (
        request.action === "baseline" &&
        request.id === id &&
        request.file === null
      )
        return {
          result: {
            file: null,
            clean: true,
            passed: 7,
            failed: 0,
            skipped: 0,
            suites: 2,
            elapsed: 200,
          },
        };
      return { error: "Unexpected project or scope" };
    },
    probes: {
      checkout: () => guided,
      account: async () =>
        guided ? { login: "nibbles-test", canList: true } : null,
      check: async (id) => {
        if (failBaseline && id === "baseline") {
          failBaseline = false;
          return false;
        }
        return guided;
      },
    },
    load: () => draft,
    save: (next) => {
      if (!guided) unsupported();
      draft = next;
      return next;
    },
  });
}

function recorded(request: RequestData) {
  if (
    "shiftId" in request &&
    request.shiftId &&
    (!revealed || request.shiftId !== shiftId)
  )
    unsupported();
  switch (request.op) {
    case "health":
      return { live: true, ready: true, pid: process.pid };
    case "start":
      return simulateStart(request);
    case "pause":
      if (flow !== "control") unsupported();
      return {
        kind: "conflict",
        shiftId,
        revision: status.revision,
        state: status.state,
      };
    case "status":
      return revealed ? status : null;
    case "history": {
      const { latest, checkpoint, totals, activeJob, ...row } = status;
      return !revealed || request.offset ? [] : [row];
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
    const [log, markdown] = guided
      ? ["", ""]
      : await Promise.all([
          cli(home, ["export", shiftId]),
          cli(home, ["report", shiftId, "--markdown"]),
        ]);
    const patch = study.finding?.patch.diff;
    if (!patch || study.finding?.proof.verdict !== "verified") unsupported();
    const bridge = dashboardBridge({
      send: (request, signal) => sendRunner(home, request, signal),
      setup: simulatedSetup(home),
    });
    const server = startDashboard({
      root: resolve("dist/web"),
      port: 0,
      ...bridge,
    });
    let launch: ReturnType<typeof launchFile> | undefined;
    try {
      // Exercise the actual CLI handoff. Send only its file URL over IPC.
      process.on("message", (message) => {
        if (message === "launch") {
          launch?.close();
          launch = launchFile(server.port, server.issueLaunch());
          process.send?.({ file: pathToFileURL(launch.path).href });
        }
        if (message === "issue") process.send?.({ code: server.issue() });
        if (message === "advance") process.send?.({ cursor: advance() });
      });
      process.send({ port: server.port, shiftId, log, markdown, patch });
      await done.promise;
    } finally {
      launch?.close();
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
