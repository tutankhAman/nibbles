import { digest } from "../../../packages/contracts/src/identity";
import {
  timeline,
  type TimelineEvent,
} from "../../../packages/contracts/src/timeline";
import { RunnerError } from "../../runner/src/rpc/protocol";
import {
  encodePage,
  eventCursor,
  notice,
  pageSize,
  wireEvent,
} from "./event-wire";

export type EventReader = {
  status(signal: AbortSignal): Promise<{
    readonly shiftId: string;
    readonly latest: Readonly<TimelineEvent> | null;
    readonly ended: number | null;
  } | null>;
  events(
    after: number,
    limit: number,
    signal: AbortSignal,
  ): Promise<readonly TimelineEvent[]>;
};

type Options = {
  pollMs?: number;
  idleMs?: number;
  keepaliveMs?: number;
  capacity?: number;
};

type Status = Awaited<ReturnType<EventReader["status"]>>;
type Controller = ReadableStreamDefaultController<Uint8Array>;

const encoder = new TextEncoder();
const maxBacklog = 300;

function rememberLatest(
  status: Status,
  shiftId: string,
  cursor: number,
  expectedDigests: Map<number, string>,
) {
  if (
    !status ||
    status.shiftId !== shiftId ||
    (status.ended !== null &&
      (!Number.isSafeInteger(status.ended) || status.ended < 0))
  )
    return undefined;

  if (status.latest === null) return cursor === 0 ? 0 : undefined;
  const event = wireEvent(shiftId, status.latest);
  if (event === undefined) return undefined;

  const { seq, json } = event;
  if (seq < cursor || seq - cursor > maxBacklog) return undefined;

  const hash = digest(json);
  const known = expectedDigests.get(seq);
  if (known !== undefined && known !== hash) return undefined;
  expectedDigests.set(seq, hash);
  return seq;
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(finish, ms);
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    }
    signal.addEventListener("abort", finish, { once: true });
  });
}

export class EventStreams {
  private readonly options: Required<Options>;
  private count = 0;

  constructor({
    pollMs = 100,
    idleMs = 15_000,
    keepaliveMs = 5_000,
    capacity = 8,
  }: Options = {}) {
    this.options = { pollMs, idleMs, keepaliveMs, capacity };
  }

  response(
    request: Request,
    shiftId: string,
    reader: EventReader,
    active: () => boolean,
  ): Response {
    const after = eventCursor(request);
    if (
      after === undefined ||
      !timeline.shape.shiftId.safeParse(shiftId).success ||
      request.signal.aborted
    )
      return new Response(null, { status: 400 });
    if (!active()) return new Response(null, { status: 401 });

    const { pollMs, idleMs, keepaliveMs, capacity } = this.options;
    if (this.count >= capacity) return new Response(null, { status: 429 });
    this.count++;

    const abort = new AbortController();
    const { signal } = abort;
    let controller: Controller;
    let idle: ReturnType<typeof setTimeout> | undefined;
    let cursor = after;
    let committed = after;
    // Retain only the last delivery and status rows still ahead of the cursor.
    const expectedDigests = new Map<number, string>();
    let connected = false;
    let nextKeepalive = 0;

    const stop = (cancelled = false) => {
      if (signal.aborted) return;
      clearTimeout(idle);
      request.signal.removeEventListener("abort", close);
      this.count--;
      abort.abort();
      if (!cancelled) controller.close();
    };

    function close() {
      stop();
    }

    function armIdle() {
      clearTimeout(idle);
      idle = setTimeout(close, idleMs);
    }

    function send(chunk: Uint8Array) {
      controller.enqueue(chunk);
      nextKeepalive = performance.now() + keepaliveMs;
      armIdle();
    }

    function finish(kind: Parameters<typeof notice>[0]) {
      if (signal.aborted) return;
      controller.enqueue(notice(kind, cursor));
      close();
    }

    function live() {
      if (signal.aborted) return false;
      if (active()) return true;
      finish("expired");
      return false;
    }

    async function advance() {
      armIdle();
      const status = await reader.status(signal);
      if (!live()) return true;
      const latest = rememberLatest(status, shiftId, cursor, expectedDigests);
      if (latest === undefined || latest < committed || !status) {
        finish("resync");
        return true;
      }
      committed = latest;
      if (latest === cursor) {
        if (status.ended === null) return false;
        finish("done");
        return true;
      }

      const limit = Math.min(pageSize, latest - cursor);
      armIdle();
      const rows = await reader.events(cursor, limit, signal);
      if (!live()) return true;
      const page = encodePage(shiftId, cursor, limit, rows, expectedDigests);
      if (page) {
        cursor = page.cursor;
        for (const seq of expectedDigests.keys()) {
          if (seq < cursor) expectedDigests.delete(seq);
        }
        expectedDigests.set(cursor, page.lastDigest);
        send(page.chunk);
      } else finish("resync");
      return true;
    }

    async function pull() {
      try {
        if (!live()) return;
        if (!connected) {
          connected = true;
          return send(encoder.encode(": connected\n\n"));
        }

        while (live()) {
          if (await advance()) return;
          const remaining = nextKeepalive - performance.now();
          if (remaining <= 0) return send(encoder.encode(": keepalive\n\n"));
          await delay(Math.min(remaining, pollMs), signal);
        }
      } catch (error) {
        if (
          error instanceof RunnerError &&
          (error.code === "failed" || error.code === "invalid")
        ) {
          if (live()) finish("resync");
          return;
        }
        // A transport outage can retry at the last delivered ID.
        close();
      }
    }

    const body = new ReadableStream<Uint8Array>(
      {
        start(stream) {
          controller = stream;
          request.signal.addEventListener("abort", close, { once: true });
          if (request.signal.aborted) close();
          else armIdle();
        },
        pull,
        cancel() {
          stop(true);
        },
      },
      { highWaterMark: 0 },
    );

    return new Response(body, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Accel-Buffering": "no",
      },
    });
  }
}
