import { ForkBaseError } from "../../../../packages/adapters/src/fork/access";
import { expect, mock, test } from "bun:test";
import { dirname, join } from "node:path";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import {
  proposalSchema,
  renderTest,
} from "../../../../packages/adapters/src/engineer";
import { gateSchema, type Gate } from "../../../../packages/adapters/src/gate";
import { workflows } from "../../../../packages/adapters/src/gate/actions";
import type { Expected } from "../../../../packages/adapters/src/gate/models";
import { dashboard } from "../../../../packages/adapters/src/gate/sonar";
import { digest, fingerprint } from "../../../../packages/contracts/src";
import { parseStudy } from "../../../../packages/workflows/src/bundle";
import { example } from "../../../../packages/workflows/src/bundle/example";
import { appendDiff } from "../../../../packages/workflows/src/change/candidate";
import { source } from "../../../../packages/workflows/src/change/fixtures";
import { pipeline } from "../../../../packages/workflows/src/change/pipeline";
import type { Ports } from "../../../../packages/workflows/src/investigate";
import { repair } from "../../../../packages/workflows/src/repair";
import { Engine, type Unit } from "../engine";
import { createReportReader } from "../report/reader";
import { Work } from "../work";
import { publishStudy, type Publisher } from "./index";
import { sandbox } from "./sandbox";

const never = async () => {
  throw Error("Unexpected external operation");
};
type Context = Awaited<ReturnType<typeof sandbox>>;

// The private fixture tree stands in for pinned date-fns objects. The same
// production change pipeline still replays each proof and verifies every read.
function local(ctx: Context, original: string) {
  const root = realpathSync(ctx.vault.root);
  const targetDir = join(root, "target");
  const install = {
    root,
    targetDir,
    gitDir: join(root, "db"),
    toolsDir: join(root, "tools"),
  };
  const path = join(targetDir, ctx.change.path);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, original);
  writeFileSync(join(dirname(path), "index.ts"), source);
  const commits = new Map<string, string>();
  const { prepareChange, verifyChange } = pipeline({
    async open() {
      return {
        async file(file) {
          if (file === ctx.change.path) return original;
          if (file.endsWith("/index.ts")) return source;
          if (file === ".oxfmtrc.json") return "{}";
          throw Error("Unrecognized fixture file");
        },
        async commit(_, before, after, parent) {
          if (parent !== ctx.change.base && !commits.has(parent))
            throw Error("Unknown parent");
          const data = fingerprint({ before, after, parent });
          const head =
            parent === ctx.change.base ? ctx.change.head : data.slice(0, 40);
          commits.set(head, data);
          return head;
        },
        async verify(_, before, after, parent, head) {
          if (commits.get(head) !== fingerprint({ before, after, parent }))
            throw Error("Stale change");
        },
      };
    },
    format: async (_, __, text) => text,
    lab: () => ctx.test,
  });
  const prepare: Publisher["prepare"] = (study, parent, at) =>
    prepareChange(install, [study], {
      base: ctx.change.base,
      parent,
      at,
      owner: digest("local"),
      exec: never,
    });
  const verify: Publisher["verify"] = (change) => verifyChange(install, change);
  return { prepare, verify };
}

async function rounds(
  outcome: "ready" | "failed" = "ready",
  extra: readonly string[] = [],
  requestLimit?: number,
) {
  const ctx = await sandbox(false, false, 300, extra, requestLimit);
  const { originalTest } = await example();
  const { study, change, test, work, remote } = ctx;
  await work.perform(
    {
      key: "publish",
      role: "publisher",
      summary: "Record verified study",
      input: {},
    },
    async () => study,
  );
  const generate = mock<Ports["generate"]>(async (_, feedback) => {
    const previous = proposalSchema.parse(JSON.parse(feedback!).previous);
    const next = Number(previous.args[0]) + 1;
    return {
      ...study.proposal!,
      proposal: {
        ...previous,
        title: "excludes the later timestamp " + next,
        args: [next, ...previous.args.slice(1)],
      },
    };
  });
  const sample = {
    failed: false,
    numRuns: 100,
    counterexample: null,
    reportDigest: digest("sample"),
  };
  const ports: Ports = {
    test,
    generate,
    signals: never,
    scan: never,
    async patch(module, proposal) {
      const { testSource, title } = renderTest(module, originalTest, proposal);
      const diff = appendDiff(change.path, originalTest, testSource);
      return {
        originalTest,
        testSource,
        patch: {
          ...study.finding!.patch,
          title,
          diff,
          afterDigest: digest(testSource),
          testId: digest(testSource.slice(originalTest.length)),
          id: digest(diff),
        },
      };
    },
    property: async () => ({ seed: 1729, original: sample, mutant: sample }),
  };
  const read = mock<Publisher["read"]>(async (expected) => {
    const { round } = ctx.current();
    return decision(expected, round, outcome === "ready" && round === 2);
  });
  const repo = local(ctx, originalTest);
  const wait = mock<NonNullable<Publisher["wait"]>>(never);
  const run = (active = work, signal = new AbortController().signal) =>
    publishStudy(
      active,
      study,
      {
        ...remote,
        ...repo,
        read,
        wait,
        revise: (...args) => repair(...args, ports, active),
      },
      signal,
    );
  return { ...ctx, generate, read, wait, run, ports };
}

