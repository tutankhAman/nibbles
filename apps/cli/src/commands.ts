import type { ModelProvider } from "@future-agi/omega-core";
import { mkdir, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import type {
  Installation,
  prepare,
} from "../../../packages/adapters/src/host";
import { moduleName } from "../../../packages/contracts/src";
import {
  type Study,
  readStudy,
  replayStudy,
  saveStudy,
} from "../../../packages/workflows/src/bundle";
import {
  investigate,
  type Ports,
} from "../../../packages/workflows/src/investigate";
import { summarize } from "../../../packages/workflows/src/proof";
import { TrialLog } from "./trial-log";
import { withReplayProgress } from "./trial-report";

export type Io = {
  dataRoot: string;
  toolchain: string;
  apiKey?: string;
  signal?: AbortSignal;
  out: (line: string) => void;
  progress: (line: string) => void;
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

const help = [
  "Nibbles · local mutation trials",
  "  prepare [--json]",
  "  trial --live [--module name] [--json]   (default: isWithinInterval, UTC)",
  "  replay <study.json> [--json]             (offline)",
];
const known = new Set([
  "Invalid cache",
  "Offline cache unavailable",
  "Cache preparation already running",
  "Docker image pull failed",
  "Docker cleanup failed",
  "Target dependency installation failed",
  "Mutation tool installation failed",
  "Git verification failed",
  "Source verification failed",
  "Git checkout failed",
  "Non-root Linux user required",
  "Baseline failed",
  "Invalid study bundle",
  "Replay failed",
  "Trial operation failed",
  "Invalid investigation evidence",
  "Trial request limit reached",
]);

const checks = {
  baseline: "Original tests",
  survivor: "Original tests on mutation",
  clean: "New test on original",
  repeat: "Repeat on original",
  changed: "New test on mutation",
  regression: "Regression and quality",
};

function report(io: Io, json: boolean, study: Study, studyPath: string) {
  const { finding, shiftId: runId, holdout, property } = study;
  const summary = summarize(study.mutations, finding ? [finding] : []);
  const verdict = finding?.proof.verdict ?? "no-survivors";
  const ok = verdict === "verified" || !finding;
  if (json) {
    io.out(
      JSON.stringify({
        runId,
        studyPath,
        verdict,
        summary,
        module: study.module,
        timezone: study.timezone,
        ...(!ok && { step: "proof", error: finding?.proof.reason }),
      }),
    );
    return ok ? 0 : 1;
  }
  const { killed, survived, uncovered, detected, timeout, ignored, invalid } =
    summary;
  const total = killed + survived + uncovered;
  const label =
    verdict === "verified"
      ? "Verified locally"
      : finding
        ? `${verdict}: ${finding.proof.reason}`
        : "No surviving mutations";
  io.out(`Nibbles · ${label}`);
  io.out(`${study.module} · ${study.timezone} · ${runId.slice(0, 8)}`);
  io.out(
    `Caught before ${killed}/${total} → after ${killed + detected}/${total}`,
  );
  io.out(
    `Excluded: ${timeout} timeouts · ${invalid} invalid · ${ignored} ignored`,
  );
  if (finding) {
    const { mutation, patch, proof } = finding;
    io.out(
      `Mutation ${mutation.id.slice(0, 12)} · index.ts line ${mutation.start.line}`,
    );
    io.out(`Test: ${patch.title}`);
    for (const run of proof.runs) {
      const status =
        run.stage === "changed" &&
        run.outcome === "assertion" &&
        (verdict === "verified" || proof.runs.length === 6)
          ? "intended failure"
          : run.outcome;
      io.out(
        `${run.stage.padEnd(11)} ${checks[run.stage].padEnd(27)} ${status.padEnd(16)} ${run.passed} passed, ${run.failed} failed, ${run.skipped} skipped`,
      );
    }
  }
  if (holdout)
    io.out(`Holdout ${holdout.mutationId.slice(0, 12)}: ${holdout.outcome}`);
  if (property) {
    const sample = (s: typeof property.original) =>
      `${s.failed ? "failed" : "passed"} (${s.numRuns} runs)`;
    io.out(
      `Property: original ${sample(property.original)} · mutation ${sample(property.mutant)}`,
    );
  }
  const path = relative(io.dataRoot, studyPath);
  if (path.startsWith("../")) io.out("Proof: supplied study.json");
  else if (path.length <= 84) io.out(`Proof (data): ${path}`);
  else {
    const split = path.lastIndexOf("/", 80) + 1;
    io.out(`Proof (data): ${path.slice(0, split)}`);
    io.out(`              ${path.slice(split)}`);
  }
  return ok ? 0 : 1;
}

function trialSignal(parent?: AbortSignal) {
  const deadline = AbortSignal.timeout(300_000);
  return AbortSignal.any(parent ? [parent, deadline] : [deadline]);
}

export async function commands(args: string[], io: Io): Promise<number> {
  const json = args.includes("--json");
  const argv = args.filter((arg) => arg !== "--json");
  const [command, arg, flag, name] = argv;
  let step = "arguments";
  let runId: string | undefined;
  let signal = io.signal;
  function fail(error: string) {
    if (json) io.out(JSON.stringify({ error, step, runId }));
    else io.progress(`Nibbles · ${step}: ${error}`);
    return 1;
  }
  if (args.length - argv.length > 1) return fail("Use --json only once");
  if (!argv.length || (command === "--help" && argv.length === 1)) {
    if (json) io.out(JSON.stringify({ help }));
    else help.forEach((line) => io.out(line));
    return 0;
  }
  const cache = join(io.dataRoot, "cache");
  try {
    if (command === "prepare" && argv.length === 1) {
      step = "prepare";
      await io.prepare(cache, io.toolchain, { signal });
      io.out(
        json ? JSON.stringify({ prepared: true }) : "Nibbles · Cache ready",
      );
      return 0;
    }
    if (
      command === "replay" &&
      argv.length === 2 &&
      arg &&
      !arg.startsWith("-")
    ) {
      step = "read study";
      const study = await readStudy(arg);
      runId = study.shiftId;
      io.progress(`Replay · ${runId.slice(0, 8)} · ${study.module}`);
      step = "prepare";
      const install = await io.prepare(cache, io.toolchain, {
        signal,
        offline: true,
      });
      step = "replay";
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
        resolve(arg),
      );
    }
    if (command !== "trial")
      return fail("Invalid command or arguments; see --help");
    if (arg !== "--live") return fail("Trial requires --live");
    if (
      argv.length !== 2 &&
      !(
        argv.length === 4 &&
        flag === "--module" &&
        moduleName.safeParse(name).success
      )
    )
      return fail("Expected trial --live [--module name]");
    if (!io.apiKey?.trim()) return fail("Missing model credential");
    signal = trialSignal(io.signal);
    runId = crypto.randomUUID();
    step = "create run";
    const runs = join(io.dataRoot, "runs");
    const dir = join(runs, runId);
    await mkdir(runs, { recursive: true, mode: 0o700 });
    await mkdir(dir, { mode: 0o700 });
    const log = new TrialLog(runId, (event) => {
      if (event.outcome !== "started") return;
      step = event.jobId;
      const source =
        event.message === "Propose regression test" ? " · Tirion" : "";
      io.progress(`${event.at} ${event.role} · ${event.message}${source}`);
    });
    let study: Study | null;
    try {
      step = "prepare";
      signal.throwIfAborted();
      const install = await io.prepare(cache, io.toolchain, { signal });
      signal.throwIfAborted();
      step = "trial";
      const scope = {
        shiftId: runId,
        module: name ?? "isWithinInterval",
        timezone: "UTC",
      };
      study = await investigate(
        scope,
        io.provider(io.apiKey),
        io.livePorts(install, scope.timezone, signal),
        log,
        { signal },
      );
      signal.throwIfAborted();
    } finally {
      const previous = step;
      step = "write trace";
      await writeFile(
        join(dir, "events.jsonl"),
        log.events.map((event) => JSON.stringify(event) + "\n").join(""),
        { flag: "wx", mode: 0o600 },
      );
      step = previous;
    }
    if (!study) return fail("Trial paused before completion");
    step = "save study";
    return report(io, json, study, await saveStudy(dir, study));
  } catch (error) {
    if (signal?.aborted)
      return fail(io.signal?.aborted ? "Operation aborted" : "Trial timed out");
    return fail(
      error instanceof Error && known.has(error.message)
        ? error.message
        : "Operation failed",
    );
  }
}
