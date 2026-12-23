import type { Gate } from "../../../packages/adapters/src/gate";
import {
  forkApi,
  type ForkApi,
} from "../../../packages/adapters/src/fork/transport";
import {
  refreshChecks,
  type RefreshedChecks,
} from "../../runner/src/publish/summary";
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import {
  eventSchema,
  planSchema,
  trialPlan,
} from "../../../packages/contracts/src";
import {
  sendRunner,
  RunnerError,
  type RequestData,
} from "../../runner/src/rpc";
import {
  parseJson,
  publicError,
  type Reply,
} from "../../runner/src/rpc/protocol";
import { logs } from "./logs";
import { displayReport } from "./display-report";

type Io = {
  dataRoot: string;
  out: (line: string) => void;
  progress: (line: string) => void;
  signal?: AbortSignal;
};
type CommandRequest = Exclude<
  RequestData,
  { op: "project" | "report" | "findings" | "proof" }
>;
export const remoteHelp = [
  "  health | status [id] | history",
  "  start --live [--module name | --plan path] [--key k]",
  "  pause|resume|end <id> [--revision n] [--key k]",
  "  checks <id> [--refresh]",
  "  events <id> [--after n] [--limit n]",
  "  logs <id> [--after n] [--follow] [--json]",
  "  report <id> [--markdown | --json]",
  "  export <id>   (JSONL)",
  "  Add --json for machine-readable output.",
];

function requireValid(value: unknown): asserts value {
  if (!value) throw new RunnerError("invalid");
}
function flags(args: string[], allowed: string[]) {
  const values = new Map<string, string>();
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i],
      value = args[i + 1];
    requireValid(
      allowed.includes(flag) &&
        !values.has(flag) &&
        value &&
        !value.startsWith("--"),
    );
    if (flag === "--key") eventSchema.shape.jobId.parse(value);
    values.set(flag, value);
  }
  return values;
}
function natural(value: string) {
  requireValid(
    /^(?:0|[1-9]\d{0,15})$/.test(value) && Number.isSafeInteger(Number(value)),
  );
  return Number(value);
}

function loadPlan(path: string) {
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const info = fstatSync(fd);
    requireValid(info.isFile() && info.size > 0 && info.size <= 128 * 1024);
    const bytes = Buffer.alloc(info.size + 1);
    let size = 0;
    while (size < bytes.length) {
      const n = readSync(fd, bytes, size, bytes.length - size, size);
      if (!n) break;
      size += n;
    }
    requireValid(size === info.size);
    const text = new TextDecoder("utf-8", {
      fatal: true,
      ignoreBOM: true,
    }).decode(bytes.subarray(0, size));
    return planSchema.parse(parseJson(text));
  } finally {
    closeSync(fd);
  }
}

function start(args: string[]): CommandRequest {
  requireValid(args[0] === "--live");
  const options = flags(args.slice(1), ["--module", "--plan", "--key"]);
  const path = options.get("--plan"),
    module = options.get("--module");
  requireValid(!path || !module);
  const plan = path ? loadPlan(path) : trialPlan(module ?? "isWithinInterval");
  return {
    op: "start",
    plan,
    key: options.get("--key") ?? crypto.randomUUID(),
  };
}

async function control(
  io: Io,
  op: "pause" | "resume" | "end",
  args: string[],
): Promise<CommandRequest> {
  const shiftId = args[0];
  requireValid(shiftId);
  const options = flags(args.slice(1), ["--revision", "--key"]);
  const requested = options.get("--revision");
  const revision = requested
    ? natural(requested)
    : (await sendRunner(io.dataRoot, { op: "status", shiftId }, io.signal))
        ?.revision;
  requireValid(revision !== undefined);
  return {
    op,
    shiftId,
    revision,
    ...(requested === undefined && options.has("--key")
      ? { observed: true as const }
      : {}),
    key: options.get("--key") ?? crypto.randomUUID(),
  };
}

async function parse(io: Io, argv: string[]): Promise<CommandRequest> {
  const [op, ...args] = argv;
  const shiftId = args[0];
  switch (op) {
    case "health":
    case "history":
      requireValid(args.length === 0);
      return op === "health" ? { op } : { op, offset: 0, limit: 25 };
    case "status":
      requireValid(args.length <= 1);
      return args.length ? { op, shiftId } : { op };
    case "start":
      return start(args);
    case "pause":
    case "resume":
    case "end":
      return control(io, op, args);
    case "checks":
      requireValid(
        args.length === 1 || (args.length === 2 && args[1] === "--refresh"),
      );
      return { op, shiftId };
    case "events": {
      const options = flags(args.slice(1), ["--after", "--limit"]);
      return {
        op,
        shiftId,
        after: natural(options.get("--after") ?? "0"),
        limit: natural(options.get("--limit") ?? "100"),
      };
    }
    default:
      throw new RunnerError("invalid");
  }
}

