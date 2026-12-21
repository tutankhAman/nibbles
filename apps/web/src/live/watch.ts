import type { createSession } from "./session";

type WatchOptions = {
  id: string;
  after: number;
  signal: AbortSignal;
  follow: ReturnType<typeof createSession>["follow"];
  refresh: () => Promise<number | undefined>;
  connection: (state: "connected" | "stale") => void;
  batchMs?: number;
  retryMs?: number;
};

async function refreshOnce(
  options: WatchOptions,
  minimumCursor = 0,
): Promise<number | undefined> {
  if (options.signal.aborted) return undefined;
  let cursor: number | undefined;
  try {
    cursor = await options.refresh();
  } catch {
    cursor = undefined;
  }
  if (!options.signal.aborted) {
    if (cursor !== undefined && cursor < minimumCursor) cursor = undefined;
    options.connection(cursor === undefined ? "stale" : "connected");
  }
  return cursor;
}

function waitForRetry(signal: AbortSignal, ms: number): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const timer = setTimeout(finish, ms);
    function finish(): void {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    }
    signal.addEventListener("abort", finish, { once: true });
  });
}

function createBatch(options: WatchOptions) {
  const { signal, batchMs = 70 } = options;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | undefined;
  let queued = false;
  let closed = false;

  async function drain(): Promise<void> {
    try {
      do {
        queued = false;
        await refreshOnce(options);
      } while (queued && !closed && !signal.aborted);
    } finally {
      running = undefined;
    }
  }

  function commit(): void {
    if (closed || signal.aborted) return;
    if (running) {
      queued = true;
      return;
    }
    if (timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (!closed && !signal.aborted) running = drain();
    }, batchMs);
  }

  function close(): void {
    closed = true;
    queued = false;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    signal.removeEventListener("abort", close);
  }

  signal.addEventListener("abort", close, { once: true });
  return {
    commit,
    async stop(): Promise<void> {
      close();
      await running;
    },
  };
}

async function followOnce(options: WatchOptions, after: number) {
  const batch = createBatch(options);
  try {
    return await options.follow(
      options.id,
      after,
      options.signal,
      batch.commit,
    );
  } finally {
    await batch.stop();
  }
}

async function recover(options: WatchOptions): Promise<number | undefined> {
  const { signal, retryMs = 1000 } = options;
  options.connection("stale");
  while (!signal.aborted) {
    const cursor = await refreshOnce(options);
    if (signal.aborted) return undefined;
    await waitForRetry(signal, retryMs);
    if (cursor !== undefined) return cursor;
  }
  return undefined;
}

export async function watchShift(options: WatchOptions): Promise<void> {
  const { signal } = options;
  let after = options.after;
  while (!signal.aborted) {
    const { reason, cursor: terminalCursor } = await followOnce(options, after);
    if (signal.aborted || reason === "expired" || reason === "aborted") return;
    if (reason === "done") {
      while (!signal.aborted) {
        if ((await refreshOnce(options, terminalCursor)) !== undefined) return;
        await waitForRetry(signal, options.retryMs ?? 1000);
      }
      return;
    }
    const cursor = await recover(options);
    if (cursor === undefined) return;
    after = cursor;
  }
}
