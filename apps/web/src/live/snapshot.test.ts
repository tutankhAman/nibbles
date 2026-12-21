import { expect, test } from "bun:test";
import { readSnapshot, readWindow, type Feed } from "./snapshot";
import { recording } from "../../../runner/src/report/recordings";
import { projectReport } from "../../../runner/src/report";

const { status, events, input } = recording("recovery");
const { report } = projectReport(input);
const id = status.shiftId;
const signal = new AbortController().signal;

function feed(overrides: Partial<Feed> = {}): Feed {
  return {
    status: async () => status,
    report: async () => report,
    events: async (_, after, limit) => events.slice(after, after + limit),
    ...overrides,
  };
}

test("reads a consistent snapshot, resolving the latest shift first", async () => {
  const calls: string[] = [];
  const source = feed({
    status: async (key, s) => {
      expect(key).toBeUndefined();
      expect(s).toBe(signal);
      calls.push("status");
      return status;
    },
    report: async (key, s) => {
      expect(key).toBe(id);
      expect(s).toBe(signal);
      calls.push("report");
      return report;
    },
  });
  expect(await readSnapshot(source, undefined, signal)).toEqual({
    status,
    report,
    events,
  });
  expect(calls).toEqual(["status", "report"]);
});

test("only a missing latest shift returns null", async () => {
  const source = feed({ status: async () => null });
  expect(await readSnapshot(source, undefined, signal)).toBeNull();
  await expect(readSnapshot(source, id, signal)).rejects.toThrow();
});

for (const field of ["cursor", "revision"] as const) {
  test(`restarts the entire snapshot on ${field} drift`, async () => {
    const calls: string[] = [];
    let reads = 0;
    const source = feed({
      status: async (key) => {
        expect(key).toBe(id);
        calls.push("status");
        return status;
      },
      report: async (key) => {
        expect(key).toBe(id);
        calls.push("report");
        return ++reads === 1
          ? { ...report, [field]: report[field] + 1 }
          : report;
      },
    });
    expect(await readSnapshot(source, id, signal)).toEqual({
      status,
      report,
      events,
    });
    expect(calls).toEqual(["status", "report", "status", "report"]);
  });

  test(`bounds retries on persistent ${field} drift`, async () => {
    let attempts = 0;
    const source = feed({
      status: async () => {
        attempts++;
        return status;
      },
      report: async () => ({ ...report, [field]: report[field] + 1 }),
    });
    await expect(readSnapshot(source, id, signal)).rejects.toThrow();
    expect(attempts).toBe(3);
  });
}

test("rejects a foreign status or report for a requested shift", async () => {
  await expect(
    readSnapshot(
      feed({ status: async () => ({ ...status, shiftId: "foreign" }) }),
      id,
      signal,
    ),
  ).rejects.toThrow();
  await expect(
    readSnapshot(
      feed({ report: async () => ({ ...report, shiftId: "foreign" }) }),
      id,
      signal,
    ),
  ).rejects.toThrow();
});

test("rejects a substituted last event even with the expected sequence", async () => {
  const swapped = { ...events[50]!, seq: 52 };
  const source = feed({
    events: async () => [...events.slice(0, 51), swapped],
  });
  await expect(readSnapshot(source, id, signal)).rejects.toThrow();
});

test("empty windows do not fetch events", async () => {
  const source = feed({
    events: async () => {
      throw new Error("unexpected fetch");
    },
  });
  expect(await readWindow(source, id, 0, signal)).toEqual([]);
});

test("reads a small window from the beginning", async () => {
  expect(await readWindow(feed(), id, 4, signal)).toEqual(events.slice(0, 4));
});

test("requests only the trailing window and continues after short pages", async () => {
  const calls: number[][] = [];
  const source = feed({
    events: async (key, after, limit, s) => {
      expect(key).toBe(id);
      expect(s).toBe(signal);
      expect(after).toBeGreaterThanOrEqual(45);
      expect(limit).toBeGreaterThan(0);
      expect(after + limit).toBeLessThanOrEqual(52);
      calls.push([after, limit]);
      return events.slice(after, after + Math.min(limit, 3));
    },
  });
  expect(await readWindow(source, id, 52, signal, 7)).toEqual(events.slice(45));
  expect(calls.map(([after]) => after)).toEqual([45, 48, 51]);
});

