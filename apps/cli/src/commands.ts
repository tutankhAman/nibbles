import type { ModelProvider } from "@future-agi/omega-core";
import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type {
  Installation,
  prepare,
} from "../../../packages/adapters/src/host";
import { moduleName } from "../../../packages/contracts/src";
import {
  type Study,
  createRunDirectory,
  readStudy,
  replayStudy,
  saveStudy,
} from "../../../packages/workflows/src/bundle";
import {
  investigate,
  type Ports,
} from "../../../packages/workflows/src/investigate";
import { TrialLog } from "./trial-log";
import { report, withReplayProgress, type TrialOutput } from "./trial-report";

export type Io = TrialOutput & {
  toolchain: string;
  apiKey?: string;
  signal?: AbortSignal;
  prepare: typeof prepare;
  livePorts: (
    install: Installation,
    timezone: string,
    signal?: AbortSignal,
  ) => Ports;
  replayPorts: (
    install: Installation,
    timezone: string,
    signal?: AbortSignal,
  ) => Pick<Ports, "test" | "scan" | "patch">;
  provider: (key: string) => ModelProvider;
};

import { remoteHelp } from "./remote";
import { snapshotHelp } from "./snapshots";
const help = [
  "Nibbles · guided setup",
  "  setup | run   (interactive, whole repository by default)",
  "  doctor | config | providers   [--json]",
  "  providers add | assign",
  "  providers edit | test | use | remove   [provider-id]",
  "  project-report <repository run ID>",
  "Local mutation trials",
  "  prepare [--json]",
  "  trial --live [--module name] [--json]   (default: isWithinInterval, UTC)",
  "  replay <study.json> [--json]             (offline)",
  "Independent runner",
  "  runner   (foreground, resumes unfinished shifts)",
  "  dashboard [--port n]   (terminal only, default 4318, 0 picks a free port)",
  ...remoteHelp,
  ...snapshotHelp,
];
const known = new Set([
  "Invalid cache",
  "Offline cache unavailable",
  "Offline image unavailable",
  "Installed dependencies failed verification",
  "Invalid sandbox mount",
  "Cache preparation already running",
  "Docker image pull failed",
  "Docker cleanup failed",
  "Target dependency installation failed",
  "Mutation tool installation failed",
  "Git verification failed",
  "Fork base verification failed",
  "Source verification failed",
  "Git checkout failed",
  "Non-root Linux user required",
  "Baseline failed",
  "Invalid study bundle",
  "Invalid study destination",
  "Replay failed",
  "Trial operation failed",
  "Invalid investigation evidence",
  "Trial request limit reached",
]);

function trialSignal(parent?: AbortSignal) {
  const deadline = AbortSignal.timeout(300_000);
  return AbortSignal.any(parent ? [parent, deadline] : [deadline]);
}

type Invocation = {
  io: Io;
  json: boolean;
  step: string;
  runId?: string;
  signal?: AbortSignal;
};

function fail({ io, json, step, runId }: Invocation, error: string) {
  if (json) io.out(JSON.stringify({ error, step, runId }));
  else io.progress(`Nibbles · ${step}: ${error}`);
  return 1;
}

async function prepareCache(call: Invocation, offline = false) {
  call.step = "prepare";
  const { io, signal } = call;
  signal?.throwIfAborted();
  const install = await io.prepare(join(io.dataRoot, "cache"), io.toolchain, {
    signal,
    ...(offline && { offline }),
  });
  signal?.throwIfAborted();
  return install;
}

async function replay(call: Invocation, path: string) {
  const { io, json, signal } = call;
  call.step = "read study";
  const study = await readStudy(path);
  call.runId = study.shiftId;
  io.progress(`Replay · ${study.shiftId.slice(0, 8)} · ${study.module}`);
  const install = await prepareCache(call, true);
  call.step = "replay";
  const ports = io.replayPorts(install, study.timezone, signal);
  const finding = await replayStudy(study, {
    ...ports,
    test: withReplayProgress(ports.test, io.progress),
  });
  signal?.throwIfAborted();
  return report(
    io,
    json,
    { ...study, finding, property: null, holdout: null },
    resolve(path),
  );
}

async function writeTrace(call: Invocation, dir: string, log: TrialLog) {
  const previous = call.step;
  call.step = "write trace";
  await writeFile(
    join(dir, "events.jsonl"),
    log.events.map((event) => JSON.stringify(event) + "\n").join(""),
    { flag: "wx", mode: 0o600 },
  );
  call.step = previous;
}

async function trial(call: Invocation, module: string) {
  const { io } = call;
  if (!io.apiKey?.trim()) return fail(call, "Missing model credential");
  const signal = trialSignal(io.signal);
  const runId = crypto.randomUUID();
  call.signal = signal;
  call.runId = runId;
  call.step = "create run";
  const dir = await createRunDirectory(io.dataRoot, runId);
  const log = new TrialLog(runId, (event) => {
    call.step = event.jobId;
    if (event.outcome !== "started") return;
    const source =
      event.message === "Propose regression test" ? " · Tirion" : "";
    io.progress(`${event.at} ${event.role} · ${event.message}${source}`);
  });
  let study: Study | null;
  try {
    const install = await prepareCache(call);
    call.step = "trial";
    const scope = { shiftId: runId, module, timezone: "UTC" };
    study = await investigate(
      scope,
      io.provider(io.apiKey),
      io.livePorts(install, scope.timezone, signal),
      log,
      { signal },
    );
    signal.throwIfAborted();
  } finally {
    await writeTrace(call, dir, log);
  }
  if (!study) return fail(call, "Trial paused before completion");
  call.step = "save study";
  return report(io, call.json, study, await saveStudy(dir, study));
}

function dispatchTrial(call: Invocation, argv: string[]) {
  const [, arg, flag, name] = argv;
  if (arg !== "--live") return fail(call, "Trial requires --live");
  if (argv.length === 2) return trial(call, "isWithinInterval");
  if (
    argv.length === 4 &&
    flag === "--module" &&
    moduleName.safeParse(name).success
  )
    return trial(call, name);
  return fail(call, "Expected trial --live [--module name]");
}

async function dispatch(call: Invocation, argv: string[]) {
  const { io, json } = call;
  const [command, arg] = argv;
  if (!argv.length || (command === "--help" && argv.length === 1)) {
    if (json) io.out(JSON.stringify({ help }));
    else help.forEach((line) => io.out(line));
    return 0;
  }
  if (command === "prepare" && argv.length === 1) {
    await prepareCache(call);
    io.out(json ? JSON.stringify({ prepared: true }) : "Nibbles · Cache ready");
    return 0;
  }
  if (command === "replay" && argv.length === 2 && arg && !arg.startsWith("-"))
    return replay(call, arg);
  if (command === "trial") return dispatchTrial(call, argv);
  return fail(call, "Invalid command or arguments; see --help");
}

export async function commands(args: string[], io: Io): Promise<number> {
  const argv = args.filter((arg) => arg !== "--json");
  const call: Invocation = {
    io,
    json: argv.length !== args.length,
    step: "arguments",
    signal: io.signal,
  };
  if (args.length - argv.length > 1) return fail(call, "Use --json only once");
  try {
    return await dispatch(call, argv);
  } catch (error) {
    if (call.signal?.aborted)
      return fail(
        call,
        io.signal?.aborted ? "Operation aborted" : "Trial timed out",
      );
    if (call.step.startsWith("preflight."))
      return fail(call, "Fork base verification failed");
    return fail(
      call,
      error instanceof Error && known.has(error.message)
        ? error.message
        : "Operation failed",
    );
  }
}
