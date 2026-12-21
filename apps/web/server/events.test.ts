import { expect, test } from "bun:test";
import { reply, RunnerError } from "../../runner/src/rpc/protocol";
import { EventStreams, type EventReader } from "./events";
import { recording, shiftId } from "./fixtures/recording";

function request(
  after = 0,
  headers: Record<string, string> = {},
  signal?: AbortSignal,
) {
  const url = "http://127.0.0.1:3757/v1/shifts/" + shiftId + "/events?after=";
  return new Request(url + after, { headers, signal });
}
const live = () => true;

function snapshot(count = recording.length, ended: number | null = 1) {
  return { shiftId, latest: recording[count - 1] ?? null, ended };
}

function playback(overrides: Partial<EventReader> = {}): EventReader {
  return {
    status: async () => snapshot(),
    events: async (after, limit) => recording.slice(after, after + limit),
    ...overrides,
  };
}

const reader = (response: Response) => response.body!.getReader();
async function next(stream: ReturnType<typeof reader>) {
  const result = await stream.read();
  return result.done ? null : new TextDecoder().decode(result.value);
}
const connected = ": connected\n\n";
const done = (cursor: number) =>
  'event: done\ndata: {"cursor":' + cursor + "}\n\n";

test("browser replay recovers a recorded shift in bounded pages from Last-Event-ID", async () => {
  const calls: number[][] = [];
  const source = playback({
    async events(after, limit) {
      calls.push([after, limit]);
      return recording.slice(after, after + limit);
    },
  });
  const response = new EventStreams().response(
    request(1, { "last-event-id": "2" }),
    shiftId,
    source,
    live,
  );
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toStartWith("text/event-stream");
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  const text = await response.text();
  expect(text.startsWith(connected)).toBeTrue();
  expect(text.endsWith(done(63))).toBeTrue();
  expect(
    text
      .split("\n")
      .filter((s) => s.startsWith('data: {"version"'))
      .map((s) => JSON.parse(s.slice(6))),
  ).toEqual(recording.slice(2));
  expect(calls).toEqual([
    [2, 32],
    [34, 29],
  ]);
});

test("wait for committed events and deliver the final page before closing", async () => {
  let polls = 0;
  const source = playback({
    status: async () => (++polls < 3 ? snapshot(0, null) : snapshot(2)),
  });
  const stream = reader(
    new EventStreams({ pollMs: 1 }).response(request(), shiftId, source, live),
  );
  expect(await next(stream)).toBe(connected);
  expect(await next(stream)).toContain("id: 2\n");
  expect(await next(stream)).toBe(done(2));
  expect(await next(stream)).toBeNull();
  expect(polls).toBeGreaterThanOrEqual(3);
});

test("invalid, expired, foreign or discontinuous history requests an explicit resnapshot", async () => {
  const streams = new EventStreams();
  for (const source of [
    playback({ status: async () => null }),
    playback({ status: async () => ({ ...snapshot(), ended: Number.NaN }) }),
    playback({
      status: async () => ({
        ...snapshot(),
        latest: { ...recording[3], shiftId: crypto.randomUUID() },
      }),
    }),
    playback({ status: async () => snapshot(1) }),
    playback({
      status: async () => ({ ...snapshot(), shiftId: crypto.randomUUID() }),
    }),
    playback({
      status: async () => ({
        ...snapshot(),
        latest: { ...recording[2], seq: 303 },
      }),
    }),
    playback({
      status: async () => ({
        ...snapshot(),
        latest: { ...recording[2], seq: 3.5 },
      }),
    }),
    playback({ events: async () => [] }),
    playback({ events: async () => [recording[2], recording[4]] }),
    playback({
      events: async () => [{ ...recording[2], message: "private token" }],
    }),
  ]) {
    const response = streams.response(request(2), shiftId, source, live);
    expect(await response.text()).toBe(
      connected + 'event: resync\ndata: {"cursor":2}\n\n',
    );
  }
});

test("an unavailable reader closes without advancing the cursor or leaking its error", async () => {
  const unavailable = async (): Promise<never> => {
    throw Error("private");
  };
  for (const source of [
    playback({ status: unavailable }),
    playback({ events: unavailable }),
  ]) {
    const response = new EventStreams().response(
      request(),
      shiftId,
      source,
      live,
    );
    expect(await response.text()).toBe(connected);
  }
});

test("reject invalid or unauthenticated reads before allocating a slot", async () => {
  const streams = new EventStreams({ capacity: 1 });
  const source = playback();
  const get = (req: Request, id = shiftId, active = live) =>
    streams.response(req, id, source, active);
  expect(get(request(-1)).status).toBe(400);
  expect(get(request(), "not-a-shift").status).toBe(400);
  expect(get(request(), shiftId, () => false).status).toBe(401);
  expect(get(request(0, {}, AbortSignal.abort())).status).toBe(400);
  const open = get(request());
  expect(open.status).toBe(200);
  expect(get(request()).status).toBe(429);
  await open.body!.cancel();
  expect(await get(request(63)).text()).toBe(connected + done(63));
});

