import { test, expect, afterEach } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { trialPlan, fingerprint } from "../../../packages/contracts/src";
import { openVault } from "../../../packages/storage/src/vault";
import { ledgerSql } from "../../../packages/storage/src/ledger";
import { shiftSql } from "../../../packages/storage/src/shifts/registry";
import { Queue, resultSql } from "../../../packages/storage/src/shifts/queue";
import { AccountedRejection } from "../../../packages/contracts/src/rejection";
import { Work } from "./work";
const planner = {
  role: "planner",
  key: "planner",
  summary: "Choose focus",
  input: { field: "x" },
  charge: "meta",
} as const;
const scan = {
  role: "investigator",
  key: "scan",
  summary: "Run scan",
  input: {},
} as const;
const teardown = new Set<() => void>();
afterEach(() => {
  for (const f of teardown) f();
  teardown.clear();
});
function setup(changes: object = {}) {
  const dir = mkdtempSync(join(import.meta.dir, ".work-"));
  const v = openVault(dir, [shiftSql, ledgerSql, resultSql]);
  teardown.add(() => {
    v.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const q = new Queue(v.db);
  const { shiftId: id } = q.start(
    "x",
    { ...trialPlan("isLeapYear"), ...changes },
    5000,
  );
  const s = q.move(id, "prepared", 5010);
  let time = 5030;
  const work = new Work(q, v, s, { now: () => time });
  return {
    q,
    v,
    s,
    id,
    work,
    tick(ms: number) {
      time += ms;
    },
  };
}
test("an intent precedes dispatch, results and charges commit once, stale checkpoints safely reuse them", async () => {
  const { q, v, id, work, tick } = setup();
  const output = {
    content: "calendar",
    usage: { inputTokens: 14, outputTokens: 2 },
  };
  const value = await work.perform(planner, async () => {
    expect(v.db.inTransaction).toBeFalse();
    expect(q.status()?.activeJob).toBe("0.planner");
    expect(q.status()?.totals).toMatchObject({
      reservedRequests: 1,
      reservedTokens: 8192,
    });
    tick(25000);
    expect(work.renew()).toBeTrue();
    tick(7000);
    return output;
  });
  expect(value).toEqual(output);
  value.content = "changed";
  const ref = fingerprint(output);
  expect(work.ref("planner")).toBe(ref);
  expect(work.renew()).toBeTrue();
  expect(q.events(id).at(-1)).toMatchObject({
    kind: "step",
    jobId: "0.planner",
    role: "planner",
    durationMs: 32000,
    outcome: "succeeded",
    attempt: 1,
    usage: output.usage,
    resultRef: ref,
  });
  q.restart(37041);
  const next = new Work(q, v, q.move(id, "prepared", 37042), {
    now: () => 37043,
  });
  let calls = 0;
  const fail = async () => {
    calls++;
    return output;
  };
  expect(await next.perform(planner, fail)).toEqual(output);
  expect(q.status()?.totals).toMatchObject({
    requests: 1,
    reservedRequests: 0,
    tokens: 16,
  });
  expect(q.events(id).at(-1)?.outcome).toBe("skipped");
  await expect(next.perform({ ...planner, input: {} }, fail)).rejects.toThrow();
  expect(calls).toBe(0);
});
test("a lost charge stays held, blocks new calls, and never leaks provider output", async () => {
  const { q, id, work } = setup();
  let calls = 0;
  const faulty = async () => {
    calls++;
    throw Error("private data");
  };
  for (const step of [planner, planner, { ...planner, key: "investigator" }])
    await expect(work.perform(step, faulty)).rejects.toThrow("held");
  expect(calls).toBe(1);
  expect(work.failure).toBe("held");
  expect(q.status()?.totals).toMatchObject({
    unknown: 1,
    requests: 0,
    reservedRequests: 1,
  });
  expect(JSON.stringify(q.events(id))).not.toContain("private");
  expect(await work.perform(scan, async () => true)).toBeTrue();
});
test("a draining verifier may finish its current node without starting a new model or scan", async () => {
  const { q, id, work } = setup();
  const local = { role: "verifier", summary: "Check test", input: {} } as const;
  await work.perform({ ...local, key: "proof" }, async () => {
    q.act("pause", id, "pause", 2, 5030);
    return "done";
  });
  expect(
    await work.perform({ ...local, key: "holdout" }, async () => true),
  ).toBeTrue();
  expect(
    await work.perform({ ...local, key: "verify" }, async () => true),
  ).toBeTrue();
  await expect(work.perform(planner, async () => true)).rejects.toThrow();
  await expect(work.perform(scan, async () => true)).rejects.toThrow();
  expect(q.get(id).state).toBe("pausing");
});
test("new requests respect explicit token limits", async () => {
  const { q, work } = setup({ tokenLimit: 64000 });
  await expect(
    work.perform({ ...planner, charge: "tirion" }, async () => true),
  ).rejects.toThrow("limited");
  expect(q.status()?.totals.reservedRequests).toBe(0);
  expect(work.failure).toBe("limited");
});
test("two safe retries stay within quota and have separate evidence", async () => {
  const { q, work, id } = setup();
  let calls = 0;
  const result = await work.perform(scan, async () => {
    if (++calls < 3) throw Error("failed scan");
    return { ok: true };
  });
  expect(result).toEqual({ ok: true });
  expect(
    q
      .events(id)
      .filter((e) => e.kind === "step")
      .map((e) => e.attempt),
  ).toEqual([1, 1, 2, 2, 3, 3]);
  expect(work.failure).toBeUndefined();
  const fail = async () => {
    calls++;
    throw Error();
  };
  await expect(
    work.perform({ ...scan, key: "baseline" }, fail),
  ).rejects.toThrow("exhausted");
  expect(calls).toBe(6);
});
test("a lost success event cannot leave a bill or progress half-committed", async () => {
  const { v, q, work, id } = setup();
  v.db.run(
    "CREATE TRIGGER reject_event BEFORE INSERT ON shift_events WHEN json_extract(new.event,'$.outcome')='succeeded' BEGIN SELECT RAISE(ABORT,'failed'); END",
  );
  await expect(
    work.perform(planner, async () => ({ usage: { totalTokens: 51 } })),
  ).rejects.toThrow();
  expect(work.ref("planner")).toBeUndefined();
  expect(q.status()?.totals).toMatchObject({
    reservedRequests: 1,
    requests: 0,
    tokens: 0,
  });
  expect(
    q.events(id).filter((e) => e.kind === "step" && e.outcome === "succeeded"),
  ).toBeEmpty();
  expect(work.failure).toBe("storage");
});
test.each(["stop", "pause", "restart", "timeout"])(
  "late model response with %s",
  async (mode) => {
    const { q, work, id, tick } = setup();
    const result = work.perform(planner, async () => {
      if (mode === "stop" || mode === "pause")
        q.act("command", id, mode === "pause" ? "pause" : "end", 2, 5030);
      if (mode === "restart") q.restart(5030);
      if (mode === "timeout") tick(30001);
      return { content: "comparison" };
    });
    if (mode === "pause") {
      expect(await result).toMatchObject({ content: "comparison" });
      await expect(work.perform(scan, async () => true)).rejects.toThrow();
    } else {
      await expect(result).rejects.toThrow();
      expect(work.ref("planner")).toBeUndefined();
      expect(q.status()?.totals.reservedRequests).toBe(1);
    }
  },
);

test.each(["fulfilled", "rejected"])(
  "expired %s charges stay held when settlement races the heartbeat",
  async (at) => {
    const { q, id, tick, work } = setup();
    let calls = 0;
    const invoke = async () => {
      calls++;
      tick(30_000);
      if (at === "rejected") throw Error("failed");
      return { usage: { totalTokens: 1 } };
    };
    await expect(work.perform(planner, invoke)).rejects.toThrow();
    expect(work.failure).toBe("expired");
    expect(q.status(id)).toMatchObject({
      activeJob: null,
      totals: { reservedRequests: 1, reservedTokens: 8192, unknown: 1 },
    });
    expect(work.renew()).toBeFalse();
    await expect(work.perform(scan, invoke)).rejects.toThrow();
    await expect(work.perform(planner, invoke)).rejects.toThrow();
    expect(calls).toBe(1);
  },
);

test("a database write failure is distinct from losing a lease", async () => {
  const { v, q, work, id } = setup();
  v.db.run(
    "CREATE TRIGGER reject_write BEFORE UPDATE ON ledger_attempts BEGIN SELECT RAISE(ABORT,'failed'); END",
  );
  await expect(work.perform(scan, async () => 1)).rejects.toThrow("storage");
  expect(work.failure).toBe("storage");
  expect(q.status(id)?.activeJob).toBe("0.scan");
});

test("a partial provider receipt preserves its evidence and cannot free a second call", async () => {
  const { q, work, id } = setup({ tokenLimit: 10_000 });
  let calls = 0;
  const invoke = async () => {
    calls++;
    return {
      usage: {
        inputTokens: 8,
        outputTokens: null,
        totalTokens: null,
        estimatedUsdMicros: null,
      },
    };
  };
  await work.perform(planner, invoke);
  expect(q.status(id)?.totals).toMatchObject({ tokens: 8192, requests: 1 });
  expect(q.events(id).at(-1)?.usage).toEqual({
    inputTokens: 8,
    estimatedUsdMicros: null,
  });
  await expect(
    work.perform({ ...planner, key: "investigator" }, invoke),
  ).rejects.toThrow("limited");
  expect(calls).toBe(1);
});

test.each(["meta", "tirion"] as const)(
  "a rejected %s response settles once across interrupted scope completion",
  async (provider) => {
    const { q, v, id, work } = setup();
    const step =
      provider === "meta"
        ? planner
        : {
            ...planner,
            key: "generate",
            role: "engineer" as const,
            charge: provider,
          };
    const usage = {
      inputTokens: 79,
      outputTokens: 0,
      reasoningTokens: 256,
      totalTokens: 335,
    };
    let calls = 0;
    const dispatch = async () => {
      calls++;
      const failure = new AccountedRejection(provider, usage);
      failure.message = "private input";
      throw failure;
    };
    await expect(work.perform(step, dispatch)).rejects.toThrow("rejected");
    const ref = work.ref(step.key)!;
    expect(v.read(ref)).toEqual({
      kind: "rejected-model-response",
      provider,
      usage,
    });
    expect(q.events(id).at(-1)).toMatchObject({
      outcome: "rejected",
      resultRef: ref,
      usage,
    });
    q.restart(5040);
    const next = new Work(q, v, q.move(id, "prepared", 5050), {
      now: () => 5060,
    });
    await expect(next.perform(step, dispatch)).rejects.toThrow("rejected");
    expect(next.failure).toBe("rejected");
    expect(calls).toBe(1);
    expect(q.status()?.totals).toMatchObject({
      requests: 1,
      tokens: 335,
      unknown: 0,
      reservedRequests: 0,
      reservedTokens: 0,
    });
    expect(JSON.stringify(q.events(id))).not.toContain("private");
  },
);

test("a receipt from a different provider cannot release an unknown charge", async () => {
  const { q, work } = setup();
  await expect(
    work.perform(planner, async () => {
      throw new AccountedRejection("tirion", { totalTokens: 30 });
    }),
  ).rejects.toThrow("held");
  expect(q.status()?.totals).toMatchObject({
    requests: 0,
    unknown: 1,
    reservedTokens: 8192,
  });
});

test("ranked work uses scheduled modules and binds checkpoint identity to the ranking reference", () => {
  const { q, v, s } = setup({
    mode: "shift",
    modules: ["getMonth", "isLeapYear"],
    timezones: ["UTC", "Asia/Kolkata"],
  });
  const order = s.plan.modules.toReversed();
  const ranked = (ref: string, slot = 0) =>
    new Work(
      q,
      v,
      { ...s, schedule: { ref, order }, slot },
      { now: () => 5040 },
    );
  const first = ranked(fingerprint("one"));
  expect(first.scope).toMatchObject({ module: "isLeapYear", timezone: "UTC" });
  expect(ranked(fingerprint("one"), 2).scope).toMatchObject({
    module: "isLeapYear",
    timezone: "Asia/Kolkata",
  });
  expect(first.inputDigest).not.toBe(ranked(fingerprint("two")).inputDigest);
});

test("pending GitHub operations are distinct from lost model receipts, with the same lease heartbeat", async () => {
  const { work, q, id, tick } = setup();
  const begin = q.ledger.begin({
    shiftId: id,
    jobId: "0.push",
    charge: "push",
    digest: "push",
    now: 5030,
    deadline: work.lease.deadline,
  });
  if (begin.kind !== "claimed") throw Error("missing claim");
  expect(q.ledger.intent(id, "0.push")).toMatchObject({
    state: "active",
    digest: "push",
    charge: "push",
  });
  expect(q.ledger.intent(id, "0.pr")).toBeUndefined();
  await work.external(begin.claim, async () => {
    tick(25000);
    expect(work.renew()).toBeTrue();
    await expect(work.perform(scan, async () => {})).rejects.toThrow("busy");
    tick(7000);
    q.ledger.fail(begin.claim, work.options.now());
  });
  expect(q.ledger.intent(id, "0.push")?.state).toBe("held");
  expect(work.renew()).toBeTrue();
  expect(q.ledger.heldModel(id)).toBeFalse();
  const independent = new Work(q, work.vault, work.lease, work.options);
  const focus = await independent.perform(planner, async () => ({
    usage: { totalTokens: 86 },
    content: "calendar",
  }));
  expect(focus.content).toBe("calendar");
  expect(q.status()?.totals).toMatchObject({
    unknown: 1,
    requests: 1,
    tokens: 86,
  });
});
test("a remote completion after lease expiry follows normal recovery and cannot settle", async () => {
  const { work, q, id, tick } = setup();
  let lost = 0;
  work.options.onLeaseLost = () => {
    lost++;
  };
  const begin = q.ledger.begin({
    shiftId: id,
    jobId: "0.push",
    charge: "push",
    digest: "push",
    now: 5030,
    deadline: work.lease.deadline,
  });
  if (begin.kind !== "claimed") throw Error("missing claim");
  await expect(
    work.external(begin.claim, async () => {
      tick(30001);
      q.ledger.finish(begin.claim, work.options.now(), "late");
    }),
  ).rejects.toThrow();
  expect(lost).toBe(1);
  expect(work.failure).toBe("expired");
  expect(q.ledger.ref(id, "0.push")).toBeUndefined();
});

test("the fork check runs outside the ledger only for fresh model work", async () => {
  const { q, v, id, work } = setup();
  let checks = 0;
  const guard = async () => {
    expect(v.db.inTransaction).toBeFalse();
    expect(q.ledger.intent(id, "0.planner")).toBeUndefined();
    checks++;
  };
  const run = async () => ({ usage: { totalTokens: 22 } });
  await work.perform(scan, run, guard);
  await work.perform(planner, run, guard);
  await work.perform(planner, run, guard);
  expect(checks).toBe(1);
  expect(q.ledger.totals(id)).toMatchObject({
    requests: 1,
    tokens: 22,
    unknown: 0,
  });
});

test("a retry outside its delay window cannot reserve a model call", async () => {
  const { work, q, id } = setup();
  let sent = false;
  await expect(
    work.perform(
      planner,
      async () => {
        sent = true;
      },
      async (retry) => retry!(2, 300),
    ),
  ).rejects.toThrow();
  expect(sent).toBeFalse();
  expect(q.ledger.intent(id, "0.planner")).toBeUndefined();
  expect(
    q.events(id).some((event) => event.jobId === "0.fork.planner.2"),
  ).toBeFalse();
});

test("fork retries are committed before a single charge and never replayed for cached work", async () => {
  const { work, q, v, id } = setup();
  const run = async () => ({ usage: { totalTokens: 13 } });
  const result = await work.perform(planner, run, async (retry) => {
    for (const [attempt, delay] of [
      [2, 7534],
      [3, 15999],
    ] as const) {
      await retry!(attempt, delay);
      expect(v.db.inTransaction).toBeFalse();
      expect(q.ledger.intent(id, "0.planner")).toBeUndefined();
      expect(q.events(id).at(-1)).toMatchObject({
        kind: "state",
        role: "controller",
        outcome: "started",
        attempt,
        jobId: "0.fork.planner." + attempt,
        message: "Retrying fork read after " + delay + " ms",
      });
    }
  });
  expect(
    await work.perform(planner, run, async () => {
      throw Error();
    }),
  ).toEqual(result);
  expect(q.ledger.totals(id)).toMatchObject({
    requests: 1,
    tokens: 13,
    unknown: 0,
  });
  expect(
    q.events(id).filter((e) => e.kind === "step" && e.outcome === "started"),
  ).toHaveLength(1);
});

test.each(["pause", "deadline", "storage", "read failure"])(
  "a fork retry stops before another read or reservation on %s",
  async (cause) => {
    const { work, q, v, id } = setup();
    let reads = 0;
    let sends = 0;
    await expect(
      work.perform(
        planner,
        async () => {
          sends++;
        },
        async (retry) => {
          reads++;
          if (cause === "pause")
            q.act("pause", id, "pause", q.get(id).revision, 5030);
          if (cause === "deadline") work.options.mayDispatch = () => false;
          if (cause === "read failure")
            work.options.mayDispatch = () => {
              throw Error("Read failed");
            };
          if (cause === "storage")
            v.db.exec(
              `CREATE TEMP TRIGGER reject_read BEFORE INSERT ON shift_events BEGIN SELECT RAISE(ABORT, 'blocked'); END`,
            );
          await retry!(2, 7500);
          reads++;
        },
      ),
    ).rejects.toThrow(
      cause === "storage" || cause === "read failure"
        ? "storage"
        : "Shift state changed",
    );
    expect(reads).toBe(1);
    expect(sends).toBe(0);
    expect(q.ledger.intent(id, "0.planner")).toBeUndefined();
    expect(
      q.events(id).find((e) => e.jobId === "0.fork.planner.2"),
    ).toBeUndefined();
  },
);

test("an unresolved charge takes priority over any further fork checks", async () => {
  const { work, q, id } = setup();
  const fail = async () => {
    throw Error("unknown outcome");
  };
  await expect(work.perform(planner, fail)).rejects.toThrow("held");
  let checks = 0;
  await expect(
    work.perform({ ...planner, key: "investigator" }, fail, async () => {
      checks++;
      throw Error("unexpected check");
    }),
  ).rejects.toThrow("held");
  expect(checks).toBe(0);
  expect(q.ledger.totals(id)).toMatchObject({
    reservedRequests: 1,
    unknown: 1,
  });
});

test("a pause during the fork read fences the pending charge before reservation", async () => {
  const { work, q, id } = setup();
  let calls = 0;
  const send = async () => {
    calls++;
  };
  await expect(
    work.perform(planner, send, async () => {
      q.act("pause", id, "pause", q.get(id).revision, 5030);
    }),
  ).rejects.toThrow("Shift state changed");
  const paused = q.move(id, "boundary", 5030);
  q.act("resume", id, "resume", paused.revision, 5030);
  q.move(id, "prepared", 5030);
  await expect(work.perform(planner, send, send)).rejects.toThrow(
    "Shift state changed",
  );
  expect(calls).toBe(0);
  expect(q.ledger.intent(id, "0.planner")).toBeUndefined();
});

test("overlapping work cannot dispatch while a fork read is in flight", async () => {
  const { work, q, id } = setup();
  const check = Promise.withResolvers<void>();
  let calls = 0;
  const run = async () => {
    calls++;
    return { usage: { totalTokens: 22 } };
  };
  const first = work.perform(planner, run, () => check.promise);
  await expect(work.perform(scan, run)).rejects.toThrow("busy");
  check.resolve();
  await expect(first).rejects.toThrow("busy");
  expect(calls).toBe(0);
  expect(q.ledger.intent(id, "0.planner")).toBeUndefined();
});

test("a failed fork check cannot be retried by a model wrapper in the same scope", async () => {
  const { work, q, id } = setup();
  let calls = 0;
  const run = async () => {
    calls++;
    return { usage: { totalTokens: 22 } };
  };
  await expect(
    work.perform(planner, run, async () => {
      throw Error("moved");
    }),
  ).rejects.toThrow("preflight");
  await expect(work.perform(planner, run, async () => {})).rejects.toThrow(
    "preflight",
  );
  expect(calls).toBe(0);
  expect(q.ledger.intent(id, "0.planner")).toBeUndefined();
});

test.each([
  ["request", { requestLimit: 1 }, 10],
  ["token", { tokenLimit: 8192 }, 10],
  ["overrun", {}, 8200],
] as const)(
  "the %s limit is enforced before reading the fork",
  async (_, limits, spent) => {
    const { q, id, work } = setup(limits);
    let reads = 0;
    const guard = async () => {
      reads++;
      throw Error("unreachable fork");
    };
    const run = async () => ({ usage: { totalTokens: spent } });
    const saved = await work.perform(planner, run);
    expect(await work.perform(planner, run, guard)).toEqual(saved);
    await expect(
      work.perform(
        { ...planner, key: "investigator", role: "investigator" },
        run,
        guard,
      ),
    ).rejects.toThrow("limited");
    expect(reads).toBe(0);
    expect(q.ledger.totals(id)).toMatchObject({
      requests: 1,
      reservedRequests: 0,
    });
  },
);

test("a reservation during a fork read cannot bypass atomic admission", async () => {
  const { q, id, s, work } = setup({ requestLimit: 1 });
  let calls = 0;
  const guard = async () => {
    const other = q.ledger.begin({
      shiftId: id,
      jobId: "other",
      digest: fingerprint("other"),
      now: 5030,
      deadline: s.deadline,
      charge: "meta",
      maxTokens: 8192,
    });
    expect(other.kind).toBe("claimed");
  };
  await expect(
    work.perform(
      planner,
      async () => {
        calls++;
      },
      guard,
    ),
  ).rejects.toThrow("limited");
  expect(calls).toBe(0);
  expect(q.ledger.intent(id, "0.planner")).toBeUndefined();
  expect(q.ledger.totals(id)).toMatchObject({
    requests: 0,
    reservedRequests: 1,
  });
});
