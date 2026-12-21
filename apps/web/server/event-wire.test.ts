import { expect, test } from "bun:test";
import { encodePage, eventCursor, notice } from "./event-wire";
import { recording, shiftId } from "./fixtures/recording";

const endpoint = "http://127.0.0.1:3757/v1/shifts/" + shiftId + "/events";
function request(query = "", last?: string) {
  const headers = new Headers();
  if (last !== undefined) headers.append("Last-Event-ID", last);
  return new Request(endpoint + query, { headers });
}

test("a reconnect resumes from the browser's last event ID", () => {
  expect(eventCursor(request())).toBe(0);
  expect(eventCursor(request("?after=19"))).toBe(19);
  expect(eventCursor(request("?after=19", "27"))).toBe(27);
  expect(eventCursor(request("", "0"))).toBe(0);
  expect(eventCursor(request("?after=9007199254740991"))).toBe(
    Number.MAX_SAFE_INTEGER,
  );
});

test("invalid and ambiguous resume positions are rejected before replay", () => {
  for (const value of [
    "",
    "-1",
    "1.5",
    "+1",
    "01",
    "1e3",
    "1, 2",
    "x",
    "9007199254740992",
  ]) {
    expect(
      eventCursor(request("?after=" + encodeURIComponent(value), "3")),
    ).toBeUndefined();
    expect(eventCursor(request("?after=1", value))).toBeUndefined();
  }
  for (const query of [
    "?code=x",
    "?after=1&after=1",
    "?after=2&extra=1",
    "?after=%201",
  ]) {
    expect(eventCursor(request(query))).toBeUndefined();
  }
  const duplicate = request("", "5");
  duplicate.headers.append("Last-Event-ID", "6");
  expect(eventCursor(duplicate)).toBeUndefined();
  expect(
    eventCursor(new Request(endpoint, { method: "POST" })),
  ).toBeUndefined();
});

const decode = (chunk: Uint8Array) => new TextDecoder().decode(chunk);

test("recorded events preserve their committed IDs, order and JSON after deduplication", () => {
  const [one, two, three] = recording;
  const page = encodePage(shiftId, 1, 4, [one, two, two, three]);
  expect(page?.cursor).toBe(3);
  expect(decode(page!.chunk)).toBe(
    "id: 2\ndata: " +
      JSON.stringify(two) +
      "\n\nid: 3\ndata: " +
      JSON.stringify(three) +
      "\n\n",
  );
  const largest = encodePage(shiftId, 0, 32, recording.slice(0, 32));
  expect(largest?.cursor).toBe(32);
  expect(largest!.chunk.byteLength).toBeLessThanOrEqual(65_536);
});

test("a malformed page emits no prefix or untrusted diagnostic", () => {
  const [one, two, three] = recording;
  for (const rows of [
    [],
    [one, three],
    [one, { ...two, shiftId: crypto.randomUUID() }],
    [one, { ...two, message: "inside\n\nid: 300" }],
    [one, { ...two, seq: 1.5 }],
    [one, { ...two, extra: "private" }],
    recording.slice(0, 33),
  ]) {
    expect(encodePage(shiftId, 0, 32, rows)).toBeUndefined();
  }
  const precise = {
    ...one,
    at: "2026-12-21T11:06:14." + "1".repeat(65_536) + "Z",
  };
  expect(encodePage(shiftId, 0, 1, [precise])).toBeUndefined();
  expect(encodePage(shiftId, 2, 1, [two])).toBeUndefined();
  expect(encodePage(shiftId, 0, 1, [one, two])).toBeUndefined();
  expect(encodePage(shiftId, 0, 33, recording.slice(0, 33))).toBeUndefined();
});

test("stream notices leave the last committed event ID intact", () => {
  for (const kind of ["resync", "done", "expired"] as const) {
    expect(decode(notice(kind, 4))).toBe(
      "event: " + kind + '\ndata: {"cursor":4}\n\n',
    );
  }
});

test("a conflicting duplicate invalidates the whole page, including overlap before the cursor", () => {
  const [one, two, three] = recording;
  const conflict = { ...one, message: "Other text" };
  expect(
    encodePage(shiftId, 0, 3, [one, conflict, two])?.cursor,
  ).toBeUndefined();
  expect(
    encodePage(shiftId, 0, 4, [one, two, conflict, three])?.cursor,
  ).toBeUndefined();
  expect(
    encodePage(shiftId, 1, 3, [one, conflict, two])?.cursor,
  ).toBeUndefined();
  const nested = { ...two, usage: { inputTokens: 1, totalTokens: 3 } };
  expect(
    encodePage(shiftId, 1, 3, [
      nested,
      { ...nested, usage: { inputTokens: 2, totalTokens: 3 } },
      three,
    ])?.cursor,
  ).toBeUndefined();
});

test("identical overlap survives nonadjacent repeats and property reordering", () => {
  const [one, two, three] = recording;
  const { message, ...rest } = one;
  const copy = { message, ...rest };
  const nested = { ...two, usage: { inputTokens: 1, totalTokens: 3 } };
  const rows = Object.freeze([
    Object.freeze({ ...one }),
    Object.freeze(nested),
    copy,
    { ...nested, usage: { totalTokens: 3, inputTokens: 1 } },
    three,
  ]);
  const page = encodePage(shiftId, 1, 5, rows);
  expect(page?.cursor).toBe(3);
  expect(decode(page!.chunk).match(/^id: \d+$/gm)).toEqual(["id: 2", "id: 3"]);
});
