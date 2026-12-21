import { expect, test } from "bun:test";
import { dashboardBridge } from "./bridge";
import { trialPlan } from "../../../packages/contracts/src";
import { initialDraft, presetFor } from "../src/setup/model";
import { recording } from "../../runner/src/report/recordings";
import { projectReport, markdown } from "../../runner/src/report";
import type { RequestData } from "../../runner/src/rpc";

const { status, events, input } = recording("recovery");
const id = status.shiftId;
const { report } = projectReport(input);
const settings = presetFor(initialDraft);
const plan = trialPlan("isWithinInterval");
const start = { op: "start", key: "launch-1", settings };
const receipt = {
  kind: "accepted",
  state: "preparing",
  revision: 0,
  shiftId: id,
};

function fixture() {
  const controller = new AbortController();
  const { signal } = controller;
  let live = true;
  const active = () => live;
  const sent: RequestData[] = [];
  const planned: unknown[] = [];
  const requests: unknown[] = [];
  let respond: ((req: RequestData) => unknown) | undefined;
  const bridge = dashboardBridge({
    async send(req: RequestData, s: AbortSignal) {
      expect(s).toBe(signal);
      sent.push(req);
      if (respond) return respond(req);
      switch (req.op) {
        case "start":
          return receipt;
        case "status":
          return status;
        case "events":
          return events.slice(req.after, req.after + req.limit);
        case "report":
          return report;
        default:
          throw new Error("Unexpected RPC");
      }
    },
    setup: {
      async request(body: unknown, s: AbortSignal, current: () => boolean) {
        expect(s).toBe(signal);
        expect(current).toBe(active);
        requests.push(body);
        return { ok: true };
      },
      plan(value: unknown) {
        planned.push(value);
        return plan;
      },
    },
  });
  return {
    sent,
    planned,
    requests,
    signal,
    controller,
    reader: bridge.reader(id),
    dispatch: (value: unknown) => bridge.dispatch(value, signal, active),
    revoke: () => {
      live = false;
    },
    reply: (fn: (req: RequestData) => unknown) => {
      respond = fn;
    },
  };
}

test("start uses only the setup plan and adds the dashboard URL", async () => {
  const f = fixture();
  expect(await f.dispatch(start)).toEqual({
    ...receipt,
    dashboardUrl: "/shifts/" + id,
  });
  expect(f.planned).toEqual([settings]);
  expect(f.sent).toEqual([{ op: "start", key: "launch-1", plan }]);
  expect(f.requests).toEqual([]);
});

test("setup delegates only to setup.request", async () => {
  const f = fixture();
  const body = { op: "preview", settings };
  expect(await f.dispatch({ op: "setup", body })).toEqual({ ok: true });
  expect(f.requests).toEqual([body]);
  expect(f.planned).toEqual([]);
  expect(f.sent).toEqual([]);
});

test("markdown is rendered from the runner report", async () => {
  const f = fixture();
  expect(await f.dispatch({ op: "markdown", shiftId: id })).toEqual({
    shiftId: report.shiftId,
    revision: report.revision,
    cursor: report.cursor,
    text: markdown(report),
  });
  expect(f.sent).toEqual([{ op: "report", shiftId: id }]);
});

test("dispatch and event reader read the requested shift", async () => {
  const f = fixture();
  const req = { op: "status", shiftId: id } as const;
  expect(await f.dispatch(req)).toEqual(status);
  expect(await f.reader.status(f.signal)).toEqual(status);
  expect(await f.reader.events(0, 1, f.signal)).toEqual(events.slice(0, 1));
  expect(f.sent.slice(0, 2)).toEqual([req, req]);
  expect(f.sent[2]).toMatchObject({ op: "events", shiftId: id });
});

test("rejects mismatched and foreign runner responses", async () => {
  const f = fixture();
  f.reply(() => ({ ...status, shiftId: "foreign" }));
  await expect(f.dispatch({ op: "status", shiftId: id })).rejects.toThrow();
  await expect(f.reader.status(f.signal)).rejects.toThrow();
  f.reply(() => status);
  await expect(f.reader.events(0, 1, f.signal)).rejects.toThrow();
  f.reply(() => ({ ...report, shiftId: "foreign" }));
  await expect(f.dispatch({ op: "markdown", shiftId: id })).rejects.toThrow();
});

test("malformed and unexposed operations never reach RPC", async () => {
  const f = fixture();
  for (const value of [
    { op: "start", key: "launch-1", plan },
    { ...start, plan },
    { op: "start", settings },
    { op: "pause", shiftId: id, observed: true, revision: 1, key: "pause-1" },
    { op: "checks", shiftId: id },
    { op: 42 },
    {},
    null,
  ])
    await expect(f.dispatch(value)).rejects.toThrow();
  expect(f.sent).toEqual([]);
});

test("rejects revoked and aborted requests before RPC", async () => {
  for (const abort of [false, true]) {
    const f = fixture();
    if (abort) f.controller.abort();
    else f.revoke();
    await expect(f.dispatch(start)).rejects.toThrow();
    expect(f.sent).toEqual([]);
  }
});

test("rejects a response after access is revoked", async () => {
  const f = fixture();
  f.reply(() => {
    f.revoke();
    return status;
  });
  await expect(f.dispatch({ op: "status", shiftId: id })).rejects.toThrow();
  expect(f.sent).toHaveLength(1);
});
