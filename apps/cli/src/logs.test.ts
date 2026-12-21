import { expect, test } from "bun:test";
import { recording } from "../../runner/src/report/recordings";
import { RunnerError } from "../../runner/src/rpc/protocol";
import { logs, type LogRequest } from "./logs";

const { status, events } = recording();
const id = status.shiftId;
const argv = ["logs", id];
const json = [...argv, "--json"];
const follow = [...json, "--follow"];
const failed = ["Nibbles · Runner operation failed"];
const hidden = "private transport diagnostics";
const active = {
  ...status,
  state: "running",
  ended: null,
  desired: "run",
  reason: null,
};
const through = (seq: number) => ({
  ...active,
  latest: events[seq - 1] ?? null,
});
type Reader = Parameters<typeof logs>[2];
const page: Reader = async (req) =>
  req.op === "status" ? status : events.slice(req.after, req.after + req.limit);

function capture(signal?: AbortSignal) {
  const out: string[] = [],
    err: string[] = [];
  return {
    out,
    err,
    io: {
      signal,
      out: (line: string) => out.push(line),
      progress: (line: string) => err.push(line),
    },
    json: () => out.map((line) => JSON.parse(line)),
  };
}

test("text logs carry the exact recovery gap, checkpoint and retry context", async () => {
  const { out, err, io } = capture();
  expect(await logs([...argv, "--after", "13"], io, page)).toBe(0);
  expect(err).toBeEmpty();
  expect(out).toHaveLength(events.length - 13);
  for (const value of [
    events[13].at,
    "1822ms",
    "Observation gap",
    "isWithinInterval",
    "UTC",
  ])
    expect(out[0]).toContain(value);
  for (const value of [
    "attempt 2",
    "0.scan",
    "investigator",
    "succeeded",
    "2377ms",
  ])
    expect(out[7]).toContain(value);
  expect(out[8]).toContain("checkpoint 3");
});

test("one-shot JSONL output pins the first observed cursor even when newer records already exist", async () => {
  const seen: LogRequest[] = [];
  const result = capture();
  const code = await logs(
    ["--json", ...argv, "--after", "10"],
    result.io,
    async (req, signal) => {
      seen.push(req);
      return req.op === "status" ? through(24) : page(req, signal);
    },
  );
  expect(code).toBe(0);
  expect(seen).toEqual([
    { op: "status", shiftId: id },
    { op: "events", shiftId: id, after: 10, limit: 14 },
  ]);
  expect(result.json()).toEqual(events.slice(10, 24));
  expect(result.err).toBeEmpty();
});

test("follow idles, backs off, resumes without duplicates and drains the terminal page", async () => {
  const snapshots = [
    through(13),
    ...Array(7).fill(through(13)),
    { ...through(14), state: "paused", desired: "pause" },
    { ...through(50), state: "draining", desired: "end" },
    status,
  ];
  const waits: number[] = [];
  const result = capture();
  const code = await logs(
    follow,
    result.io,
    async (req, signal) => {
      if (req.op === "status") return snapshots.shift();
      return page(req, signal);
    },
    async (ms) => {
      waits.push(ms);
    },
  );
  expect(code).toBe(0);
  expect(snapshots).toBeEmpty();
  expect(waits).toHaveLength(10);
  expect(Math.min(...waits)).toBeGreaterThanOrEqual(500);
  expect(Math.max(...waits)).toBeLessThanOrEqual(4000);
  expect(waits[7]).toBeGreaterThan(waits[0]);
  expect(waits.at(-1)).toBe(waits[0]);
  expect(result.json()).toEqual(events);
  expect(result.err).toBeEmpty();
});

