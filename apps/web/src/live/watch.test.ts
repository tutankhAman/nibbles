import { expect, test } from "bun:test";
import { watchShift } from "./watch";

type Options = Parameters<typeof watchShift>[0];

function setup(overrides: Partial<Options> = {}) {
  const controller = new AbortController();
  const states: string[] = [];
  let refreshes = 0;
  let follows = 0;
  const options: Options = {
    id: "shift-1",
    after: 0,
    signal: controller.signal,
    batchMs: 1,
    retryMs: 1,
    follow: async (_, cursor) => ({ reason: "expired", cursor }),
    refresh: async () => 0,
    connection: (state) => states.push(state),
    ...overrides,
  };
  const run = () =>
    watchShift({
      ...options,
      follow: (...args) => {
        if (++follows > 4) {
          controller.abort();
          throw new Error("Unexpected follow loop");
        }
        return options.follow(...args);
      },
      refresh: () => {
        if (++refreshes > 6) {
          controller.abort();
          throw new Error("Unexpected refresh loop");
        }
        return options.refresh();
      },
    });
  return {
    controller,
    states,
    run,
    follows: () => follows,
    refreshes: () => refreshes,
  };
}

function deferred<T>() {
  return Promise.withResolvers<T>();
}

const delay = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

for (const reason of ["expired", "aborted"] as const) {
  test(`${reason} finishes without refreshing or reconnecting`, async () => {
    const watcher = setup({
      follow: async (_, cursor) => ({ reason, cursor }),
    });
    await watcher.run();
    expect(watcher.follows()).toBe(1);
    expect(watcher.refreshes()).toBe(0);
  }, 2500);
}

test("pre-aborted signal skips follow and refresh", async () => {
  const watcher = setup();
  watcher.controller.abort();
  await watcher.run();
  expect(watcher.follows()).toBe(0);
  expect(watcher.refreshes()).toBe(0);
}, 2500);

test("done retries a stale pending refresh until the terminal cursor is visible", async () => {
  const beforeFresh: string[] = [];
  const { run, states, follows, refreshes } = setup({
    follow: async () => ({ reason: "done", cursor: 52 }),
    refresh: async () => {
      await Promise.resolve();
      beforeFresh.push(...states);
      return refreshes() === 1 ? 51 : 52;
    },
    retryMs: 1,
  });

  await run();
  expect(beforeFresh).not.toContain("connected");
  expect(refreshes()).toBe(2);
  expect(follows()).toBe(1);
  expect(states.at(-1)).toBe("connected");
});

test("done retries undefined and rejected refreshes until a newer cursor", async () => {
  const { run, states, follows, refreshes } = setup({
    follow: async () => ({ reason: "done", cursor: 52 }),
    refresh: async () => {
      if (refreshes() === 1) return undefined;
      if (refreshes() === 2) throw new Error("temporary failure");
      return 53;
    },
    retryMs: 1,
  });

  await run();
  expect(refreshes()).toBe(3);
  expect(follows()).toBe(1);
  expect(states.at(-1)).toBe("connected");
});

test("abort interrupts the wait after a stale terminal refresh", async () => {
  const { run, controller, states, follows, refreshes } = setup({
    follow: async () => ({ reason: "done", cursor: 52 }),
    refresh: async () => {
      if (!controller.signal.aborted) setTimeout(() => controller.abort(), 0);
      return 51;
    },
    retryMs: 60_000,
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("abort did not interrupt retry")),
      1000,
    );
  });
  try {
    await Promise.race([run(), deadline]);
    expect(controller.signal.aborted).toBe(true);
    expect(refreshes()).toBe(1);
    expect(follows()).toBe(1);
    expect(states).not.toContain("connected");
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
});

test("done performs exactly one final refresh", async () => {
  const watcher = setup({
    follow: async () => ({ reason: "done", cursor: 7 }),
    refresh: async () => 7,
  });
  await watcher.run();
  expect(watcher.follows()).toBe(1);
  expect(watcher.refreshes()).toBe(1);
}, 2500);