test("rejects empty, discontinuous, foreign and overlong pages", async () => {
  const pages = [
    [],
    [events[0]!, events[2]!],
    [{ ...events[0]!, shiftId: "foreign" }],
    events.slice(0, 5),
  ];
  for (const page of pages) {
    await expect(
      readWindow(feed({ events: async () => page }), id, 4, signal),
    ).rejects.toThrow();
  }
});

test("stops paging when aborted", async () => {
  const controller = new AbortController();
  let calls = 0;
  const source = feed({
    events: async (_, after, __, s) => {
      expect(s).toBe(controller.signal);
      calls++;
      controller.abort();
      return events.slice(after, after + 1);
    },
  });
  await expect(readWindow(source, id, 52, controller.signal)).rejects.toThrow();
  expect(calls).toBe(1);
});

function liveLog(cursor: number, pageSize = 300) {
  const rows = Array.from({ length: cursor }, (_, i) => ({
    ...events[i % events.length]!,
    seq: i + 1,
  }));
  const calls: number[][] = [];
  const source = feed({
    status: async () => ({
      ...status,
      state: "running",
      ended: null,
      latest: rows.at(-1)!,
    }),
    report: async () => ({ ...report, state: "running", ended: null, cursor }),
    events: async (_, after, limit) => {
      calls.push([after, limit]);
      return rows.slice(after, after + Math.min(pageSize, limit));
    },
  });
  return { rows, source, calls };
}

test("rapid live updates read only the overlap and new rows across short pages", async () => {
  const prior = await readSnapshot(liveLog(307).source, id, signal);
  const { source, rows, calls } = liveLog(319, 5);
  const next = await readSnapshot(source, id, signal, prior);
  expect(calls).toEqual([
    [306, 13],
    [311, 8],
    [316, 3],
  ]);
  expect(next?.events).toEqual(rows.slice(-300));
  expect(prior?.events.at(-1)?.seq).toBe(307);
  expect(prior?.events[0]?.seq).toBe(8);
});

test("a replaced overlap discards the old prefix before exposing a new window", async () => {
  const prior = await readSnapshot(liveLog(307).source, id, signal);
  const { source, rows, calls } = liveLog(308);
  rows[305]!.message = "Replaced history";
  rows[306]!.message = "Replaced boundary";
  const next = await readSnapshot(source, id, signal, prior);
  expect(calls).toEqual([
    [306, 2],
    [8, 300],
  ]);
  expect(next?.events).toEqual(rows.slice(-300));
});

test("an old cursor, skipped window or changed generation forces a full page", async () => {
  const prior = (await readSnapshot(liveLog(307).source, id, signal))!;
  for (const cursor of [298, 607, 308]) {
    const { source, rows, calls } = liveLog(cursor);
    rows[240]!.message = "New history";
    const previous =
      cursor === 308
        ? {
            ...prior,
            status: { ...prior.status, epoch: prior.status.epoch + 1 },
          }
        : prior;
    const next = await readSnapshot(source, id, signal, previous);
    expect(calls).toEqual([[Math.max(0, cursor - 300), Math.min(cursor, 300)]]);
    expect(next?.events).toEqual(rows.slice(-300));
  }
});

test("stale status skips the tail read until the report cursor matches", async () => {
  const prior = (await readSnapshot(liveLog(307).source, id, signal))!;
  const { source, rows, calls } = liveLog(312);
  const current = source.status;
  let attempts = 0;
  source.status = async (...args) =>
    ++attempts === 1 ? prior.status : current(...args);
  const next = await readSnapshot(source, id, signal, prior);
  expect(attempts).toBe(2);
  expect(calls).toEqual([[306, 6]]);
  expect(next?.events).toEqual(rows.slice(-300));
});

test("foreign or incomplete cached rows cannot enter a new live window", async () => {
  const prior = (await readSnapshot(liveLog(307).source, id, signal))!;
  const changed = { ...prior.status.latest!, message: "Different last event" };
  for (const previous of [
    { ...prior, status: { ...prior.status, shiftId: "foreign" } },
    { ...prior, status: { ...prior.status, latest: changed } },
    { ...prior, events: prior.events.slice(-5) },
    {
      ...prior,
      events: prior.events.with(104, {
        ...prior.events[104]!,
        shiftId: "foreign",
      }),
    },
  ]) {
    const { source, rows, calls } = liveLog(308);
    const next = await readSnapshot(source, id, signal, previous);
    expect(calls).toEqual([[8, 300]]);
    expect(next?.events).toEqual(rows.slice(-300));
  }
});
