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

function createBatch(options: WatchOptions, after: number) {
  const { signal, batchMs = 70, retryMs = 1000 } = options;
  let target = after;
  let closed = signal.aborted;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active: Promise<void> | undefined;
  let nextRead = 0;
  let retrying = false;

  function schedule(retry = false) {
    // Coalesce a page in one turn. Limit the rate of subsequent reads without
    // adding a full batch interval after every quiet period.
    retrying = retry;
    const delay = Math.max(retry ? retryMs : 0, nextRead - performance.now());
    timer = setTimeout(() => {
      timer = undefined;
      retrying = false;
      if (!closed) active = Promise.resolve().then(run);
    }, Math.ceil(delay));
  }

  async function run() {
    try {
      if (closed) return;
      const minimum = target;
      nextRead = performance.now() + batchMs;
      const cursor = await refreshOnce(options, minimum);
      if (closed) return;
      // Commits can advance the target while refreshOnce is pending.
      if (cursor !== undefined && cursor >= target) target = cursor;
      else schedule(cursor === undefined && target === minimum);
    } finally {
      active = undefined;
    }
  }

  function commit(cursor: number) {
    if (closed || cursor <= target) return;
    target = cursor;
    if (active || (timer !== undefined && !retrying)) return;
    clearTimeout(timer);
    schedule();
  }

  function close() {
    closed = true;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    signal.removeEventListener("abort", close);
  }

  async function stop() {
    close();
    await active;
  }

  if (!closed) signal.addEventListener("abort", close, { once: true });
  return { commit, stop };
}

async function followOnce(options: WatchOptions, after: number) {
  const batch = createBatch(options, after);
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