test("synchronous commits are batched before a later done", async () => {
  const refreshed = deferred<void>();
  const finish = deferred<void>();
  const watcher = setup({
    follow: async (_, __, ___, commit) => {
      for (let cursor = 1; cursor <= 6; cursor++) commit(cursor);
      await finish.promise;
      return { reason: "done", cursor: 6 };
    },
    refresh: async () => {
      refreshed.resolve(undefined);
      return 6;
    },
  });
  const running = watcher.run();
  try {
    await refreshed.promise;
    await delay(10);
    expect(watcher.refreshes()).toBe(1);
    finish.resolve(undefined);
    await running;
    expect(watcher.refreshes()).toBe(2);
    expect(watcher.follows()).toBe(1);
  } finally {
    watcher.controller.abort();
    finish.resolve(undefined);
  }
}, 2500);

test("commits during a pending refresh never start a concurrent refresh", async () => {
  const started = deferred<void>();
  const release = deferred<void>();
  const next = deferred<void>();
  const finish = deferred<void>();
  let active = 0;
  let peak = 0;
  let reads = 0;
  const watcher = setup({
    follow: async (_, __, ___, commit) => {
      commit(1);
      await started.promise;
      commit(2);
      commit(3);
      await finish.promise;
      return { reason: "expired", cursor: 3 };
    },
    refresh: async () => {
      peak = Math.max(peak, ++active);
      const read = ++reads;
      try {
        if (read === 1) {
          started.resolve(undefined);
          await release.promise;
          return 1;
        }
        next.resolve(undefined);
        return 3;
      } finally {
        active--;
      }
    },
  });
  const running = watcher.run();
  try {
    await started.promise;
    await delay(10);
    expect(watcher.refreshes()).toBe(1);
    release.resolve(undefined);
    await next.promise;
    finish.resolve(undefined);
    await running;
    expect(peak).toBe(1);
    expect(watcher.refreshes()).toBe(2);
  } finally {
    watcher.controller.abort();
    release.resolve(undefined);
    finish.resolve(undefined);
  }
}, 2500);

for (const reason of ["resync", "disconnected"] as const) {
  for (const retry of [false, true]) {
    test(`${reason} waits for an authoritative refresh${retry ? " and retries undefined" : ""} before reconnecting`, async () => {
      const cursors: number[] = [];
      const events: string[] = [];
      const started = deferred<void>();
      const snapshot = deferred<number>();
      let reads = 0;
      const watcher = setup({
        after: 10,
        connection: (state) => {
          events.push(state);
        },
        follow: async (id, after, signal) => {
          expect(id).toBe("shift-1");
          expect(signal).toBe(watcher.controller.signal);
          cursors.push(after);
          events.push(`follow:${after}`);
          if (cursors.length === 1) return { reason, cursor: 99 };
          return { reason: "expired", cursor: after };
        },
        refresh: async () => {
          events.push("refresh");
          if (++reads === 1 && retry) return undefined;
          started.resolve(undefined);
          return snapshot.promise;
        },
      });
      const running = watcher.run();
      try {
        await started.promise;
        expect(cursors).toEqual([10]);
        expect(watcher.refreshes()).toBe(retry ? 2 : 1);
        const stale = events.indexOf("stale");
        expect(stale).toBeGreaterThanOrEqual(0);
        expect(stale).toBeLessThan(events.indexOf("refresh"));
        expect(events.slice(stale + 1)).not.toContain("connected");
        snapshot.resolve(42);
        await running;
        expect(cursors).toEqual([10, 42]);
        expect(watcher.refreshes()).toBe(retry ? 2 : 1);
        expect(events.lastIndexOf("connected")).toBeGreaterThan(
          events.lastIndexOf("refresh"),
        );
        expect(watcher.follows()).toBe(2);
      } finally {
        watcher.controller.abort();
        snapshot.resolve(42);
      }
    }, 2500);
  }
}

