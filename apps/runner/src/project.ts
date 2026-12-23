import { credentials } from "../../../packages/credentials/src";
import {
  bindings,
  withLaunchBindings,
  type Bindings,
} from "../../../packages/config/src";
import {
  projectGraph,
  loadWorkflow,
  interruptPending,
  type AgentDependencies,
} from "./project-graph";
import { readFileSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createMetaProvider } from "../../../packages/workflows/src/meta";
import { trial, type Snapshot } from "../../web/server/quick";
import {
  saveRun,
  runDirectory,
  readRun,
  listRuns,
} from "../../web/server/run-store";
import {
  projectLimits,
  type ProjectPreset,
  type ProjectRun,
} from "../../web/src/setup/project";

type ProjectDependencies = AgentDependencies & { execute: typeof trial };
const defaultDependencies: ProjectDependencies = {
  execute: trial,
  provider: createMetaProvider,
};
export function pendingProject(home: string) {
  if (!existsSync(home)) return;
  const run = listRuns(home).find((r) => !r.ended);
  if (!run) return;
  try {
    return loadWorkflow(home, run.id)?.bindings ? "configured" : "legacy";
  } catch {
    // A terminal checkpoint can precede its status file after a crash.
    // Let the worker reconcile it instead of blocking the whole runner.
    return;
  }
}
export function projectWorker(
  home: string,
  key: string,
  dependencies: ProjectDependencies = defaultDependencies,
) {
  let active:
    | { id: string; controller: AbortController; done: Promise<void> }
    | undefined;
  function cleanup(id: string) {
    const dir = runDirectory(home, id);
    for (const name of ["repo.git", "source.tar", "job.json"])
      rmSync(join(dir, name), { recursive: true, force: true });
  }
  for (const run of listRuns(home))
    if (!run.ended) {
      const stopped = existsSync(join(runDirectory(home, run.id), "stop"));
      try {
        const state = loadWorkflow(home, run.id);
        if (!stopped && state && state.run.deadline > Date.now() && !active) {
          start(run.id, state);
          continue;
        }
      } catch {
        /* Leave legacy or unreadable jobs as partial reports. */
      }
      interruptPending(run);
      run.ended = Date.now();
      run.state = stopped ? "stopped" : "partial";
      run.activity = stopped
        ? "Stopped by operator"
        : "Runner interrupted. Review recorded results before restarting.";
      saveRun(home, run);
      cleanup(run.id);
    }
  function start(
    id: string,
    previous?: ReturnType<typeof loadWorkflow>,
    revision?: string,
  ) {
    if (!previous && readRun(home, id)) return;
    if (active) throw Error("A run is already active");
    const dir = runDirectory(home, id);
    const job = JSON.parse(readFileSync(join(dir, "job.json"), "utf8")) as Omit<
      Snapshot,
      "dir" | "repo" | "paths"
    > & { paths: string[]; preset: ProjectPreset; file: string | null };
    const { project, preset, file, pinned } = job;
    if (
      project.id !== id ||
      !["trial", "shift"].includes(preset) ||
      (file !== null && !project.tests.includes(file))
    )
      throw Error("Invalid project");
    const snapshot: Snapshot = {
      ...job,
      dir,
      paths: new Set(job.paths),
      repo: pinned
        ? join(home, "cache/installed/fork/installed/target.git")
        : join(dir, "repo.git"),
    };
    const limits = projectLimits[preset];
    const started = Date.now();
    if (
      previous &&
      (previous.run.sha !== project.sha ||
        previous.run.name !== project.name ||
        previous.run.preset !== preset ||
        previous.run.file !== file)
    )
      throw Error("Checkpoint mismatch");
    const run: ProjectRun = previous?.run ?? {
      id,
      preset,
      file,
      name: project.name,
      ...(project.localPath ? { local: true } : {}),
      sha: project.sha,
      tests: file ? 1 : project.tests.length,
      started,
      deadline: started + limits.seconds * 1000,
      ended: null,
      state: "running",
      requests: 0,
      tokens: 0,
      missingReceipt: false,
      activity: "Preparing isolated checkout",
      findings: [],
      notes: [],
    };
    const controller = new AbortController();
    const { signal } = controller;
    function publish(activity: string) {
      run.activity = activity;
      saveRun(home, run);
    }
    // Resolve the tested selection once. Recovery reads the private checkpoint,
    // never the current profile defaults or an endpoint supplied over RPC.
    const initialize = (selected?: Bindings) => {
      if (!selected && !key) throw Error("Provider configuration required");
      const graph = projectGraph(
        home,
        key,
        run,
        signal,
        dependencies,
        previous,
        selected,
      );
      graph.save();
      return graph;
    };
    const graph = revision
      ? withLaunchBindings(home, revision, initialize)
      : initialize(previous?.bindings);
    const timer = setTimeout(
      () => controller.abort("deadline"),
      Math.max(0, run.deadline - Date.now()),
    );

    async function investigate() {
      try {
        const result = await dependencies.execute(
          home,
          snapshot,
          file,
          signal,
          publish,
          {
            baseline(base) {
              if (
                previous &&
                run.baseline &&
                run.baseline.dependencyHash !== base.dependencyHash
              ) {
                run.notes.push(
                  "Resolved dependencies changed. Earlier evidence was retained and the shift needs a fresh start.",
                );
                throw Error("Dependency environment changed");
              }
              run.baseline = base;
              publish("Scanning source comparisons");
            },
            workflow: graph.workflow,
          },
        );
        signal.throwIfAborted();
        if (!result.clean) {
          run.state = "failed";
          publish("Baseline did not pass");
          return;
        }
        run.state =
          run.missingReceipt ||
          run.findings.some((f) => f.outcome === "Inconclusive")
            ? "partial"
            : "completed";
        publish(
          run.findings.length
            ? "Finished the eligible mutation queue"
            : "No eligible comparison mutations found",
        );
      } catch {
        if (signal.reason === "deadline") {
          run.state =
            run.baseline?.clean && !run.missingReceipt
              ? "completed"
              : "partial";
          run.activity = "Time limit reached";
        } else if (signal.aborted) {
          run.state = "stopped";
          run.activity = "Stopped by operator";
        } else {
          run.state = "failed";
          run.activity = "Could not finish " + run.activity.toLowerCase();
        }
      } finally {
        clearTimeout(timer);
        if (signal.reason === "shutdown") {
          run.state = "running";
          graph.event("pause", "Runner shut down · waiting to resume");
        } else {
          run.ended = Date.now();
          graph.event("report", run.activity);
          cleanup(id);
        }
      }
    }
    const done = investigate()
      .catch(() => {})
      .finally(() => {
        active = undefined;
      });
    active = { id, controller, done };
  }
  return {
    async ready(revision: string) {
      try {
        const routes = bindings(home, revision);
        if (!routes) return false;
        const vault = credentials();
        for (const binding of new Set(Object.values(routes)))
          await vault.read(binding);
        return true;
      } catch {
        return false;
      }
    },
    get busy() {
      return !!active;
    },
    control(id: string, command: "launch" | "stop", revision?: string) {
      if (command === "launch") start(id, undefined, revision);
      else if (active?.id === id) {
        writeFileSync(join(runDirectory(home, id), "stop"), "operator", {
          mode: 0o600,
        });
        active.controller.abort("operator");
      }
      return { id };
    },
    async close() {
      active?.controller.abort("shutdown");
      await active?.done;
    },
  };
}
