import { z } from "zod";
import { checksSchema } from "../publish/summary";
import {
  findingsPageSchema,
  findingsQuerySchema,
  proofSchema,
  reportSchema,
} from "../report/schema";
import { filterRows } from "../report/filter";
import {
  canonicalJson,
  eventSchema,
  planSchema,
} from "../../../../packages/contracts/src";
import { hash } from "../../../../packages/contracts/src/identity";
import { timeline } from "../../../../packages/contracts/src/timeline";
import type {
  Receipt,
  Snapshot,
} from "../../../../packages/storage/src/shifts/registry";
import {
  scheduleSchema,
  validSchedule,
} from "../../../../packages/storage/src/shifts/schedule";
import type { Totals } from "../../../../packages/storage/src/ledger";

const messages = {
  invalid: "Invalid runner request",
  credential: "Missing model credential",
  unavailable: "Runner unavailable",
  failed: "Runner operation failed",
} as const;
const code = z.enum(["invalid", "credential", "unavailable", "failed"]);
export class RunnerError extends Error {
  constructor(readonly code: keyof typeof messages) {
    super(messages[code]);
    this.name = "RunnerError";
  }
}
export function publicError(
  error: unknown,
  fallback: RunnerError["code"] = "failed",
) {
  if (error instanceof RunnerError && code.safeParse(error.code).success)
    return new RunnerError(error.code);
  return new RunnerError(fallback);
}
const limit = z.int().min(1).max(300);
const count = z.int().nonnegative();
const { shiftId, jobId: key } = eventSchema.shape;
const commands = z.enum(["pause", "resume", "end"]);
const request = z.discriminatedUnion("op", [
  z.strictObject({
    op: z.literal("project"),
    id: z.uuid(),
    command: z.enum(["launch", "stop"]),
    revision: z.uuid().optional(),
  }),
  z.strictObject({
    op: z.literal("health"),
    omega: z.literal(true).optional(),
    providers: z.uuid().optional(),
  }),
  z.strictObject({ op: z.literal("status"), shiftId: shiftId.optional() }),
  z.strictObject({ op: z.literal("checks"), shiftId }),
  z.strictObject({ op: z.literal("report"), shiftId }),
  z.strictObject({
    op: z.literal("findings"),
    shiftId,
    query: findingsQuerySchema,
  }),
  z.strictObject({
    op: z.literal("proof"),
    shiftId,
    slot: count,
    mutationId: hash,
  }),
  z.strictObject({ op: z.literal("history"), offset: count, limit }),
  z.strictObject({ op: z.literal("events"), shiftId, after: count, limit }),
  z.strictObject({ op: z.literal("start"), plan: planSchema, key }),
  z.strictObject({
    op: commands,
    shiftId,
    revision: count,
    key,
    observed: z.literal(true).optional(),
  }),
]);
export type RequestData = z.infer<typeof request>;

export function parseRequest(value: unknown) {
  try {
    canonicalJson(value);
    return request.parse(value);
  } catch {
    throw new RunnerError("invalid");
  }
}
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text, (name, value) => {
      if (
        name === "__proto__" ||
        name === "prototype" ||
        name === "constructor"
      )
        throw new RunnerError("invalid");
      return value;
    });
  } catch {
    throw new RunnerError("invalid");
  }
}

const state = z.enum([
  "preparing",
  "running",
  "pausing",
  "paused",
  "recovering",
  "draining",
  "completed",
  "partial",
  "failed",
]);
const receipt = z.strictObject({
  kind: z.enum(["accepted", "existing", "conflict"]),
  shiftId,
  revision: count,
  state,
}) satisfies z.ZodType<Receipt>;
const snapshot = z
  .strictObject({
    shiftId,
    repo: count,
    plan: planSchema,
    schedule: scheduleSchema.optional(),
    digest: hash,
    revision: count,
    created: count,
    deadline: count,
    updated: count,
    heartbeat: count,
    ended: count.nullable(),
    slot: count,
    epoch: count,
    planned: count,
    accepted: count,
    blocked: count,
    state,
    desired: z.enum(["run", "pause", "end"]),
    reason: z
      .enum([
        "user",
        "deadline",
        "budget",
        "storage",
        "preflight",
        "scope",
        "worker",
        "clock",
      ])
      .nullable(),
  })
  .refine(validSchedule) satisfies z.ZodType<Snapshot>;
const totals = z.strictObject({
  requests: count,
  tokens: count,
  prs: count,
  reservedRequests: count,
  reservedTokens: count,
  reservedPrs: count,
  unknown: count,
  estimatedUsdMicros: count,
  coveredUsdMicros: count,
}) satisfies z.ZodType<Totals>;
const status = snapshot
  .safeExtend({
    totals,
    latest: timeline.nullable(),
    checkpoint: count,
    activeJob: key.nullable(),
  })
  .refine((s) => !s.latest || s.latest.shiftId === s.shiftId);
const replies = {
  project: z.strictObject({ id: z.uuid() }),
  health: z.strictObject({
    live: z.boolean(),
    ready: z.boolean(),
    pid: z.int().positive(),
  }),
  status: status.nullable(),
  checks: checksSchema,
  report: reportSchema,
  findings: findingsPageSchema,
  proof: proofSchema,
  history: z.array(snapshot).max(300),
  events: z.array(timeline).max(300),
  start: receipt,
  pause: receipt,
  resume: receipt,
  end: receipt,
};
export type Reply<T extends RequestData> = z.infer<(typeof replies)[T["op"]]>;

export function reply(req: RequestData, raw: unknown) {
  const result = replies[req.op].safeParse(raw);
  if (!result.success) throw new RunnerError("failed");
  const data = result.data;
  if (Array.isArray(data)) {
    if (!("limit" in req) || data.length > req.limit)
      throw new RunnerError("failed");
    if (req.op === "events")
      data.forEach((event, index) => {
        if (
          !("seq" in event) ||
          event.shiftId !== req.shiftId ||
          event.seq !== req.after + index + 1
        )
          throw new RunnerError("failed");
      });
  } else if (
    "shiftId" in req &&
    req.shiftId &&
    data &&
    "shiftId" in data &&
    data.shiftId !== req.shiftId
  )
    throw new RunnerError("failed");
  if (
    req.op === "proof" &&
    (!data ||
      !("mutationId" in data) ||
      data.slot !== req.slot ||
      data.mutationId !== req.mutationId)
  )
    throw new RunnerError("failed");
  if (req.op === "findings") {
    if (!data || !("items" in data)) throw new RunnerError("failed");
    const { offset, limit } = req.query;
    const expected = Math.min(limit, Math.max(0, data.total - offset));
    if (
      data.offset !== offset ||
      data.items.length !== expected ||
      filterRows(data.items, { ...req.query, offset: 0 }).total !== expected
    )
      throw new RunnerError("failed");
  }
  return data;
}
export function decodeError(raw: unknown) {
  const parsed = z.strictObject({ error: code }).safeParse(raw);
  return new RunnerError(parsed.success ? parsed.data.error : "failed");
}
