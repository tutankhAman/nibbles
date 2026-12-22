import {
  checkBase,
  checkFork,
} from "../../../packages/adapters/src/fork/access";
import { forkAccess, rule } from "../../../packages/adapters/src/fork/example";
import { test, expect, afterEach } from "bun:test";
import { mkdtempSync, rmSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { orderModules } from "../../../packages/adapters/src/ranking";
import { missing } from "../../../packages/adapters/src/signals";
import {
  target,
  forkBase,
  trialPlan,
  fingerprint,
} from "../../../packages/contracts/src";
import { Queue } from "../../../packages/storage/src/shifts/queue";
import { openVault } from "../../../packages/storage/src/vault";
import { example } from "../../../packages/workflows/src/bundle/example";
import { DurableStateError } from "../../../packages/workflows/src/durable";
import { migrations } from "./scope";
import { AccountedRejection } from "../../../packages/contracts/src/rejection";
import { Engine, type Machine, type Unit } from "./engine";
import { sample } from "./publish/sample";
import { publishStudy } from "./publish";
import { Publications } from "../../../packages/storage/src/shifts/publications";

const teardown = new Set<() => Promise<void>>();
afterEach(async () => {
  for (const f of teardown) await f();
  teardown.clear();
});
const plan = trialPlan("isWithinInterval");
const recorded: Unit = async (work) => {
  const { study } = await example();
  return work.perform(
    {
      key: "publish",
      role: "publisher",
      input: {},
      summary: "Publish local study",
    },
    async () => ({ ...study, ...work.scope }),
  );
};
function fixture(ports: Partial<Machine> = {}) {
  const root = mkdtempSync(join(import.meta.dir, ".engine-"));
  const v = openVault(root, migrations);
  const q = new Queue(v.db);
  let time = 100000,
    mono = 0;
  const saved: string[] = [];
  const runtime: Machine = {
    prepare: async () => recorded,
    reap: async () => 0,
    save: async (study) => {
      saved.push(fingerprint(study));
    },
    ...ports,
  };
  const e = new Engine(v, runtime, { now: () => time, elapsed: () => mono });
  teardown.add(async () => {
    await e.close();
    v.close();
    rmSync(root, { force: true, recursive: true });
  });
  return {
    q,
    v,
    e,
    runtime,
    saved,
    tick(ms: number) {
      time += ms;
      mono += ms;
    },
    ahead(ms: number) {
      mono += ms;
    },
    backups: () => readdirSync(join(root, "backups")),
  };
}
test("one independent controller handles duplicate clients and backs up once after a complete study", async () => {
  const { q, e, saved, backups } = fixture();
  await e.boot();
  const { shiftId: id } = e.start("first", plan);
  expect(e.start("again", plan)).toMatchObject({
    kind: "existing",
    shiftId: id,
  });
  expect(e.start("first", plan).kind).toBe("accepted");
  await e.idle();
  expect(q.status()).toMatchObject({
    state: "completed",
    accepted: 1,
    reason: "scope",
    blocked: 0,
  });
  expect(saved).toEqual([q.results(id)[0].ref!]);
  expect(backups()).toHaveLength(1);
  e.pulse();
  expect(q.events(id).filter((ev) => ev.kind === "command")).toHaveLength(1);
  await e.close();
  expect(e.ready).toBeFalse();
  expect(() => e.start("next", plan)).toThrow();
});
test.each(["stop", "deadline", "monotonic", "shutdown", "pause"])(
  "interrupt slow preflight with %s and fence its late success",
  async (mode) => {
    const entered = Promise.withResolvers<AbortSignal>(),
      release = Promise.withResolvers<void>();
    let work = 0,
      cleanup = 0;
    const { q, e, tick, ahead } = fixture({
      async prepare(_, signal) {
        entered.resolve(signal);
        await release.promise;
        return async () => {
          work++;
          return null;
        };
      },
      async reap() {
        cleanup++;
        return 0;
      },
    });
    await e.boot();
    const { shiftId: id } = e.start("a", plan);
    const signal = await entered.promise;
    if (mode === "stop" || mode === "pause")
      e.act("control", id, mode === "stop" ? "end" : "pause", 1);
    if (mode === "deadline") {
      tick(300000);
      e.pulse();
    }
    if (mode === "monotonic") {
      ahead(300001);
      e.pulse();
    }
    const closed = mode === "shutdown" ? e.close() : null;
    const aborted = signal.aborted;
    release.resolve();
    await closed;
    await e.idle();
    expect(work).toBe(0);
    if (mode === "shutdown") expect(q.get(id).state).toBe("preparing");
    else if (mode === "pause") {
      expect(q.get(id).state).toBe("paused");
      e.act("end", id, "end", q.get(id).revision);
      await e.idle();
      expect(q.get(id).state).toBe("partial");
    } else {
      expect(q.get(id)).toMatchObject({
        state: "partial",
        reason: mode === "stop" ? "user" : "deadline",
      });
      expect(cleanup).toBeGreaterThan(0);
    }
    if (mode !== "pause") expect(aborted).toBeTrue();
  },
);
test("interruption fences a running task and reaps before dispatch on a new controller", async () => {
  const order: string[] = [];
  const entered = Promise.withResolvers<void>();
  const { q, e, v, runtime } = fixture({
    async prepare() {
      return async (work) => {
        entered.resolve();
        await new Promise<void>((resolve) =>
          work.options.signal!.addEventListener("abort", () => resolve(), {
            once: true,
          }),
        );
        throw Error("Shutdown");
      };
    },
  });
  await e.boot();
  const { shiftId: id } = e.start("a", plan);
  await entered.promise;
  await e.close();
  expect(q.get(id).state).toBe("running");
  const second = new Engine(
    v,
    {
      ...runtime,
      async reap() {
        order.push("cleanup");
        return 1;
      },
      async prepare() {
        order.push("prepare");
        return recorded;
      },
    },
    { now: () => 111000, elapsed: () => 0 },
  );
  await second.boot();
  await second.idle();
  expect(order.slice(0, 2)).toEqual(["cleanup", "prepare"]);
  expect(q.get(id)).toMatchObject({
    epoch: 3,
    accepted: 1,
    state: "completed",
    deadline: 400000,
  });
  expect(
    q.events(id).filter((e) => e.kind === "recovery").length,
  ).toBeGreaterThan(0);
  await second.close();
});
test("resume drains exactly once from a cooperative pause and does not count a fresh start", async () => {
  const running = Promise.withResolvers<void>();
  let invocation = 0;
  const { q, e } = fixture({
    async prepare() {
      if (invocation++ > 0) return recorded;
      return async (_, drain) => {
        running.resolve();
        await new Promise<void>((resolve) =>
          drain.addEventListener("abort", () => resolve(), { once: true }),
        );
        return null;
      };
    },
  });
  await e.boot();
  const { shiftId: id } = e.start("a", plan);
  await running.promise;
  expect(e.act("b", id, "pause", 2).kind).toBe("accepted");
  await e.idle();
  expect(q.get(id).state).toBe("paused");
  expect(e.act("c", id, "resume", 2).kind).toBe("conflict");
  expect(e.act("d", id, "resume", 4).kind).toBe("accepted");
  await e.idle();
  expect(q.status()).toMatchObject({
    state: "completed",
    accepted: 1,
    epoch: 3,
  });
});
test("a failed baseline leaves an explicit blocked scope while the next module runs", async () => {
  const { q, e } = fixture({
    async prepare() {
      return async (work, drain) => {
        if (work.scope.module === "unknown") throw Error("Baseline failed");
        return recorded(work, drain);
      };
    },
  });
  await e.boot();
  const { shiftId: id } = e.start("run", {
    ...plan,
    mode: "shift",
    modules: ["unknown", "isWithinInterval"],
  });
  await e.idle();
  expect(q.get(id)).toMatchObject({
    accepted: 1,
    blocked: 1,
    state: "partial",
  });
  expect(q.results(id)[0]).toMatchObject({ reason: "baseline" });
});
test("unreadable checkpoints suspend until the user resolves them, never dispatch a new workflow", async () => {
  const { q, e } = fixture({
    async prepare() {
      return async () => {
        throw new DurableStateError();
      };
    },
  });
  await e.boot();
  const { shiftId: id } = e.start("a", plan);
  await e.idle();
  expect(q.get(id)).toMatchObject({
    state: "paused",
    desired: "pause",
    blocked: 0,
  });
  expect(q.events(id).filter((ev) => ev.kind === "command")).toHaveLength(1);
  expect(
    q.events(id).some((ev) => ev.message.includes("checkpoint")),
  ).toBeTrue();
});
test.each(["preflight", "save", "reap", "budget", "unknown"])(
  "halts at %s without overstating finished evidence",
  async (mode) => {
    const fail = async (): Promise<never> => {
      throw Error("private information");
    };
    const { q, e } = fixture({
      ...(mode === "save" && { save: fail }),
      ...(mode === "reap" && { reap: fail }),
      prepare:
        mode === "preflight"
          ? fail
          : async () => async (work, drain) => {
              if (mode === "budget" || mode === "unknown")
                await work.perform(
                  {
                    key: "engineer",
                    role: "engineer",
                    charge: "tirion",
                    summary: "Choose test",
                    input: {},
                  },
                  fail,
                );
              return recorded(work, drain);
            },
    });
    await e.boot();
    const { shiftId: id } = e.start("a", {
      ...plan,
      tokenLimit: mode === "budget" ? 1 : 256000,
    });
    await e.idle();
    expect(q.get(id).state).toBe("failed");
    expect(JSON.stringify(q.events(id))).not.toContain("private");
    if (mode === "budget" || mode === "unknown")
      expect(q.get(id).reason).toBe("budget");
    if (mode === "unknown") expect(q.ledger.totals(id).unknown).toBe(1);
    if (mode === "save") expect(q.get(id).reason).toBe("storage");
    if (mode === "preflight") expect(q.get(id).reason).toBe("preflight");
  },
);

test("cleanup remains mandatory for a failed terminal shift after supervisor restarts", async () => {
  const reaped: string[] = [];
  let available = false;
  const { e, q, v, runtime } = fixture({
    async reap(id) {
      reaped.push(id);
      if (!available) throw Error("Docker offline");
      return 1;
    },
  });
  await e.boot();
  const { shiftId } = e.start("first", plan);
  await e.idle();
  expect(q.get(shiftId).state).toBe("failed");
  expect(e.ready).toBeFalse();
  await e.close();
  const blocked = new Engine(v, runtime);
  try {
    await expect(blocked.boot()).rejects.toThrow();
    expect(() => blocked.start("other", plan)).toThrow();
    expect(blocked.ready).toBeFalse();
  } finally {
    await blocked.close();
  }
  available = true;
  const resumed = new Engine(v, runtime);
  await resumed.boot();
  await resumed.close();
  const later = new Engine(v, runtime);
  await later.boot();
  await later.close();
  expect(reaped).toEqual([reaped[0], reaped[0], reaped[0]]);
  expect(q.events(shiftId).at(-1)?.message).toBe(
    "Cleanup verified after restart",
  );
  expect(q.get(shiftId).state).toBe("failed");
});

test.each(["paused", "failed"])(
  "a moved home cannot claim or clear the original %s workers",
  async (state) => {
    const { q, v, e, runtime } = fixture({
      async reap() {
        throw Error("Docker unavailable");
      },
    });
    await e.boot();
    const { shiftId } = e.start("one", plan);
    if (state === "paused") e.act("pause", shiftId, "pause", 1);
    await e.idle();
    await e.close();
    expect(q.get(shiftId).state).toBe(state);
    let attempts = 0;
    const moved = new Engine(
      { ...v, root: v.root + "-moved" },
      {
        ...runtime,
        async reap() {
          attempts++;
          return 0;
        },
      },
    );
    try {
      await expect(moved.boot()).rejects.toThrow(
        "Original runner directory required",
      );
      expect(attempts).toBe(0);
      expect(moved.ready).toBeFalse();
    } finally {
      await moved.close();
    }
    const matching = new Engine(v, {
      ...runtime,
      async reap() {
        attempts++;
        return 0;
      },
    });
    await matching.boot();
    expect(attempts).toBe(1);
    await matching.close();
  },
);

test.each(["paused", "failed"])(
  "recover a pre-origin %s shift only after a full owner check",
  async (state) => {
    const root = mkdtempSync(join(import.meta.dir, ".old-"));
    const old = openVault(root, migrations.slice(0, 4));
    const q = new Queue(old.db);
    const { shiftId } = q.start("one", plan, Date.now());
    if (state === "paused") {
      q.act("pause", shiftId, "pause", 1, Date.now());
      q.move(shiftId, "boundary", Date.now());
    } else {
      q.move(shiftId, "worker", Date.now());
      q.move(shiftId, "finish", Date.now(), true);
    }
    old.close();
    const checked: boolean[] = [];
    let foreign = true;
    const machine: Machine = {
      async reap(_owner, legacy = false) {
        checked.push(legacy);
        if (foreign && legacy) throw Error("Foreign worker");
        return 0;
      },
      async prepare() {
        throw Error("Unexpected dispatch");
      },
      async save() {
        throw Error("Unexpected output");
      },
    };
    const vault = openVault(root, migrations);
    const blocked = new Engine(vault, machine),
      next = new Engine(vault, machine);
    try {
      await expect(blocked.boot()).rejects.toThrow("Foreign worker");
      expect(blocked.ready).toBeFalse();
      await blocked.close();
      foreign = false;
      await next.boot();
      expect(checked.slice(0, 2)).toEqual([true, true]);
      expect(next.ready).toBeTrue();
      expect(next.queue.get(shiftId).state).toBe(state);
      expect(
        vault.db
          .query("SELECT origin FROM worker_origins WHERE shiftId=?")
          .values(shiftId),
      ).toEqual([[fingerprint(vault.root)]]);
      expect(vault.db.query("SELECT * FROM shift_cleanup").all()).toBeEmpty();
    } finally {
      await blocked.close();
      await next.close();
      vault.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test("all legacy owners must agree on a home before any binding commits", async () => {
  const root = mkdtempSync(join(import.meta.dir, ".legacy-"));
  const old = openVault(root, migrations.slice(0, 4));
  const q = new Queue(old.db);
  const failed = q.start("one", plan, Date.now()).shiftId;
  q.move(failed, "worker", Date.now());
  q.move(failed, "finish", Date.now(), true);
  const active = q.start("two", plan, Date.now()).shiftId;
  q.act("pause", active, "pause", 1, Date.now());
  q.move(active, "boundary", Date.now());
  old.close();
  const v = openVault(root, migrations);
  let checks = 0;
  const runtime: Machine = {
    async reap(_owner, _legacy, pin) {
      pin?.(fingerprint(checks < 2 ? "moved" : "original"));
      if (++checks === 2) throw Error("Wrong home");
      return 0;
    },
    async prepare() {
      throw Error("Unwanted dispatch");
    },
    async save() {},
  };
  const moved = new Engine({ ...v, root: root + "-elsewhere" }, runtime),
    original = new Engine(v, runtime);
  try {
    await expect(moved.boot()).rejects.toThrow("Wrong home");
    expect(
      v.db.query("SELECT DISTINCT origin FROM worker_origins").values(),
    ).toEqual([["legacy"]]);
    expect(
      v.db.query("SELECT DISTINCT daemon FROM worker_origins").values(),
    ).toEqual([[null]]);
    await original.boot();
    expect(
      v.db.query("SELECT DISTINCT daemon FROM worker_origins").values(),
    ).toEqual([[fingerprint("original")]]);
    expect(
      v.db.query("SELECT DISTINCT origin FROM worker_origins").values(),
    ).toEqual([[fingerprint(v.root)]]);
    expect(original.queue.get(active).state).toBe("paused");
  } finally {
    await moved.close();
    await original.close();
    v.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test.each(["success", "failure", "heartbeat"])(
  "lease loss detected by %s restarts local work before accepting a result",
  async (at) => {
    const order: string[] = [];
    let calls = 0;
    const { q, e, tick } = fixture({
      async prepare() {
        order.push("prepare");
        return async (work, drain) => {
          await work.perform(
            {
              key: "scan",
              role: "investigator",
              summary: "Run scan",
              input: {},
            },
            async () => {
              if (++calls > 1) return "verified";
              tick(30_000);
              if (at === "heartbeat") e.pulse();
              if (at === "failure") throw Error("late worker failure");
              return "late";
            },
          );
          return recorded(work, drain);
        };
      },
      async reap() {
        order.push("cleanup");
        return 0;
      },
    });
    await e.boot();
    const { shiftId } = e.start("local", plan);
    await e.idle();
    expect(q.get(shiftId)).toMatchObject({
      state: "completed",
      reason: "scope",
      accepted: 1,
      blocked: 0,
      epoch: 3,
    });
    expect(calls).toBe(2);
    expect(order).toEqual(["prepare", "cleanup", "prepare", "cleanup"]);
    expect(q.ledger.ref(shiftId, "0.scan")).toBe(fingerprint("verified"));
    const events = q.events(shiftId);
    expect(
      events
        .filter((e) => e.jobId === "0.scan")
        .map((e) => [e.outcome, e.attempt]),
    ).toEqual([
      ["started", 1],
      ["started", 2],
      ["succeeded", 2],
    ]);
    expect(
      events.some((e) => e.kind === "interruption" && e.gapMs === 30_000),
    ).toBeTrue();
    if (at !== "heartbeat")
      expect(events.some((e) => e.kind === "heartbeat")).toBeFalse();
  },
);

test.each(["success", "failure"])(
  "a late model %s is fenced even if the workflow wraps the error",
  async (at) => {
    let calls = 0;
    let setups = 0;
    const { q, e, tick } = fixture({
      async prepare() {
        setups++;
        return async (work) => {
          try {
            await work.perform(
              {
                key: "planner",
                role: "planner",
                summary: "Choose focus",
                input: {},
                charge: "meta",
              },
              async () => {
                calls++;
                tick(30_000);
                if (at === "failure") throw Error("private");
                return { usage: { totalTokens: 1 } };
              },
            );
          } catch {
            throw Error("Workflow tool failed");
          }
          return null;
        };
      },
    });
    await e.boot();
    const { shiftId } = e.start("model", plan);
    await e.idle();
    expect(q.status(shiftId)).toMatchObject({
      state: "failed",
      reason: "budget",
      activeJob: null,
      totals: {
        unknown: 1,
        reservedRequests: 1,
        reservedTokens: 8192,
        requests: 0,
      },
    });
    expect(calls).toBe(1);
    expect(setups).toBe(2);
    expect(q.ledger.ref(shiftId, "0.planner")).toBeUndefined();
    expect(
      q
        .events(shiftId)
        .filter((e) => e.kind === "step")
        .map((e) => e.outcome),
    ).toEqual(["started"]);
  },
);

test("a stopped worker cannot trigger an additional recovery on late failure", async () => {
  let reaps = 0;
  const { q, e, tick } = fixture({
    async prepare() {
      return async (work) => {
        await work.perform(
          { key: "scan", role: "investigator", summary: "Run scan", input: {} },
          async () => {
            e.act("stop", work.lease.shiftId, "end", work.lease.revision);
            tick(30_000);
            throw Error("late failure");
          },
        );
        return null;
      };
    },
    async reap() {
      reaps++;
      return 0;
    },
  });
  await e.boot();
  const { shiftId } = e.start("stopped", plan);
  await e.idle();
  expect(q.get(shiftId)).toMatchObject({ state: "partial", reason: "user" });
  expect(reaps).toBe(1);
  expect(q.events(shiftId).some((e) => e.kind === "recovery")).toBeFalse();
});

test("one accounted model rejection blocks only its own scope", async () => {
  const { q, e } = fixture({
    async prepare() {
      return async (work, drain) => {
        await work.perform(
          {
            key: "planner",
            role: "planner",
            summary: "Choose ranking focus",
            input: {},
            charge: "meta",
          },
          async () => {
            if (work.scope.module === "isLeapYear")
              throw new AccountedRejection("meta", { totalTokens: 335 });
            return { content: "boundary", usage: { totalTokens: 199 } };
          },
        );
        return recorded(work, drain);
      };
    },
  });
  await e.boot();
  const { shiftId: id } = e.start("go", {
    ...plan,
    mode: "shift",
    modules: ["isLeapYear", "isWithinInterval"],
  });
  await e.idle();
  expect(q.status(id)).toMatchObject({
    state: "partial",
    accepted: 1,
    blocked: 1,
    totals: { requests: 2, tokens: 534, unknown: 0 },
  });
  expect(q.results(id)[0]).toMatchObject({ reason: "model" });
});

const full = {
  ...plan,
  mode: "shift" as const,
  modules: ["getMonth", "isWithinInterval"],
  regionalModules: ["getMonth", "isWithinInterval"],
  timezones: ["UTC", "Asia/Kolkata"],
};
function ranked(modules: string[], history: Record<string, number> = {}) {
  return orderModules(
    modules.map((module, index) => ({
      module,
      signals: {
        ...missing,
        status: "available",
        revision: forkBase,
        complexity: index + 1,
      },
      changes: null,
      survivors: history[module] ?? null,
    })),
  );
}

test.each(["immediate", "expired", "pause"] as const)(
  "a lost model receipt (%s) moves only later slots to local work",
  async (loss) => {
    let calls = 0;
    const checked: number[] = [];
    const session: Unit = async (work) =>
      work.perform(
        {
          key: "engineer",
          role: "engineer",
          charge: "tirion",
          summary: "Propose regression test",
          input: {},
        },
        async () => {
          calls++;
          if (loss === "expired") tick(30_000);
          if (loss === "pause")
            e.act("pause", work.lease.shiftId, "pause", work.lease.revision);
          throw Error("unpublished diagnostic");
        },
      );
    session.scan = async (work) => {
      checked.push(work.lease.slot);
      throw Error("Baseline failed");
    };
    const { q, e, tick } = fixture({
      prepare: async () => session,
      rank: async (modules) => ranked(modules),
    });
    await e.boot();
    const { shiftId: id } = e.start("opt-in", {
      ...full,
      onUncertainModel: "scan",
    });
    await e.idle();
    if (loss === "pause") {
      expect(q.get(id).state).toBe("paused");
      expect(checked).toBeEmpty();
      e.act("resume", id, "resume", q.get(id).revision);
      await e.idle();
    }
    expect(calls).toBe(1);
    expect(checked).toEqual([1, 2, 3]);
    const events = q.events(id);
    expect(events.filter((row) => row.jobId === "0.hold")).toHaveLength(1);
    expect(JSON.stringify(events)).not.toContain("unpublished diagnostic");
    expect(q.results(id).map((row) => row.reason)).toEqual([
      "uncertain",
      "baseline",
      "baseline",
      "baseline",
    ]);
    expect(q.status(id)).toMatchObject({
      reason: "scope",
      blocked: 4,
      totals: {
        requests: 0,
        unknown: 1,
        reservedRequests: 1,
        reservedTokens: 220000,
        prs: 0,
      },
    });
  },
);

test.each(["no schedule", "no local capability"] as const)(
  "a scan-enabled shift needs a ranked local session (%s)",
  async (missing) => {
    const session: Unit = async (w, d) => recorded(w, d);
    if (missing === "no schedule") session.scan = recorded;
    const { q, e } = fixture({
      prepare: async () => session,
      rank:
        missing === "no schedule"
          ? undefined
          : async (modules) => ranked(modules),
    });
    await e.boot();
    const { shiftId } = e.start("incomplete", {
      ...full,
      onUncertainModel: "scan",
    });
    await e.idle();
    expect(q.status(shiftId)).toMatchObject({
      state: "failed",
      reason: "preflight",
      totals: { requests: 0, unknown: 0 },
    });
  },
);

test("rank once after installation, reuse measured inputs, and preserve every approved scope", async () => {
  const order: string[] = [];
  const { q, e, v } = fixture({
    async prepare() {
      order.push("prepare");
      return async (work, drain) => {
        const { module, timezone } = work.scope;
        order.push(
          [module, timezone, work.options.signals?.complexity].join("-"),
        );
        return recorded(work, drain);
      };
    },
    async rank(modules, history) {
      order.push("rank");
      expect(history).toEqual({ isWithinInterval: 0 });
      return ranked(modules, history);
    },
  });
  await e.boot();
  e.start("earlier", plan);
  await e.idle();
  expect(order).toEqual(["prepare", "isWithinInterval-UTC-"]);
  order.length = 0;
  const start = e.start("full", full);
  await e.idle();
  const s = q.get(start.shiftId);
  expect(s.state).toBe("completed");
  expect(order).toEqual([
    "prepare",
    "rank",
    "isWithinInterval-UTC-2",
    "getMonth-UTC-1",
    "isWithinInterval-Asia/Kolkata-2",
    "getMonth-Asia/Kolkata-1",
  ]);
  expect(s.schedule?.order).toEqual(full.modules.toReversed());
  expect(v.read(s.schedule!.ref)).toEqual(
    ranked(full.modules, { isWithinInterval: 0 }),
  );
  expect(
    q.events(s.shiftId).filter((event) => event.jobId === "schedule"),
  ).toMatchObject([
    { resultRef: s.schedule!.ref, role: "planner", module: "isWithinInterval" },
  ]);
  expect(e.start("full", full)).toEqual(start);
  expect(q.page()).toHaveLength(2);
});

test("an existing schedule is loaded once on resume and never recomputed by a new controller", async () => {
  let calls = 0;
  const { q, e, v, runtime } = fixture({
    async rank(modules) {
      calls++;
      return ranked(modules);
    },
    async prepare() {
      return async (work) => {
        e.act("pause", work.lease.shiftId, "pause", work.lease.revision);
        return null;
      };
    },
  });
  await e.boot();
  const { shiftId } = e.start("first", full);
  await e.idle();
  const paused = q.get(shiftId);
  expect(paused.schedule).toBeDefined();
  expect(paused.state).toBe("paused");
  await e.close();
  let reads = 0;
  const read = v.read;
  v.read = <T>(ref: string) => {
    if (ref === paused.schedule!.ref) reads++;
    return read<T>(ref);
  };
  const next = new Engine(
    v,
    { ...runtime, prepare: async () => recorded },
    { now: () => 101000, elapsed: () => 0 },
  );
  try {
    await next.boot();
    next.act("resume", shiftId, "resume", q.get(shiftId).revision);
    await next.idle();
    expect(q.status(shiftId)).toMatchObject({
      state: "completed",
      schedule: paused.schedule,
    });
    expect(reads).toBe(1);
    expect(calls).toBe(1);
  } finally {
    await next.close();
  }
});

test("in-flight work from an older release retains the original order", async () => {
  let calls = 0;
  const { q, e } = fixture({
    async rank(modules) {
      calls++;
      return ranked(modules);
    },
  });
  await e.boot();
  const { shiftId } = e.start("legacy", full);
  q.atomic(() =>
    q.append(q.get(shiftId), 100000, {
      kind: "checkpoint",
      checkpoint: 1,
      message: "Initial Omega checkpoint",
    }),
  );
  await e.idle();
  expect(calls).toBe(0);
  expect(q.get(shiftId).schedule).toBeUndefined();
  expect(
    q
      .events(shiftId)
      .filter((event) => event.kind === "scope")
      .map((event) => event.module),
  ).toEqual([...full.modules, ...full.modules]);
});

test("missing Sonar analysis ends preflight before any scope or provider call", async () => {
  const { q, e, saved } = fixture({
    async rank(modules) {
      return orderModules(
        modules.map((module) => ({
          module,
          signals: { ...missing, status: "unavailable", revision: null },
          changes: null,
          survivors: null,
        })),
      );
    },
  });
  await e.boot();
  const { shiftId } = e.start("start", full);
  await e.idle();
  expect(q.get(shiftId)).toMatchObject({
    state: "failed",
    reason: "preflight",
    accepted: 0,
  });
  expect(q.ledger.totals(shiftId).requests).toBe(0);
  expect(saved).toEqual([]);
});

test.each(["pause", "stop", "deadline", "clock", "shutdown"])(
  "discard a late ranking after %s",
  async (mode) => {
    const entered = Promise.withResolvers<AbortSignal>();
    const release = Promise.withResolvers<void>();
    const { q, e, tick, saved } = fixture({
      async rank(modules, _, signal) {
        entered.resolve(signal);
        await release.promise;
        return ranked(modules);
      },
    });
    await e.boot();
    const { shiftId } = e.start("start", full);
    const signal = await Promise.race([
      entered.promise,
      e.idle().then(() => {
        throw Error("Ranking skipped");
      }),
    ]);
    if (mode === "pause" || mode === "stop")
      e.act("control", shiftId, mode === "pause" ? "pause" : "end", 1);
    if (mode === "deadline" || mode === "clock") {
      tick(mode === "deadline" ? 300001 : -1);
      e.pulse();
    }
    const closed = mode === "shutdown" ? e.close() : null;
    release.resolve();
    await closed;
    await e.idle();
    expect(signal.aborted).toBeTrue();
    const s = q.get(shiftId);
    expect(s.schedule).toBeUndefined();
    expect(saved).toEqual([]);
    if (mode === "shutdown") expect(s.state).toBe("preparing");
    else if (mode === "pause") expect(s.state).toBe("paused");
    else expect(s.reason).toBe(mode === "stop" ? "user" : mode);
  },
);

test("expiry while flushing the ranking rolls back its reference and prepared state", async () => {
  const { q, e, v, ahead } = fixture({
    async rank(modules) {
      return ranked(modules);
    },
  });
  const write = v.write;
  v.write = (value) => {
    const ref = write(value);
    ahead(300001);
    return ref;
  };
  await e.boot();
  const { shiftId } = e.start("start", full);
  await e.idle();
  expect(q.get(shiftId).schedule).toBeUndefined();
  expect(q.get(shiftId).reason).toBe("deadline");
  expect(v.db.query("SELECT digest FROM artifacts").all()).toEqual([]);
});

const draftPlan = { ...plan, mode: "shift", output: "draft", prLimit: 1 };
type Publish = NonNullable<Unit["publish"]>;
function withDraft(publish: Publish, ports: Partial<Machine> = {}) {
  const unit: Unit = (...args) => recorded(...args);
  unit.publish = publish;
  let preflight = 0;
  const ctx = fixture({
    checkDraft: async () => {
      preflight++;
    },
    prepare: async () => unit,
    ...ports,
  });
  return { ...ctx, preflight: () => preflight };
}
test("draft work begins only after local persistence and never runs in a trial", async () => {
  const order: string[] = [];
  const { q, e, preflight } = withDraft(
    async (work, study) => {
      order.push("draft", work.ref("publish")!, fingerprint(study));
    },
    {
      save: async () => {
        order.push("local");
      },
    },
  );
  await e.boot();
  e.start("local", plan);
  await e.idle();
  expect(order).toEqual(["local"]);
  expect(preflight()).toBe(0);
  const { shiftId } = e.start("fork", draftPlan);
  await e.idle();
  expect(preflight()).toBe(1);
  expect(q.get(shiftId)).toMatchObject({ state: "completed", accepted: 1 });
  const ref = q.results(shiftId)[0].ref!;
  expect(order).toEqual(["local", "local", "draft", ref, ref]);
});

test.each([
  "missing",
  "denied",
  "save",
  "pause",
  "budget",
  "unverified",
  "unavailable",
  "exhausted",
])("draft preflight and local evidence survive %s", async (mode) => {
  let published = 0;
  let runs = 0;
  const fail = async (): Promise<never> => {
    throw Error("do not leak");
  };
  const { q, e } = withDraft(
    async (work, _study, drain) => {
      published++;
      if (mode === "pause" && published === 1) {
        e.act("pause", work.lease.shiftId, "pause", work.lease.revision);
        drain.throwIfAborted();
      }
      if (mode === "budget" || mode === "exhausted") {
        work.failure = mode === "budget" ? "limited" : "exhausted";
        return fail();
      }
      if (mode === "unavailable") return fail();
    },
    {
      ...(mode === "missing" && { prepare: async () => recorded }),
      ...(mode === "denied" && { checkDraft: fail }),
      ...(mode === "save" && { save: fail }),
      ...(mode === "unverified" && {
        prepare: async () => {
          const run: Unit = async (work) => {
            const { study } = await example();
            runs++;
            return work.perform(
              {
                key: "publish",
                role: "publisher",
                input: {},
                summary: "Save proof",
              },
              async () => ({ ...study, ...work.scope, finding: null }),
            );
          };
          run.publish = async () => {
            published++;
          };
          return run;
        },
      }),
    },
  );
  await e.boot();
  const { shiftId } = e.start("draft", draftPlan);
  await e.idle();
  if (mode === "pause") {
    expect(q.get(shiftId)).toMatchObject({
      state: "paused",
      accepted: 0,
      slot: 0,
    });
    e.act("resume", shiftId, "resume", q.get(shiftId).revision);
    await e.idle();
    expect(published).toBe(2);
    expect(
      q
        .events(shiftId)
        .filter((ev) => ev.jobId === "0.publish" && ev.outcome === "started"),
    ).toHaveLength(1);
  } else if (mode === "unverified") expect(runs).toBe(1);
  if (["missing", "denied", "save", "unverified"].includes(mode))
    expect(published).toBe(0);
  const reason =
    (
      {
        missing: "preflight",
        denied: "preflight",
        save: "storage",
        budget: "budget",
        unavailable: "storage",
      } as Record<string, string>
    )[mode] ?? "scope";
  expect(q.get(shiftId)).toMatchObject({ reason });
  expect(q.get(shiftId).accepted).toBe(reason === "scope" ? 1 : 0);
  expect(JSON.stringify(q.events(shiftId))).not.toContain("do not leak");
  if (mode === "exhausted")
    expect(
      q
        .events(shiftId)
        .some((ev) => ev.kind === "publication" && ev.outcome === "failed"),
    ).toBe(true);
});

test("recovery stops an unfinished historical plan before model spend without changing its digest", async () => {
  let prepared = false;
  const { q, e, v } = fixture({
    async prepare() {
      prepared = true;
      return recorded;
    },
  });
  const { shiftId } = q.start("original", plan, 100000);
  const original = { ...plan, target };
  const digest = fingerprint(original);
  v.db
    .query("UPDATE shifts SET plan=?, digest=? WHERE shiftId=?")
    .run(JSON.stringify(original), digest, shiftId);
  v.db
    .query("INSERT INTO worker_origins(shiftId,origin) VALUES(?,?)")
    .run(shiftId, fingerprint(v.root));
  await e.boot();
  await e.idle();
  expect(prepared).toBeFalse();
  expect(q.get(shiftId)).toMatchObject({
    state: "failed",
    reason: "preflight",
    plan: original,
    digest,
  });
  expect(q.ledger.totals(shiftId)).toMatchObject({ requests: 0, prs: 0 });
});

test.each([
  ["tip", 1],
  ["tip", 2],
  ["protection", 2],
] as const)(
  "fork %s drift stops further charges and retains the committed study with %i planned scopes",
  async (change, count) => {
    const run: Unit = async (work, drain) => {
      await work.perform(
        {
          key: "planner",
          role: "planner",
          summary: "Choose ranking focus",
          input: {},
          charge: "meta",
        },
        async () => ({ content: "boundary", usage: { totalTokens: 199 } }),
      );
      return recorded(work, drain);
    };
    const weakened = forkAccess({
      "branches/main/protection": {
        ...rule,
        allow_force_pushes: { enabled: true },
      },
    });
    run.publish =
      change === "protection"
        ? attemptDraft(() => checkFork(weakened))
        : () =>
            checkBase(async () => ({
              name: "main",
              protected: true,
              commit: { sha: "f".repeat(40) },
            }));
    const { q, e, saved, backups } = fixture({
      checkDraft: () => checkFork(forkAccess()),
      prepare: async () => run,
    });
    await e.boot();
    const { shiftId } = e.start("fork", {
      ...draftPlan,
      timezones: ["UTC", "Asia/Kolkata"].slice(0, count),
    });
    await e.idle();
    expect(q.status(shiftId)).toMatchObject({
      state: "partial",
      reason: "preflight",
      slot: 0,
      accepted: 1,
      planned: count,
      totals: { requests: 1, tokens: 199, unknown: 0, prs: 0 },
    });
    expect(q.results(shiftId).map((r) => r.ref)).toEqual(saved);
    expect(saved).toHaveLength(1);
    expect(q.ledger.intent(shiftId, "0.fork.0.push")).toBeUndefined();
    if (change === "protection")
      expect(new Publications(q).entries(shiftId)[0].state).toBe("blocked");
    expect(
      q
        .events(shiftId)
        .some((event) => event.slot === 1 && event.kind === "step"),
    ).toBeFalse();
    expect(backups()).toHaveLength(1);
  },
);

function attemptDraft(
  authorize: () => Promise<void>,
  state: "absent" | "conflict" = "conflict",
): Publish {
  const never = async (): Promise<never> => {
    throw Error("Unexpected draft write");
  };
  return async (work, study, drain) => {
    const { change } = await sample(work.scope.shiftId, forkBase);
    await publishStudy(
      work,
      study,
      {
        prepare: async () => change,
        verify: async () => {},
        authorize,
        inspect: async () => ({ state }),
        push: never,
        create: never,
        read: never,
        revise: never,
      },
      drain,
    );
  };
}

test.each([
  [19, "preflight", 1],
  [20, "deadline", 0],
  [30, "deadline", 0],
] as const)(
  "blocked fork authorization respects the monotonic deadline without a pulse (+%i ms)",
  async (offset, reason, accepted) => {
    const { q, e, saved, tick, ahead } = withDraft(
      attemptDraft(() => {
        tick(299980);
        ahead(offset);
        return checkBase(async () => ({
          name: "main",
          protected: true,
          commit: { sha: target.baseSha },
        }));
      }),
    );
    await e.boot();
    const { shiftId } = e.start("fork", draftPlan);
    await e.idle();
    expect(q.get(shiftId)).toMatchObject({
      state: "partial",
      reason,
      accepted,
    });
    expect(saved).toHaveLength(1);
    expect(q.results(shiftId).map((r) => r.ref)).toEqual(accepted ? saved : []);
    expect(q.ledger.intent(shiftId, "0.fork.0.push")).toBeUndefined();
    expect(new Publications(q).entries(shiftId)[0].state).toBe("blocked");
  },
);

test("a successful fork check after the monotonic deadline cannot reserve a push", async () => {
  let beforeCatch;
  const { q, e, ahead } = withDraft(async (work, study, drain) => {
    try {
      await attemptDraft(async () => ahead(300000), "absent")(
        work,
        study,
        drain,
      );
    } finally {
      beforeCatch = q.get(work.lease.shiftId);
    }
  });
  await e.boot();
  const { shiftId } = e.start("late-push", draftPlan);
  await e.idle();
  expect(q.get(shiftId)).toMatchObject({ reason: "deadline", accepted: 0 });
  expect(beforeCatch).toMatchObject({ state: "draining", reason: "deadline" });
  expect(q.ledger.intent(shiftId, "0.fork.0.push")).toBeUndefined();
  expect(new Publications(q).entries(shiftId)[0].state).toBe("prepared");
});

test.each([
  ["meta", "planner", 20, "before"],
  ["tirion", "engineer", 105, "before"],
  ["meta", "planner", 20, "wall"],
  ["tirion", "engineer", 105, "monotonic"],
] as const)(
  "%s needs time to settle a receipt (%s, %i s, %s)",
  async (charge, role, seconds, when) => {
    let reads = 0;
    let sends = 0;
    const { q, e, tick, ahead } = fixture({
      prepare: async () => async (work) => {
        const elapsed = (plan.durationSec - seconds) * 1000;
        if (when === "before") tick(elapsed);
        await work.perform(
          { key: role, role, summary: "Probe", input: {}, charge },
          async () => {
            sends++;
          },
          async () => {
            reads++;
            if (when === "wall") tick(elapsed);
            if (when === "monotonic") ahead(elapsed);
          },
        );
        return null;
      },
    });
    await e.boot();
    const { shiftId } = e.start("cutoff", plan);
    await e.idle();
    expect(reads).toBe(when === "before" ? 0 : 1);
    expect(sends).toBe(0);
    expect(q.status(shiftId)).toMatchObject({
      state: "partial",
      reason: "deadline",
      accepted: 0,
      blocked: 0,
      totals: { requests: 0, reservedRequests: 0, reservedTokens: 0 },
    });
    expect(q.ledger.intent(shiftId, "0." + role)).toBeUndefined();
    const tail = q.events(shiftId).slice(-3);
    const name = charge === "meta" ? "Meta" : "Tirion";
    expect(tail[0]).toMatchObject({
      jobId: "0.deadline." + charge,
      kind: "state",
      outcome: "skipped",
      role: "controller",
      message:
        name + " request skipped, " + seconds + " seconds or less available",
    });
    expect(tail[0].usage).toBeUndefined();
    expect(tail[0].resultRef).toBeUndefined();
    expect(tail[1].message).toBe("Shift draining (deadline)");
    expect(tail[2].message).toBe("Shift partial (deadline)");
  },
);

test("already committed work stays usable inside a model cutoff", async () => {
  const step = {
    key: "planner",
    role: "planner",
    summary: "Select scope",
    input: {},
    charge: "meta",
  } as const;
  let sends = 0;
  let reads = 0;
  const { q, e, tick } = fixture({
    prepare: async () => async (work, drain) => {
      tick(plan.durationSec * 1000 - 20_001);
      const send = async () => {
        sends++;
        return { usage: { totalTokens: 12 } };
      };
      const verify = async () => {
        reads++;
      };
      const value = await work.perform(step, send, verify);
      tick(2);
      expect(await work.perform(step, send, verify)).toEqual(value);
      return recorded(work, drain);
    },
  });
  await e.boot();
  const { shiftId } = e.start("cached", plan);
  await e.idle();
  expect(q.get(shiftId)).toMatchObject({ state: "completed", accepted: 1 });
  expect(sends).toBe(1);
  expect(reads).toBe(1);
  expect(q.ledger.totals(shiftId)).toMatchObject({ requests: 1, tokens: 12 });
  expect(
    q
      .events(shiftId)
      .filter((e) => e.outcome === "skipped")
      .map((e) => e.jobId),
  ).toEqual(["0.planner"]);
});

test("a successful fork check after the monotonic deadline cannot spend a model request", async () => {
  let beforeCatch;
  let calls = 0;
  const { q, e, ahead } = fixture({
    prepare: async () => async (work) => {
      try {
        await work.perform(
          {
            key: "planner",
            role: "planner",
            summary: "Select scope",
            input: {},
            charge: "meta",
          },
          async () => {
            calls++;
            return { content: "boundary", usage: { totalTokens: 110 } };
          },
          async () => ahead(300000),
        );
      } finally {
        beforeCatch = q.get(work.lease.shiftId);
      }
      return null;
    },
  });
  await e.boot();
  const { shiftId } = e.start("late-spend", plan);
  await e.idle();
  expect(q.get(shiftId)).toMatchObject({ reason: "deadline", accepted: 0 });
  expect(beforeCatch).toMatchObject({ state: "draining", reason: "deadline" });
  expect(calls).toBe(0);
  expect(q.ledger.intent(shiftId, "0.planner")).toBeUndefined();
});

test("a blocked fork check before any write allows a fresh approved shift to retry", async () => {
  let attempts = 0;
  const { q, e } = withDraft(
    attemptDraft(() => {
      attempts++;
      return checkBase(async () => ({
        name: "main",
        protected: true,
        commit: { sha: attempts === 1 ? target.baseSha : forkBase },
      }));
    }),
  );
  const book = new Publications(q);
  await e.boot();
  const first = e.start("blocked", draftPlan).shiftId;
  await e.idle();
  expect(q.get(first)).toMatchObject({ reason: "preflight", accepted: 1 });
  expect(book.entries(first)[0].state).toBe("blocked");
  expect(q.ledger.intent(first, "0.fork.0.push")).toBeUndefined();
  const second = e.start("approved", draftPlan).shiftId;
  await e.idle();
  expect(attempts).toBe(2);
  expect(book.entries(second)[0].state).toBe("conflict");
  expect(
    q
      .events(first)
      .filter((e) => e.kind === "publication")
      .map((e) => e.message),
  ).toEqual(["Publication prepared", "Publication blocked"]);
  expect(
    q
      .events(first)
      .some(
        (e) => e.kind === "state" && e.message.includes("local proof retained"),
      ),
  ).toBeTrue();
});

test("historical paused shifts reject resume idempotently but allow explicit end", () => {
  const { q, v } = fixture();
  const { shiftId, revision } = q.start("original", plan, 100000);
  const original = { ...plan, target };
  const digest = fingerprint(original);
  v.db
    .query("UPDATE shifts SET plan=?, digest=? WHERE shiftId=?")
    .run(JSON.stringify(original), digest, shiftId);
  q.act("pause", shiftId, "pause", revision, 100001);
  q.move(shiftId, "boundary", 100002);
  q.restart(100003);

  const paused = q.get(shiftId);
  expect(paused).toMatchObject({ state: "paused", digest });
  const before = q.events(shiftId);
  const resume = (at: number) =>
    q.act("resume", shiftId, "resume", paused.revision, at);
  const conflict = resume(100004);
  expect(conflict).toEqual({
    kind: "conflict",
    shiftId,
    state: "paused",
    revision: paused.revision,
  });
  expect(q.get(shiftId)).toEqual(paused);
  expect(q.events(shiftId)).toEqual(before);

  q.act("end", shiftId, "end", paused.revision, 100005);
  const ended = q.move(shiftId, "finish", 100006);
  expect(ended).toMatchObject({ state: "partial", reason: "user" });
  const after = q.events(shiftId);
  expect(resume(100007)).toEqual(conflict);
  expect(q.get(shiftId)).toEqual(ended);
  expect(q.events(shiftId)).toEqual(after);
});
