import { describe, expect, test } from "bun:test";
import { reviewedSamples } from "../sample-data";
import { followEvents } from "./stream";

const samples = reviewedSamples();
const [draft, recovery] = samples;
if (!draft || !recovery) throw new Error("Missing reviewed recordings");
const { shiftId } = draft.status;
const csrf = "ab".repeat(32);
const encoder = new TextEncoder();
const first = draft.events[0]!;
const second = draft.events[1]!;
const frame = (event: unknown, id: number | string) =>
  `id: ${id}\ndata: ${JSON.stringify(event)}\n\n`;
const notice = (kind: string, cursor: unknown) =>
  `event: ${kind}\ndata: ${JSON.stringify({ cursor })}\n\n`;
const one = frame(first, 1);
const two = frame(second, 2);
const done = notice("done", 2);

type Options = Partial<Parameters<typeof followEvents>[0]>;
type Chunk = string | Uint8Array;

function fixture(chunks: Chunk[], status = 200, type = "text/event-stream") {
  const calls: { path: string; init: RequestInit }[] = [];
  const commits: unknown[][] = [];
  const controller = new AbortController();
  const body = new ReadableStream<Uint8Array>({
    start(stream) {
      for (const chunk of chunks)
        stream.enqueue(
          typeof chunk === "string" ? encoder.encode(chunk) : chunk,
        );
      stream.close();
    },
  });
  const request = async (path: string, init: RequestInit) => {
    calls.push({ path, init });
    return new Response(body, { status, headers: { "Content-Type": type } });
  };
  const run = (options: Options = {}) =>
    followEvents({
      shiftId,
      after: 0,
      csrf,
      signal: controller.signal,
      request,
      onCommit: (...args: unknown[]) => commits.push(args),
      ...options,
    });
  return { run, calls, commits, controller, body };
}

type Reason = Awaited<ReturnType<typeof followEvents>>["reason"];
async function check(chunks: Chunk[], reason: Reason, cursors: number[] = []) {
  const { run, commits, body } = fixture(chunks);
  expect(await run()).toEqual({ reason, cursor: cursors.at(-1) ?? 0 });
  expect(commits).toEqual(cursors.map((cursor) => [cursor]));
  expect(body.locked).toBeFalse();
}

describe("followEvents request", () => {
  for (const after of [0, 12]) {
    test(`requests a private stream after ${after}`, async () => {
      const { run, calls, controller } = fixture([notice("done", after)]);
      expect(await run({ after })).toEqual({ reason: "done", cursor: after });
      expect(calls).toHaveLength(1);
      const { path, init } = calls[0]!;
      expect(path).toBe(`/v1/shifts/${shiftId}/events`);
      expect(init).toMatchObject({
        method: "GET",
        credentials: "same-origin",
        mode: "same-origin",
        cache: "no-store",
        redirect: "error",
      });
      expect(init.signal).toBe(controller.signal);
      const headers = new Headers(init.headers);
      expect(headers.get("Accept")).toBe("text/event-stream");
      expect(headers.get("Last-Event-ID")).toBe(String(after));
      expect(headers.get("X-Nibbles-CSRF")).toBe(csrf);
    });
  }

  test("rejects invalid parameters before requesting", async () => {
    for (const options of [
      { shiftId: "../other" },
      { shiftId: "00000000-0000-1000-8000-000000000000" },
      { shiftId: "00000000-0000-4000-7000-000000000000" },
      { csrf: csrf.toUpperCase() },
      { csrf: csrf.slice(1) },
      { csrf: "g".repeat(64) },
      { csrf: csrf + "0" },
      { after: -1 },
      { after: 1.5 },
      { after: NaN },
      { after: Number.MAX_SAFE_INTEGER + 1 },
    ]) {
      const { run, calls, commits } = fixture([]);
      expect(await run({ after: 7, ...options })).toEqual({
        reason: "resync",
        cursor: "after" in options ? 0 : 7,
      });
      expect(calls).toHaveLength(0);
      expect(commits).toHaveLength(0);
    }
  });

  test("classifies HTTP failures and rejects non-stream content", async () => {
    for (const [status, type, reason] of [
      [401, "text/plain", "expired"],
      [403, "text/plain", "expired"],
      [500, "text/event-stream", "disconnected"],
      [201, "text/plain", "disconnected"],
      [200, "application/json", "resync"],
      [200, "text/event-streamx", "resync"],
    ] as const) {
      const { run, commits } = fixture([two], status, type);
      expect(await run({ after: 1 })).toEqual({ reason, cursor: 1 });
      expect(commits).toHaveLength(0);
    }
  });

  test("a pre-cancelled request opens no connection", async () => {
    const { controller, calls, run } = fixture([]);
    controller.abort();
    expect(await run({ after: 4 })).toEqual({ reason: "aborted", cursor: 4 });
    expect(calls).toEqual([]);
  });

  test("a rejected UI update leaves the last delivered sequence retryable", async () => {
    const { run } = fixture([one + two + done]);
    const onCommit = (id: number) => {
      if (id === 2) throw new Error("view no longer available");
    };
    expect(await run({ onCommit })).toEqual({
      reason: "disconnected",
      cursor: 1,
    });
  });

  test("transport failures disclose no error text", async () => {
    const { run } = fixture([]);
    const request = async () => {
      throw new Error("private transport details");
    };
    expect(await run({ after: 3, request })).toEqual({
      reason: "disconnected",
      cursor: 3,
    });
  });
});