async function exportEvents(io: Io, argv: string[]) {
  const shiftId = argv[1];
  requireValid(argv.length === 2 && shiftId);
  const summary = await sendRunner(
    io.dataRoot,
    { op: "status", shiftId },
    io.signal,
  );
  requireValid(summary);
  const upper = summary.latest?.seq ?? 0;
  let after = 0;
  while (after < upper) {
    const page = await sendRunner(
      io.dataRoot,
      { op: "events", shiftId, after, limit: Math.min(300, upper - after) },
      io.signal,
    );
    if (!page.length) throw new RunnerError("failed");
    for (const event of page) io.out(JSON.stringify(event));
    after += page.length;
  }
  return 0;
}

function gateLines(label: string, gate: Gate) {
  return [
    label + " · " + gate.status,
    ...gate.checks.map((check) => "  " + check.name + " · " + check.status),
    "  SonarQube · " + gate.sonar.status + " · " + gate.sonar.url,
  ];
}
function publications({ shiftId, output, publications }: RefreshedChecks) {
  if (!publications.length)
    return [
      shiftId +
        " · " +
        (output === "local" ? "Local-only shift" : "No drafts recorded"),
    ];
  return publications.flatMap((row) => [
    [row.module, row.timezone, "Revision " + (row.round + 1), row.head].join(
      " · ",
    ),
    ...(row.url ? [row.url] : []),
    ...(row.gate
      ? gateLines("Recorded", row.gate)
      : ["Recorded · " + row.state]),
    ...(row.current ? gateLines("Current", row.current) : []),
  ]);
}

type Result = Reply<CommandRequest>;
function lines(data: Result): string[] {
  if (!data) return ["No shifts yet"];
  if (Array.isArray(data)) {
    if (!data.length) return ["No shifts or events"];
    return data.map((item) =>
      "seq" in item
        ? `${item.seq} · ${item.at} · ${item.role} · ${item.message}`
        : `${item.shiftId} · ${item.state} · ${item.accepted}/${item.planned} scopes accepted`,
    );
  }
  if ("publications" in data) return publications(data);
  if ("pid" in data)
    return [
      `Runner · PID ${data.pid} · ${data.live ? "live" : "stopped"} · ${data.ready ? "ready" : "not ready"}`,
    ];
  const summary = `${data.shiftId} · ${data.state} · revision ${data.revision}`;
  if ("kind" in data) return [`${data.kind} · ${summary}`];
  return [
    summary,
    `Activity · ${data.activeJob ?? data.latest?.message ?? "Waiting"} · checkpoint ${data.checkpoint}`,
    `Model requests · ${data.totals.requests}/${data.plan.requestLimit} committed · ${data.totals.reservedRequests} reserved`,
    `Scopes · ${data.accepted}/${data.planned} accepted · ${data.blocked} blocked`,
  ];
}

function exitCode(data: Result) {
  if (!data || Array.isArray(data)) return 0;
  if ("pid" in data) return data.live && data.ready ? 0 : 1;
  return "kind" in data && data.kind === "conflict" ? 1 : 0;
}

type ReadApi = (
  cwd: string,
  signal: AbortSignal,
) => Pick<ForkApi, "github" | "sonar">;
async function observe(data: Result, io: Io, open: ReadApi) {
  if (!data || !("publications" in data) || data.output === "local")
    return data;
  const limit = AbortSignal.timeout(90_000);
  const signal = io.signal ? AbortSignal.any([limit, io.signal]) : limit;
  try {
    return await refreshChecks(data, open(io.dataRoot, signal), signal);
  } catch {
    throw new RunnerError("failed");
  }
}

export async function remote(
  args: string[],
  io: Io,
  open: ReadApi = forkApi,
): Promise<number> {
  const argv = args.filter((arg) => arg !== "--json");
  if (argv[0] === "logs")
    return logs(args, io, (request, signal) =>
      sendRunner(io.dataRoot, request, signal),
    );
  if (argv[0] === "report")
    return displayReport(args, io, (shiftId, signal) =>
      sendRunner(io.dataRoot, { op: "report", shiftId }, signal),
    );
  const json = argv.length !== args.length;
  try {
    requireValid(args.length - argv.length <= 1);
    if (argv[0] === "export") return await exportEvents(io, argv);
    const request = await parse(io, argv);
    const stored = await sendRunner(io.dataRoot, request, io.signal);
    const result =
      request.op === "checks" && argv[2] === "--refresh"
        ? await observe(stored, io, open)
        : stored;
    if (json) io.out(JSON.stringify(result));
    else {
      lines(result).forEach((line) => io.out(line));
      if (
        request.op === "start" &&
        result &&
        "kind" in result &&
        result.kind !== "conflict"
      ) {
        io.progress(
          `Start the dashboard with bun run nibbles dashboard, then open http://127.0.0.1:4318/shifts/${result.shiftId}`,
        );
      }
    }
    return exitCode(result);
  } catch (error) {
    const message = publicError(error, "invalid").message;
    if (json && argv[0] !== "export")
      io.out(JSON.stringify({ error: message }));
    else io.progress(`Nibbles · ${message}`);
    return 1;
  }
}
