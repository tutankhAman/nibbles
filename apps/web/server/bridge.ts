import { z } from "zod";
import {
  parseRequest,
  reply,
  type RequestData,
  type Reply,
  RunnerError,
} from "../../runner/src/rpc/protocol";
import { markdown } from "../../runner/src/report";
import type { Plan } from "../../../packages/contracts/src";
import type { EventReader } from "./events";

const startInput = z.strictObject({
  op: z.literal("start"),
  key: z.string().min(1),
  settings: z.unknown(),
});
const setupInput = z.strictObject({
  op: z.literal("setup"),
  body: z.unknown(),
});
const markdownInput = z.strictObject({
  op: z.literal("markdown"),
  shiftId: z.string().min(1),
});

function check(signal: AbortSignal, active: () => boolean): void {
  if (signal.aborted || !active()) throw new RunnerError("invalid");
}

export function dashboardBridge({
  send,
  setup,
}: {
  send: (req: RequestData, s: AbortSignal) => Promise<unknown>;
  setup: {
    request: (
      body: unknown,
      s: AbortSignal,
      active: () => boolean,
    ) => Promise<unknown>;
    plan: (settings: unknown) => Plan;
  };
}): {
  dispatch(
    input: unknown,
    signal: AbortSignal,
    active: () => boolean,
  ): Promise<unknown>;
  reader(shiftId: string): EventReader;
} {
  async function call<T extends RequestData>(
    input: T,
    signal: AbortSignal,
    active: () => boolean,
  ): Promise<Reply<T>> {
    check(signal, active);
    const req = parseRequest(input);
    check(signal, active);
    const raw = await send(req, signal);
    check(signal, active);
    return reply(req, raw) as Reply<T>;
  }

  async function dispatch(
    input: unknown,
    signal: AbortSignal,
    active: () => boolean,
  ): Promise<unknown> {
    check(signal, active);
    if (typeof input !== "object" || input === null || !("op" in input)) {
      throw new RunnerError("invalid");
    }

    switch (input.op) {
      case "start": {
        const parsed = startInput.safeParse(input);
        if (!parsed.success || !Object.hasOwn(input, "settings"))
          throw new RunnerError("invalid");
        const { key, settings } = parsed.data;
        const receipt = await call(
          { op: "start", key, plan: setup.plan(settings) },
          signal,
          active,
        );
        check(signal, active);
        return { ...receipt, dashboardUrl: "/shifts/" + receipt.shiftId };
      }
      case "setup": {
        const parsed = setupInput.safeParse(input);
        if (!parsed.success || !Object.hasOwn(input, "body"))
          throw new RunnerError("invalid");
        check(signal, active);
        const result = await setup.request(parsed.data.body, signal, active);
        check(signal, active);
        return result;
      }
      case "markdown": {
        const parsed = markdownInput.safeParse(input);
        if (!parsed.success) throw new RunnerError("invalid");
        const report = await call(
          { op: "report", shiftId: parsed.data.shiftId },
          signal,
          active,
        );
        check(signal, active);
        return {
          shiftId: report.shiftId,
          revision: report.revision,
          cursor: report.cursor,
          text: markdown(report),
        };
      }
      case "pause":
      case "resume":
      case "end":
        if ("observed" in input) throw new RunnerError("invalid");
        return call(parseRequest(input), signal, active);
      case "health":
      case "status":
      case "history":
      case "events":
      case "report":
      case "findings":
      case "proof":
        return call(parseRequest(input), signal, active);
      default:
        throw new RunnerError("invalid");
    }
  }

  function reader(shiftId: string): EventReader {
    return {
      status(signal) {
        return call({ op: "status", shiftId }, signal, () => !signal.aborted);
      },
      events(after, limit, signal) {
        return call(
          { op: "events", shiftId, after, limit },
          signal,
          () => !signal.aborted,
        );
      },
    };
  }

  return { dispatch, reader };
}