describe("recorded event wire", () => {
  for (const { status, events } of samples) {
    test(`commits ${status.shiftId} exactly once in order`, async () => {
      const frames = events.map((event) => frame(event, event.seq));
      const text = frames.join("") + notice("done", events.length);
      const { run, commits } = fixture(
        [text],
        200,
        "text/event-stream; charset=utf-8",
      );
      expect(await run({ shiftId: status.shiftId })).toEqual({
        reason: "done",
        cursor: events.length,
      });
      expect(commits).toEqual(events.map(({ seq }) => [seq]));
    });
  }

  test("handles CRLF, comments and arbitrary byte boundaries", async () => {
    const text = `: café 🐍\n\n${one}: heartbeat\n\n${two}${done}`.replaceAll(
      "\n",
      "\r\n",
    );
    await check(
      Array.from(encoder.encode(text), (byte) => Uint8Array.of(byte)),
      "done",
      [1, 2],
    );
  });

  test("discards replayed and already committed cursors", async () => {
    const { run, commits } = fixture([one + two + two + one + done]);
    expect(await run({ after: 1 })).toEqual({ reason: "done", cursor: 2 });
    expect(commits).toEqual([[2]]);
  });

  for (const reason of ["done", "expired", "resync"] as const) {
    test(`${reason} stops before subsequent frames`, async () => {
      await check([one + notice(reason, 1) + two], reason, [1]);
    });
  }

  test("EOF never commits an incomplete frame", async () => {
    await check([], "disconnected");
    await check([one, two.slice(0, -1)], "disconnected", [1]);
    await check([one, two, done.slice(0, -2)], "disconnected", [1, 2]);
  });

  test("rejects gaps, mismatched identity, sequence and version", async () => {
    for (const invalid of [
      frame(draft.events[2], 3),
      frame(second, 3),
      frame({ ...second, shiftId: recovery.status.shiftId }, 2),
      frame({ ...second, version: 2 }, 2),
      frame({ ...second, version: undefined }, 2),
      frame({ ...second, seq: "2" }, 2),
    ])
      await check([one + invalid + two], "resync", [1]);
  });

  test("requires exact event and notice lines", async () => {
    for (const invalid of [
      one.replace("data: {", 'data: {"seq":7,'),
      'event: done\ndata: {"cursor":0,"unrelated":true}\n\n',
      frame(first, "01"),
      frame(first, "+1"),
      one.replace("id: ", "id:"),
      one.replace("data: ", "data:"),
      `id: 1\n${one}`,
      `retry: 5\n${one}`,
      `event: message\n${one}`,
      "data: {}\n\n",
      "id: 1\ndata: {\n\n",
      notice("unknown", 0),
      "event: done\ndata: {}\n\n",
    ])
      await check([invalid + one], "resync");
  });

  test("rejects invalid or mismatched terminal cursors", async () => {
    for (const cursor of [
      0,
      2,
      -1,
      1.5,
      "1",
      null,
      Number.MAX_SAFE_INTEGER + 1,
    ])
      await check([one + notice("done", cursor)], "resync", [1]);
  });

  test("rejects invalid UTF-8 and frames over 64 KiB in bytes", async () => {
    await check(
      [one, ": ", Uint8Array.of(0xc3), Uint8Array.of(0x28), "\n\n"],
      "resync",
      [1],
    );
    await check([one, "id: 2\ndata: ", "é".repeat(32769)], "resync", [1]);
    await check(
      [one, two.replace("data: ", "data: " + " ".repeat(65536))],
      "resync",
      [1],
    );
  });
});

test("abort interrupts a stalled read, cancels and releases the reader", async () => {
  const { run, controller, commits } = fixture([]);
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>(
    {
      start(stream) {
        stream.enqueue(encoder.encode(one));
      },
      pull() {
        controller.abort();
        return new Promise<void>(() => {});
      },
      cancel() {
        cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  const request = async () =>
    new Response(body, { headers: { "Content-Type": "text/event-stream" } });
  expect(await run({ request })).toEqual({ reason: "aborted", cursor: 1 });
  expect(commits).toEqual([[1]]);
  expect(cancelled).toBeTrue();
  expect(body.locked).toBeFalse();
}, 1000);