test("following from an idle boundary can identify its retransmission", async () => {
  for (const conflict of [false, true]) {
    const result = capture();
    const snapshots = [through(50), status];
    const boundary = conflict
      ? { ...events[49], message: "Changed status" }
      : events[49];
    const code = await logs(
      [...follow, "--after", "50"],
      result.io,
      async (req) => {
        if (req.op === "status") return snapshots.shift();
        return req.after === 50 ? [boundary, events[50]] : [events[51]];
      },
      async () => {},
    );
    expect(code).toBe(conflict ? 1 : 0);
    expect(result.json()).toEqual(conflict ? [] : events.slice(50));
    expect(result.err).toEqual(conflict ? failed : []);
  }
});

test("a retransmitted boundary and duplicate rows are printed once", async () => {
  const result = capture();
  const code = await logs(json, result.io, async (req) => {
    if (req.op === "status") return status;
    if (req.after === 0) return events.slice(0, 30);
    if (req.after === 30)
      return [
        events[28],
        events[29],
        events[30],
        events[30],
        ...events.slice(31),
      ];
    throw Error(hidden);
  });
  expect(code).toBe(0);
  expect(result.json()).toEqual(events);
});

test("gap, duplicate conflict, foreign, malformed or inconsistent pages fail before printing the bad page", async () => {
  for (const bad of [
    [],
    [events[1]],
    [events[0], events[2]],
    [events[0], { ...events[0], message: "changed" }],
    [{ ...events[0], shiftId: crypto.randomUUID() }],
    [{ ...events[0], message: hidden + "\n" }],
    [...events.slice(0, -1), { ...events.at(-1)!, message: "another event" }],
    [...events, { ...events[0], seq: events.length + 1 }],
  ]) {
    const result = capture();
    expect(
      await logs(json, result.io, async (req) =>
        req.op === "status" ? status : bad,
      ),
    ).toBe(1);
    expect(result.err).toEqual(failed);
    expect(result.out).toBeEmpty();
  }
});

test("unknown flags, duplicate flags and unsafe cursors fail without a read", async () => {
  let calls = 0;
  for (const args of [
    [],
    ["report", id],
    ["logs"],
    ["logs", "no-id"],
    [...argv, "--live"],
    [...json, "--json"],
    [...follow, "--follow"],
    [...argv, "--after"],
    [...argv, "--after", "0", "--after", "3"],
    ...["-1", "1.0", "1e2", "01", "+3", "9007199254740992"].map((value) => [
      ...argv,
      "--after",
      value,
    ]),
  ]) {
    const result = capture();
    expect(await logs(args, result.io, async () => ++calls)).toBe(1);
    expect(result.out).toBeEmpty();
    expect(result.err).toEqual(["Nibbles · Invalid runner request"]);
  }
  expect(calls).toBe(0);
});

test("never mix errors with the validated JSONL prefix on a later page failure", async () => {
  const all = Array.from({ length: 305 }, (_, index) => ({
    ...events[index % events.length],
    seq: index + 1,
  }));
  const requests: LogRequest[] = [];
  const result = capture();
  const code = await logs(json, result.io, async (req) => {
    requests.push(req);
    if (req.op === "status") return { ...status, latest: all.at(-1) };
    if (req.after === 0) return all.slice(0, req.limit);
    throw Error(hidden);
  });
  expect(code).toBe(1);
  expect(requests.slice(1)).toEqual([
    { op: "events", shiftId: id, after: 0, limit: 300 },
    { op: "events", shiftId: id, after: 300, limit: 5 },
  ]);
  expect(result.json()).toEqual(all.slice(0, 300));
  expect(result.err).toEqual(failed);
});

test("aborting a pending poll stops every follow operation", async () => {
  const control = new AbortController();
  const result = capture(control.signal);
  let calls = 0;
  const code = await logs(
    follow,
    result.io,
    async (req, signal) => {
      expect(signal).toBe(control.signal);
      calls++;
      return through(0);
    },
    async (_, signal) => {
      expect(signal).toBe(control.signal);
      control.abort(Error(hidden));
      return new Promise(() => {});
    },
  );
  expect(code).toBe(1);
  expect(calls).toBe(1);
  expect(result.out).toBeEmpty();
  expect(result.err).toEqual(["Nibbles · Operation aborted"]);
});