test.each(["status", "events"] as const)(
  "a session revoked during %s cannot receive more proof",
  async (step) => {
    let current = true;
    const source = playback({
      async status() {
        if (step === "status") current = false;
        return snapshot();
      },
      async events(after, limit) {
        current = false;
        return recording.slice(after, after + limit);
      },
    });
    const response = new EventStreams().response(
      request(1),
      shiftId,
      source,
      () => current,
    );
    expect(await response.text()).toBe(
      connected + 'event: expired\ndata: {"cursor":1}\n\n',
    );
  },
);

test.each(["cancel", "abort"] as const)(
  "client %s aborts outstanding reads and releases exactly one slot",
  async (mode) => {
    const streams = new EventStreams({ capacity: 1 });
    const parent = new AbortController();
    const waiting = Promise.withResolvers<AbortSignal>();
    const release = Promise.withResolvers<ReturnType<typeof snapshot>>();
    const source = playback({
      status: async (signal) => {
        waiting.resolve(signal);
        return release.promise;
      },
    });
    const stream = reader(
      streams.response(request(0, {}, parent.signal), shiftId, source, live),
    );
    expect(await next(stream)).toBe(connected);
    const pending = next(stream);
    const signal = await waiting.promise;
    expect(signal.aborted).toBeFalse();
    if (mode === "cancel") await stream.cancel();
    else parent.abort("private");
    expect(signal.aborted).toBeTrue();
    const second = streams.response(request(), shiftId, source, live);
    expect(second.status).toBe(200);
    release.resolve(snapshot());
    expect(await pending).toBeNull();
    expect(await next(stream)).toBeNull();
    expect(streams.response(request(), shiftId, source, live).status).toBe(429);
    await second.body!.cancel();
  },
);

test("a slow client cannot pull more pages or occupy a slot indefinitely", async () => {
  const streams = new EventStreams({ capacity: 1, idleMs: 30 });
  let reads = 0;
  const source = playback({
    async events(after, limit) {
      reads++;
      return recording.slice(after, after + limit);
    },
  });
  const stream = reader(streams.response(request(), shiftId, source, live));
  expect(await next(stream)).toBe(connected);
  expect(await next(stream)).toContain("id: 32\n");
  expect(reads).toBe(1);
  await stream.closed;
  expect(reads).toBe(1);
  expect(await next(stream)).toBeNull();
  expect(
    await streams.response(request(63), shiftId, source, live).text(),
  ).toBe(connected + done(63));
});

test("keepalives while idle are independent of committed event IDs", async () => {
  const streams = new EventStreams({ keepaliveMs: 4, pollMs: 1 });
  const stream = reader(
    streams.response(
      request(2),
      shiftId,
      playback({ status: async () => snapshot(2, null) }),
      live,
    ),
  );
  expect(await next(stream)).toBe(connected);
  expect(await next(stream)).toBe(": keepalive\n\n");
  await stream.cancel();
});

test("a wedged page read is aborted and cannot resume after the idle limit", async () => {
  const streams = new EventStreams({ capacity: 1, idleMs: 30 });
  const interrupted = Promise.withResolvers<void>();
  const source = playback({
    async events(_after, _limit, signal) {
      signal.addEventListener("abort", () => interrupted.resolve(), {
        once: true,
      });
      await interrupted.promise;
      return recording.slice(0, 1);
    },
  });
  const response = streams.response(request(), shiftId, source, live);
  expect(await response.text()).toBe(connected);
  await interrupted.promise;
  expect(
    await streams.response(request(63), shiftId, source, live).text(),
  ).toBe(connected + done(63));
});

test("a reconnect after interruption reads only the missing suffix", async () => {
  const streams = new EventStreams({ capacity: 1 });
  const first = reader(streams.response(request(), shiftId, playback(), live));
  await next(first);
  const page = await next(first);
  expect(page).toContain("id: 32\n");
  await first.cancel();
  const replay = streams.response(
    request(0, { "last-event-id": "32" }),
    shiftId,
    playback(),
    live,
  );
  const text = await replay.text();
  expect(text.startsWith(connected + "id: 33\n")).toBeTrue();
  expect(text.endsWith(done(recording.length))).toBeTrue();
});

test("a discontinuous page rejected by the RPC validator requests a fresh snapshot", async () => {
  const streams = new EventStreams({ capacity: 1 });
  const source = playback({
    async events(after, limit) {
      const rows = [recording[after], recording[after + 2]];
      reply({ op: "events", shiftId, after, limit }, rows);
      return rows;
    },
  });
  const result = streams.response(request(2), shiftId, source, live);
  expect(await result.text()).toBe(
    connected + 'event: resync\ndata: {"cursor":2}\n\n',
  );
  expect(
    await streams.response(request(63), shiftId, playback(), live).text(),
  ).toBe(connected + done(63));
});

test("reader validation errors trigger a resync while transport outages only reconnect", async () => {
  for (const code of ["failed", "invalid", "unavailable"] as const) {
    const reject = async (): Promise<never> => {
      throw new RunnerError(code);
    };
    for (const source of [
      playback({ status: reject }),
      playback({ events: reject }),
    ]) {
      const result = new EventStreams().response(
        request(2),
        shiftId,
        source,
        live,
      );
      const expected =
        code === "unavailable" ? "" : 'event: resync\ndata: {"cursor":2}\n\n';
      expect(await result.text()).toBe(connected + expected);
    }
  }
});

