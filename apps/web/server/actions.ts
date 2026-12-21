import { z } from "zod";
import { eventSchema } from "../../../packages/contracts/src";
import { hash } from "../../../packages/contracts/src/identity";
import { findingsQuerySchema } from "../../runner/src/report/schema";
import { RunnerError } from "../../runner/src/rpc/protocol";
import { inputBody } from "./body";

function invalid(): never {
  throw new RunnerError("invalid");
}

export function shift(value: string): string {
  return eventSchema.shape.shiftId.safeParse(value).success ? value : invalid();
}

function number(value: string) {
  if (!/^(0|[1-9][0-9]{0,15})$/.test(value)) invalid();
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : invalid();
}

export function noQuery(request: Request) {
  if (request.url.includes("?")) invalid();
}

export function page(request: Request, op: "history" | "events" | "findings") {
  const params = new URL(request.url).searchParams;
  const fields = Object.fromEntries(params);
  if (Object.keys(fields).length !== params.size) invalid();
  const key = op === "events" ? "after" : "offset";
  const limit = number(fields.limit ?? "25");
  const position = number(fields[key] ?? "0");
  if (op === "findings") {
    const query = findingsQuerySchema.safeParse({
      ...fields,
      limit,
      offset: position,
    });
    return query.success ? query.data : invalid();
  }
  if (
    limit < 1 ||
    limit > 300 ||
    Object.keys(fields).some((name) => name !== "limit" && name !== key)
  )
    invalid();
  return { [key]: position, limit };
}

export function proof(id: string, slot: string, mutationId: string) {
  if (!hash.safeParse(mutationId).success) invalid();
  return { op: "proof", shiftId: shift(id), slot: number(slot), mutationId };
}

const key = eventSchema.shape.jobId;
const start = z.strictObject({
  key,
  settings: z.record(z.string(), z.unknown()),
});
const command = z.strictObject({
  op: z.enum(["pause", "resume", "end"]),
  key,
  revision: z.int().nonnegative(),
});

export async function write(
  request: Request,
  operation: "setup" | "start" | "command",
  id?: string,
) {
  const body = await inputBody(request);
  if (operation === "setup") return { op: "setup", body };
  if (operation === "start") {
    const result = start.safeParse(body);
    return result.success ? { op: "start", ...result.data } : invalid();
  }
  const result = command.safeParse(body);
  return result.success && id
    ? { ...result.data, shiftId: shift(id) }
    : invalid();
}
