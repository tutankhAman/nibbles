import { bindings } from "../../../packages/config/src";
import { recoverContainers } from "../../web/server/project-cleanup";
import { omegaReady } from "./project-graph";
import { pendingProject, projectWorker } from "./project";
import { join } from "node:path";
import { ensureDirectory, location } from "../../../packages/storage/src/owner";
import { openRunnerVault, vaultDiagnostic } from "./vault";
import { Engine, type Machine } from "./engine";
import { driver } from "./driver";
import { recordedChecks } from "./publish/summary";
import { createReportReader } from "./report/reader";
import { RunnerError, serveRunner, type RequestData } from "./rpc";

async function dispatch(
  engine: Engine,
  req: RequestData,
  read: ReturnType<typeof createReportReader>,
  worker?: ReturnType<typeof projectWorker>,
) {
  const q = engine.queue;
  switch (req.op) {
    case "project": {
      if (
        !worker ||
        !engine.ready ||
        (req.command === "launch" && q.status()?.ended === null)
      )
        throw new RunnerError("unavailable");
      return worker.control(req.id, req.command, req.revision);
    }
    case "health":
      return {
        live: true,
        ready:
          engine.ready &&
          (!req.omega || (!!worker && (await omegaReady()))) &&
          (!req.providers || !!(await worker?.ready(req.providers))),
        pid: process.pid,
      };
    case "checks":
      return recordedChecks(engine.vault, q, req.shiftId);
    case "report":
      return (await read(req.shiftId)).report;
    case "findings":
      return (await read(req.shiftId)).findings(req.query);
    case "proof":
      return (await read(req.shiftId)).proof(req.slot, req.mutationId);
    case "status":
      return q.status(req.shiftId);
    case "history":
      return q.page(req.offset, req.limit);
    case "events":
      return q.events(req.shiftId, req.after, req.limit);
    case "start":
      if (worker?.busy) throw new RunnerError("unavailable");
      if (req.plan.output !== "local" && !engine.publishing)
        throw new RunnerError("invalid");
      return engine.start(req.key, req.plan);
    case "pause":
    case "resume":
    case "end":
      return engine.act(
        req.key,
        req.shiftId,
        req.op,
        req.revision,
        req.observed,
      );
  }
}

export async function openRunner(
  home: string,
  machine: Machine,
  projectKey?: string,
) {
  const root = location(home);
  ensureDirectory(root);
  const vault = openRunnerVault(join(root, "state"));
  const engine = new Engine(vault, machine);
  let worker: ReturnType<typeof projectWorker> | undefined;
  let rpc: ReturnType<typeof serveRunner> | undefined;
  let closing: Promise<void> | undefined;
  async function release() {
    try {
      try {
        await rpc?.close();
      } finally {
        await worker?.close();
      }
    } finally {
      try {
        await engine.close();
      } finally {
        vault.close();
      }
    }
  }
  try {
    const read = createReportReader(engine.queue, vault);
    await recoverContainers(root);
    if (
      projectKey === "" &&
      (engine.queue.status()?.ended === null ||
        pendingProject(root) === "legacy")
    )
      throw new RunnerError("credential");
    if (projectKey !== undefined) worker = projectWorker(root, projectKey);
    rpc = serveRunner(root, (req) => {
      if (req.op === "start" && projectKey === "")
        throw new RunnerError("credential");
      return dispatch(engine, req, read, worker);
    });
    await engine.boot();
    return {
      ready: () => engine.ready,
      close: () => (closing ??= release()),
    };
  } catch (error) {
    await release();
    throw error;
  }
}
type IO = {
  signal: AbortSignal;
  dataRoot: string;
  toolchain: string;
  apiKey?: string;
  out: (line: string) => void;
  progress: (line: string) => void;
};
async function run(io: IO) {
  const key = io.apiKey?.trim() ?? "";
  if (!key && pendingProject(io.dataRoot) !== "configured") {
    try {
      if (!bindings(io.dataRoot)) throw Error();
    } catch {
      throw new RunnerError("credential");
    }
  }
  io.signal.throwIfAborted();
  const service = await openRunner(
    io.dataRoot,
    driver(io.dataRoot, io.toolchain, key),
    key,
  );
  const stop = Promise.withResolvers<void>();
  const check = setInterval(() => {
    if (!service.ready()) stop.resolve();
  }, 1000);
  try {
    io.signal.addEventListener("abort", stop.resolve.bind(null, undefined), {
      once: true,
    });
    io.out("Nibbles · Runner ready · PID " + process.pid);
    if (!io.signal.aborted) await stop.promise;
    return service.ready() ? 0 : 1;
  } finally {
    clearInterval(check);
    await service.close();
  }
}
export async function foreground(args: string[], io: IO) {
  try {
    if (args.length !== 1 || args[0] !== "runner")
      throw new RunnerError("invalid");
    return await run(io);
  } catch (error) {
    const message =
      error instanceof RunnerError
        ? error.message
        : vaultDiagnostic(
            error,
            "Vault already in use",
            "Cannot start or maintain the runner. Check private storage and runner health.",
          );
    io.progress("Nibbles · " + message);
    return 1;
  }
}