function decision(e: Expected, round: number, ready: boolean): Gate {
  const status = ready ? "ready" : "failed";
  return gateSchema.parse({
    pr: e.pr,
    base: e.base,
    head: e.head,
    branch: e.branch,
    status,
    url: "https://github.com/tutankhAman/date-fns/pull/" + e.pr,
    checks: workflows.map(([name], i) => ({
      name,
      status: "ready",
      runId: round * 10 + i + 1,
      attempt: 1,
    })),
    sonar: {
      status,
      url: dashboard(e.pr),
      revision: e.head,
      findings: ready
        ? []
        : [
            {
              path: e.paths[0],
              rule: "typescript:S" + (1234 + round),
              line: 4,
            },
          ],
    },
  });
}

function repairEngine(ctx: Awaited<ReturnType<typeof rounds>>) {
  const { vault, shiftId, study, work } = ctx;
  // The sandbox starts its shift directly through Queue, before Engine boots.
  vault.db
    .query("INSERT INTO worker_origins(shiftId,origin) VALUES(?,?)")
    .run(shiftId, fingerprint(vault.root));
  const now = work.options.now;
  const unit: Unit = async () => study;
  unit.publish = async (active, _, drain) => {
    await ctx.run(active, drain);
  };
  return new Engine(
    vault,
    {
      prepare: async () => unit,
      checkDraft: async () => {},
      reap: async () => 0,
      save: async () => {},
    },
    { now, elapsed: now },
  );
}

test.each([
  { attempt: 1, extra: [] },
  { attempt: 2, extra: ["getMonth"] },
])(
  "a cutoff during repair $attempt keeps the original verified study in the report",
  async ({ attempt, extra }) => {
    const ctx = await rounds("failed", extra);
    const { queue, vault, shiftId, study, work, ports, generate } = ctx;
    const now = work.options.now;
    ctx.tick(work.lease.deadline - now() - 105_001);
    ports.verifyBase = async () => {
      if (ctx.current().round + 1 === attempt) ctx.tick(1);
    };
    const engine = repairEngine(ctx);
    try {
      await engine.boot();
      await engine.idle();
      const ref = fingerprint(study);
      expect(ctx.current()).toMatchObject({
        state: "failed",
        round: attempt - 1,
        pr: 7,
      });
      expect(work.lease.deadline - now()).toBe(105_000);
      expect(generate).toHaveBeenCalledTimes(attempt - 1);
      expect(
        queue.ledger.intent(shiftId, "0.repair." + attempt + ".engineer"),
      ).toBeUndefined();
      expect(queue.ledger.ref(shiftId, "0.publish")).toBe(ref);
      expect(
        queue
          .events(shiftId)
          .slice(-4)
          .map((e) => [e.kind, e.outcome, e.slot]),
      ).toEqual([
        ["state", "skipped", 0],
        ["scope", "succeeded", 0],
        ["state", "succeeded", 0],
        ["state", "succeeded", 0],
      ]);
      const view = await createReportReader(queue, vault)(shiftId);
      expect(view.report).toMatchObject({
        state: "partial",
        reason: "deadline",
        accepted: 1,
        remaining: extra.length,
        totals: { requests: attempt - 1, reservedRequests: 0, prs: 1 },
      });
      expect(view.proof(0, study.finding!.mutation.id).studyRef).toBe(ref);
    } finally {
      await engine.close();
    }
  },
);