test("a revoked reader cannot request a new snapshot after a failed page", async () => {
  let active = true;
  const source = playback({
    async events() {
      active = false;
      throw new RunnerError("failed");
    },
  });
  const result = new EventStreams().response(
    request(2),
    shiftId,
    source,
    () => active,
  );
  expect(await result.text()).toBe(
    connected + 'event: expired\ndata: {"cursor":2}\n\n',
  );
});

test.each([32, 48])(
  "a latest sequence falling from 63 to %i resyncs at the last delivered event",
  async (count) => {
    let poll = 0;
    const source = playback({
      status: async () => (++poll === 1 ? snapshot(63, null) : snapshot(count)),
    });
    const stream = reader(
      new EventStreams().response(request(), shiftId, source, live),
    );
    expect(await next(stream)).toBe(connected);
    expect(await next(stream)).toContain("id: 32\n");
    const notice = await next(stream);
    expect(notice?.split("\n")[0]).toBe("event: resync");
    expect(notice).toBe('event: resync\ndata: {"cursor":32}\n\n');
    expect(await next(stream)).toBeNull();
  },
);

test("remember a rising committed sequence before later regression", async () => {
  const snapshots = [snapshot(1, null), snapshot(63, null), snapshot(33)];
  const source = playback({ status: async () => snapshots.shift() ?? null });
  const stream = reader(
    new EventStreams().response(request(), shiftId, source, live),
  );
  expect(await next(stream)).toBe(connected);
  expect(await next(stream)).toContain("id: 1\n");
  expect(await next(stream)).toContain("id: 33\n");
  expect(await next(stream)).toBe('event: resync\ndata: {"cursor":33}\n\n');
  expect(await next(stream)).toBeNull();
});

const resync = (cursor: number) =>
  'event: resync\ndata: {"cursor":' + cursor + "}\n\n";

test("an event that disagrees with the status snapshot cannot be sent or marked done", async () => {
  const status = Object.freeze(snapshot(1));
  const source = playback({
    status: async () => status,
    events: async () => [{ ...recording[0], message: "Other text" }],
  });
  const output = await new EventStreams()
    .response(request(), shiftId, source, live)
    .text();
  expect(output).toBe(connected + resync(0));
});

test("the latest event cannot be replaced after delivery at the same sequence", async () => {
  let calls = 0;
  const source = playback({
    status: async () =>
      ++calls === 1
        ? snapshot(1, null)
        : {
            ...snapshot(1),
            latest: { ...recording[0], message: "Other text" },
          },
  });
  const stream = reader(
    new EventStreams().response(request(), shiftId, source, live),
  );
  expect(await next(stream)).toBe(connected);
  expect(await next(stream)).toContain("id: 1\n");
  expect(await next(stream)).toBe(resync(1));
  expect(await next(stream)).toBeNull();
});

test("a newer snapshot cannot replace an earlier advertised row mid-replay", async () => {
  let polls = 0;
  const source = playback({
    status: async () => (++polls === 1 ? snapshot(33, null) : snapshot(34)),
    events: async (after, limit) =>
      recording
        .slice(after, after + limit)
        .map((row) =>
          row.seq === 33 ? { ...row, message: "Other text" } : row,
        ),
  });
  const stream = reader(
    new EventStreams().response(request(), shiftId, source, live),
  );
  expect(await next(stream)).toBe(connected);
  expect(await next(stream)).toContain("id: 32\n");
  expect(await next(stream)).toBe(resync(32));
  expect(await next(stream)).toBeNull();
});

test.each([true, false])(
  "replay across page boundaries checks overlap, conflicting %s",
  async (conflicting) => {
    const [one, two, three, four] = recording;
    const overlap = conflicting
      ? { ...two, usage: { inputTokens: 9 } }
      : { ...two };
    const source = playback({
      status: async () => snapshot(4),
      events: async (after) =>
        after === 0 ? [one, two] : after === 2 ? [overlap, three] : [four],
    });
    const stream = reader(
      new EventStreams().response(request(), shiftId, source, live),
    );
    expect(await next(stream)).toBe(connected);
    expect(await next(stream)).toContain("id: 2\n");
    if (conflicting) expect(await next(stream)).toBe(resync(2));
    else {
      const page = await next(stream);
      expect(page).toStartWith("id: 3\n");
      expect(await next(stream)).toContain("id: 4\n");
      expect(await next(stream)).toBe(done(4));
    }
    expect(await next(stream)).toBeNull();
  },
);

test("a latest row must pass timeline validation before acknowledging a resumed cursor", async () => {
  const source = playback({
    status: async () => ({
      ...snapshot(2),
      latest: { ...recording[1], message: "bad\nrow" },
    }),
  });
  expect(
    await new EventStreams().response(request(2), shiftId, source, live).text(),
  ).toBe(connected + resync(2));
});