for (const failure of ["throws", "undefined", "stale"] as const) {
  test(`commit refresh retries while the stream stays open after ${failure}`, async () => {
    const finish = deferred<void>();
    const recovered = deferred<void>();
    let reads = 0;
    const { controller, run, refreshes, follows, states } = setup({
      follow: async (_id, _after, _signal, commit) => {
        commit(51);
        commit(52);
        await finish.promise;
        return { reason: "expired", cursor: 52 };
      },
      refresh: async () => {
        if (++reads === 1) {
          if (failure === "throws") throw new Error("refresh failed");
          return failure === "stale" ? 51 : undefined;
        }
        recovered.resolve();
        return 52;
      },
      retryMs: 1,
      batchMs: 1,
    });
    const running = run();
    try {
      await Promise.race([
        recovered.promise,
        delay(1000).then(() => {
          throw new Error("commit refresh was not retried");
        }),
      ]);
      await delay(10);
      expect(states).toEqual(["stale", "connected"]);
      expect(follows()).toBe(1);
      expect(refreshes()).toBe(2);
    } finally {
      controller.abort();
      finish.resolve();
      await running;
    }
  });
}

test("expired stream clears a scheduled commit refresh retry", async () => {
  const finish = deferred<void>();
  const failed = deferred<void>();
  const { controller, run, refreshes, follows } = setup({
    follow: async (_id, _after, _signal, commit) => {
      commit(52);
      await finish.promise;
      return { reason: "expired", cursor: 52 };
    },
    refresh: async () => {
      failed.resolve();
      throw new Error("refresh failed");
    },
    retryMs: 30,
    batchMs: 1,
  });
  const running = run();
  try {
    await Promise.race([
      failed.promise,
      delay(1000).then(() => {
        throw new Error("commit refresh did not run");
      }),
    ]);
    await Promise.resolve();
    finish.resolve();
    await running;
    await delay(60);
    expect(follows()).toBe(1);
    expect(refreshes()).toBe(1);
  } finally {
    controller.abort();
    finish.resolve();
    await running;
  }
});

test("abort after commit cancels the pending debounce and all future refreshes", async () => {
  const watcher = setup({
    follow: async (_, __, ___, commit) => {
      commit(1);
      watcher.controller.abort();
      return { reason: "aborted", cursor: 1 };
    },
  });
  await watcher.run();
  await delay(10);
  expect(watcher.follows()).toBe(1);
  expect(watcher.refreshes()).toBe(0);
}, 2500);

test("refreshes the first burst on the next turn and throttles rapid replay", async () => {
  const close = deferred<void>();
  const release = deferred<void>();
  let announce!: (cursor: number) => void;
  const watcher = setup({
    batchMs: 60_000,
    follow: async (_, __, ___, commit) => {
      announce = commit;
      for (let i = 1; i <= 32; i++) commit(i);
      await close.promise;
      return { reason: "done", cursor: 300 };
    },
    refresh: async () => {
      if (watcher.refreshes() > 1) return 300;
      await release.promise;
      return 32;
    },
  });
  const running = watcher.run();
  try {
    await delay(10);
    expect(watcher.refreshes()).toBe(1);
    for (let i = 33; i <= 200; i++) announce(i);
    release.resolve();
    await delay(10);
    for (let i = 201; i <= 300; i++) announce(i);
    await delay(10);
    expect(watcher.refreshes()).toBe(1);
    close.resolve();
    await running;
    expect(watcher.refreshes()).toBe(2);
    expect(watcher.states).toEqual(["connected", "connected"]);
  } finally {
    watcher.controller.abort();
    release.resolve();
    close.resolve();
    await running;
  }
});

test("new commits wake a stale snapshot retry without opening a second stream", async () => {
  const close = deferred<void>();
  let announce!: (cursor: number) => void;
  const watcher = setup({
    retryMs: 60_000,
    follow: async (_, __, ___, commit) => {
      announce = commit;
      commit(50);
      await close.promise;
      return { reason: "expired", cursor: 99 };
    },
    refresh: async () => (watcher.refreshes() === 1 ? 49 : 99),
  });
  const running = watcher.run();
  try {
    await delay(10);
    expect(watcher.states).toEqual(["stale"]);
    for (let i = 51; i <= 99; i++) announce(i);
    await delay(10);
    expect(watcher.states).toEqual(["stale", "connected"]);
    expect(watcher.refreshes()).toBe(2);
    expect(watcher.follows()).toBe(1);
  } finally {
    watcher.controller.abort();
    close.resolve();
    await running;
  }
});