test.each(["done", "held"] as const)(
  "a repair budget stop preserves the original proof when the only request is %s",
  async (state) => {
    const ctx = await rounds("failed", ["getMonth"], 1);
    const { queue, vault, shiftId, study, generate, ports } = ctx;
    const verify = mock(async () => {});
    ports.verifyBase = verify;
    const held = state === "held";
    if (held) generate.mockRejectedValueOnce(Error("Missing response"));
    const engine = repairEngine(ctx);
    try {
      await engine.boot();
      await engine.idle();
      expect(ctx.current()).toMatchObject({
        state: "failed",
        round: held ? 0 : 1,
      });
      expect(verify).toHaveBeenCalledTimes(1);
      expect(generate).toHaveBeenCalledTimes(1);
      expect(queue.ledger.intent(shiftId, "0.repair.1.engineer")?.state).toBe(
        state,
      );
      expect(
        queue.ledger.intent(shiftId, "0.repair.2.engineer"),
      ).toBeUndefined();
      expect(queue.events(shiftId).some((event) => event.slot > 0)).toBeFalse();
      const view = await createReportReader(queue, vault)(shiftId);
      expect(view.report.totals).toMatchObject({
        requests: held ? 0 : 1,
        reservedRequests: held ? 1 : 0,
        unknown: held ? 1 : 0,
        prs: 1,
      });
      expect(view.report.reason).toBe("budget");
      expect(view.report.accepted).toBe(1);
      expect(view.report.remaining).toBe(1);
      expect(view.report.state).toBe("partial");
      expect(view.proof(0, study.finding!.mutation.id).studyRef).toBe(
        fingerprint(study),
      );
    } finally {
      await engine.close();
    }
  },
);

test.each(["ready", "failed"] as const)(
  "two verified revisions finish %s on one draft without a third attempt",
  async (outcome) => {
    const ctx = await rounds(outcome);
    const {
      book,
      shiftId,
      identity,
      change,
      work,
      queue,
      read,
      generate,
      remote,
      run,
    } = ctx;
    const last = await run();
    const rows = book.entries(shiftId);
    expect(last).toEqual(rows[2]);
    expect(rows.map((e) => e.state)).toEqual(["failed", "failed", outcome]);
    expect(new Set(rows.map((e) => e.head)).size).toBe(3);
    const prior = [change.base, rows[0].head, rows[1].head];
    for (const [i, row] of rows.entries()) {
      expect(row).toMatchObject({
        round: i,
        parent: prior[i],
        pr: 7,
        key: identity.key,
      });
      const saved = gateSchema.parse(work.read(row.gateRef!));
      expect(saved).toMatchObject({
        status: row.state,
        head: row.head,
        sonar: { revision: row.head },
      });
      const proof = parseStudy(work.read(row.studyRef));
      expect(proof.finding?.proof.verdict).toBe("verified");
      expect(proof.finding?.mutation.id).toBe(change.mutationIds[0]);
      const [published, owner] = remote.push.mock.calls[i];
      expect(owner).toEqual(identity);
      expect(published.head).toEqual(row.head);
      expect(published.proofs[0].studyDigest).toBe(row.studyRef);
      expect(read.mock.calls[i][0]).toEqual({
        base: change.base,
        pr: 7,
        branch: identity.branch,
        marker: identity.marker,
        head: row.head,
        paths: [change.path],
      });
      if (i < 2) {
        const [mutation, feedback] = generate.mock.calls[i];
        expect(mutation.id).toBe(proof.finding!.mutation.id);
        expect(JSON.parse(feedback!)).toMatchObject({
          previous: proof.proposal!.proposal,
          findings: saved.sonar.findings,
        });
      }
    }
    expect(remote.create).toHaveBeenCalledTimes(1);
    expect(remote.push).toHaveBeenCalledTimes(3);
    expect(read).toHaveBeenCalledTimes(3);
    expect(generate).toHaveBeenCalledTimes(2);
    expect(queue.ledger.totals(shiftId)).toMatchObject({
      requests: 2,
      tokens: 72,
      unknown: 0,
      prs: 1,
      reservedRequests: 0,
    });
    expect(work.ref("repair.3.engineer")).toBeFalsy();
  },
);