test("late or unavailable status reports only the public error", async () => {
  for (const bad of [
    null,
    { ...status, shiftId: crypto.randomUUID() },
    new RunnerError("unavailable"),
  ]) {
    const result = capture();
    const code = await logs(follow, result.io, async () => {
      if (bad instanceof RunnerError) {
        bad.message = hidden;
        throw bad;
      }
      return bad;
    });
    expect(code).toBe(1);
    expect(result.out).toBeEmpty();
    expect(result.err).toEqual(
      bad instanceof RunnerError ? ["Nibbles · Runner unavailable"] : failed,
    );
  }
});

test("follow rejects stale status cursors and replaced events without rewinding stdout", async () => {
  for (const latest of [events[3], { ...events[4], message: "changed" }]) {
    const snapshots = [through(5), { ...status, latest }];
    const result = capture();
    const code = await logs(
      follow,
      result.io,
      async (req, signal) =>
        req.op === "status" ? snapshots.shift() : page(req, signal),
      async () => {},
    );
    expect(code).toBe(1);
    expect(result.json()).toEqual(events.slice(0, 5));
    expect(result.err).toEqual(failed);
  }
});

test("a terminal status drains every final page after an idle cursor", async () => {
  const all = Array.from({ length: 612 }, (_, i) => ({
    ...events[i % events.length],
    seq: i + 1,
  }));
  const snapshots = [
    through(10),
    { ...status, state: "partial", latest: all.at(-1) },
  ];
  const result = capture();
  const sizes: number[] = [];
  const code = await logs(
    [...follow, "--after", "10"],
    result.io,
    async (req) => {
      if (req.op === "status") return snapshots.shift();
      sizes.push(req.limit);
      return all.slice(req.after, req.after + req.limit);
    },
    async () => {},
  );
  expect(code).toBe(0);
  expect(sizes).toEqual([300, 300, 2]);
  expect(result.json()).toEqual(all.slice(10));
  expect(result.err).toBeEmpty();
});

test("the native poll delay is cancellable even if the runner has no events", async () => {
  const control = new AbortController();
  const result = capture(control.signal);
  let calls = 0;
  const code = await logs(follow, result.io, async () => {
    if (++calls !== 1) throw Error(hidden);
    setTimeout(() => control.abort(Error(hidden)), 0);
    return through(0);
  });
  expect(code).toBe(1);
  expect(calls).toBe(1);
  expect(result.out).toBeEmpty();
  expect(result.err).toEqual(["Nibbles · Operation aborted"]);
});

test("abort from an output callback stops an already fetched page immediately", async () => {
  const control = new AbortController();
  const result = capture(control.signal);
  const code = await logs(
    json,
    {
      ...result.io,
      out(line) {
        result.out.push(line);
        control.abort(Error(hidden));
      },
    },
    page,
  );
  expect(code).toBe(1);
  expect(result.json()).toEqual(events.slice(0, 1));
  expect(result.err).toEqual(["Nibbles · Operation aborted"]);
});

test("an expired cursor above the restored history fails immediately in both modes", async () => {
  for (const [args, snapshot] of [
    [json, status],
    [follow, status],
    [follow, through(10)],
    [follow, through(0)],
  ] as const) {
    const result = capture();
    let waits = 0,
      reads = 0;
    const code = await logs(
      [...args, "--after", "53"],
      result.io,
      async () => {
        if (++reads > 1) throw Error(hidden);
        return snapshot;
      },
      async () => {
        waits++;
      },
    );
    expect(code).toBe(1);
    expect(reads).toBe(1);
    expect(waits).toBe(0);
    expect(result.out).toBeEmpty();
    expect(result.err).toEqual(failed);
  }
  const tail = capture();
  expect(await logs([...follow, "--after", "52"], tail.io, page)).toBe(0);
  expect(tail.err).toBeEmpty();
  expect(tail.out).toBeEmpty();
});