test("an old passing gate cannot clear a later repair", async () => {
  const { change, read, run, current, remote, generate } = await rounds();
  read.mockImplementationOnce(async (e) => decision(e, 0, false));
  read.mockImplementationOnce(async (e) =>
    decision({ ...e, head: change.head }, 0, true),
  );
  await expect(run()).rejects.toThrow("Mismatched gate");
  expect(current()).toMatchObject({ round: 1, state: "draft", gateRef: null });
  expect(remote.create).toHaveBeenCalledTimes(1);
  expect(remote.push).toHaveBeenCalledTimes(2);
  expect(generate).toHaveBeenCalledTimes(1);
});

test("a new human commit during verification stops the repair push", async () => {
  const { work, run, setState, remote, generate } = await rounds();
  work.options.boundary = (at, key) => {
    if (at === "after-result" && key === "repair.1.verify")
      setState({ state: "draft", pr: 7, head: "9".repeat(40) });
  };
  expect(await run()).toMatchObject({ state: "conflict", round: 1 });
  expect(remote.push).toHaveBeenCalledTimes(1);
  expect(remote.create).toHaveBeenCalledTimes(1);
  expect(generate).toHaveBeenCalledTimes(1);
});

test.each([true, false])(
  "a pause after charging resumes the pending proof without paying twice (drain signaled %s)",
  async (drain) => {
    const {
      work,
      queue,
      shiftId,
      run,
      generate,
      remote,
      current,
      vault,
      tick,
      read,
      change,
    } = await rounds();
    const stop = new AbortController();
    const pause = Error("Pause at the saved generation");
    const now = work.options.now;
    work.options.boundary = (at, key) => {
      if (at === "after-result" && key === "repair.1.engineer") {
        queue.act(
          "pause",
          shiftId,
          "pause",
          queue.get(shiftId).revision,
          now(),
        );
        if (drain) stop.abort(pause);
      }
    };
    const publication = run(work, stop.signal);
    if (drain) await expect(publication).rejects.toBe(pause);
    else await expect(publication).rejects.toThrow("Shift state changed");
    expect(
      queue
        .events(shiftId)
        .some((e) => e.message.startsWith("Repair unverified")),
    ).toBeFalse();
    expect(queue.get(shiftId).state).toBe("pausing");
    expect(current()).toMatchObject({ round: 0, state: "failed", pr: 7 });
    expect(work.ref("repair.1.engineer")).toBeTruthy();
    expect(work.ref("repair.1.patch")).toBeFalsy();
    expect(queue.ledger.totals(shiftId)).toMatchObject({
      requests: 1,
      tokens: 36,
      prs: 1,
      unknown: 0,
    });
    tick(1);
    queue.restart(now());
    expect(queue.get(shiftId).state).toBe("paused");
    tick(1);
    queue.act("resume", shiftId, "resume", queue.get(shiftId).revision, now());
    const next = new Work(
      queue,
      vault,
      queue.move(shiftId, "prepared", now()),
      { now },
    );
    expect(await run(next)).toMatchObject({ round: 2, state: "ready", pr: 7 });
    const heads = remote.push.mock.calls.map(([item]) => item.head);
    expect(read.mock.calls.map(([item]) => item.head)).toEqual([
      change.head,
      ...heads,
    ]);
    expect(remote.create).toHaveBeenCalledTimes(1);
    expect(remote.push).toHaveBeenCalledTimes(3);
    expect(generate).toHaveBeenCalledTimes(2);
    expect(queue.ledger.totals(shiftId)).toMatchObject({
      requests: 2,
      tokens: 72,
      prs: 1,
      unknown: 0,
    });
  },
);

function delayed(e: Expected, previous: string | null): Gate {
  const gate = decision(e, 1, true);
  return {
    ...gate,
    status: "stale",
    checks: gate.checks.map((c) => ({
      ...c,
      status: "stale",
      runId: null,
      attempt: null,
    })),
    sonar: { ...gate.sonar, status: "stale", revision: previous },
  };
}

test("a repair waits for GitHub and Sonar to catch up before spending the next attempt", async () => {
  const { run, read, wait, change, current, tick, generate, remote } =
    await rounds();
  read.mockImplementationOnce(async (e) => decision(e, 0, false));
  read.mockImplementationOnce(async (e) => {
    const old = delayed(e, null);
    return { ...old, sonar: { ...old.sonar, status: "missing" } };
  });
  read.mockImplementationOnce(async (e) => delayed(e, change.head));
  read.mockImplementationOnce(async (e) => ({
    ...delayed(e, change.head),
    checks: decision(e, 1, true).checks,
  }));
  read.mockImplementationOnce(async (e) => {
    const failed = decision(e, 1, false);
    failed.checks[0].status = "pending";
    failed.sonar.findings = [];
    return failed;
  });
  const states: string[] = [];
  wait.mockImplementation(async (ms) => {
    states.push(current().state);
    expect(generate).toHaveBeenCalledTimes(1);
    tick(ms);
  });
  expect(await run()).toMatchObject({ round: 2, state: "ready" });
  expect(states).toEqual(["stale", "stale", "stale", "failed"]);
  expect(wait.mock.calls.map(([ms]) => ms)).toEqual([
    5000, 10000, 15000, 20000,
  ]);
  const heads = remote.push.mock.calls.map(([item]) => item.head);
  expect(read.mock.calls.map(([item]) => item.head)).toEqual([
    heads[0],
    ...Array(5).fill(heads[1]),
    heads[2],
  ]);
  expect(generate).toHaveBeenCalledTimes(2);
  expect(JSON.parse(generate.mock.calls[1][1]!).findings).toMatchObject([
    { rule: "typescript:S1235" },
  ]);
});

test("persistent previous-head evidence remains stale after the existing polling budget", async () => {
  const { run, read, wait, change, tick, generate } = await rounds();
  read.mockImplementation(async (e) =>
    e.head === change.head ? decision(e, 0, false) : delayed(e, change.head),
  );
  wait.mockImplementation(async (ms) => tick(ms));
  expect(await run()).toMatchObject({ state: "stale", round: 1 });
  expect(wait).toHaveBeenCalledTimes(9);
  expect(read).toHaveBeenCalledTimes(11);
  expect(generate).toHaveBeenCalledTimes(1);
});

test.each(["moved", "unrelated", "wrong workflow", "unavailable"])(
  "a repaired draft stops immediately on %s evidence",
  async (kind) => {
    const { run, read, wait, change, generate } = await rounds();
    read.mockImplementationOnce(async (e) => decision(e, 0, false));
    read.mockImplementationOnce(async (e) => {
      const gate = delayed(e, change.head);
      if (kind === "moved") gate.sonar.revision = null;
      if (kind === "unrelated") gate.sonar.revision = "f".repeat(40);
      if (kind === "wrong workflow")
        Object.assign(gate.checks[0], { runId: 9, attempt: 1 });
      if (kind === "unavailable") gate.checks[0].status = "unavailable";
      return gate;
    });
    expect(await run()).toMatchObject({ state: "stale", round: 1 });
    expect(wait).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledTimes(2);
    expect(generate).toHaveBeenCalledTimes(1);
  },
);

test("unavailable authorization after the first review blocks repair before model spend", async () => {
  const ctx = await rounds();
  const readGate = ctx.read.getMockImplementation()!;
  ctx.read.mockImplementationOnce(async (expected) => {
    ctx.remote.authorize.mockRejectedValueOnce(Error("Unavailable"));
    return readGate(expected);
  });
  expect(await ctx.run()).toMatchObject({ round: 0, state: "failed" });
  expect(ctx.generate).not.toHaveBeenCalled();
  expect(ctx.remote.push).toHaveBeenCalledTimes(1);
});

test("a changed fork after review reaches the controller without another repair", async () => {
  const ctx = await rounds();
  ctx.read.mockImplementationOnce(async (expected) => {
    ctx.remote.authorize.mockRejectedValueOnce(new ForkBaseError());
    return decision(expected, 0, false);
  });
  await expect(ctx.run()).rejects.toThrow(ForkBaseError);
  expect(ctx.current()).toMatchObject({ round: 0, state: "failed" });
  expect(ctx.generate).not.toHaveBeenCalled();
  expect(ctx.remote.push).toHaveBeenCalledTimes(1);
});

test("fork drift during the repair baseline leaves no model reservation", async () => {
  const ctx = await rounds();
  ctx.ports.verifyBase = async () => {
    throw Error("private");
  };
  await expect(ctx.run()).rejects.toThrow("preflight");
  expect(ctx.work.failure).toBe("preflight");
  expect(ctx.generate).not.toHaveBeenCalled();
  expect(ctx.current()).toMatchObject({ round: 0, state: "failed" });
  expect(ctx.queue.ledger.totals(ctx.shiftId)).toMatchObject({
    requests: 0,
    reservedRequests: 0,
    unknown: 0,
    prs: 1,
  });
});
