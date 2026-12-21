import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import type {
  ModelProvider,
  OmegaDurableTaskJournalStore,
} from "@future-agi/omega-core";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { digest } from "../../../contracts/src";
import { runTrialGraph, type TrialHandlers } from "../trial-graph";
import {
  durableOmega,
  omegaSql,
  DurableStateError,
  type DurableConfig,
} from "./index";

let root: string;
let db: Database;
function open() {
  return new Database(join(root, "state.sqlite"), {
    create: true,
    strict: true,
  });
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "omega-test-"));
  db = open();
  db.exec(omegaSql);
});
afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

const input = "isWithinInterval · UTC";
const sessionId = digest("session");
const order = [
  "planner",
  "scan",
  "investigator",
  "engineer",
  "verify",
  "publish",
];

function fixture() {
  const refs = new Map<string, string>();
  const calls: string[] = [];
  function complete(node: string) {
    calls.push(node);
    const ref = digest(node);
    refs.set(node, ref);
    return ref;
  }
  const provider: ModelProvider = {
    id: "local",
    supports: ["text"],
    async generate({ agent }) {
      complete(agent.id);
      return { content: agent.id === "planner" ? "boundary" : "1" };
    },
  };
  const handlers: TrialHandlers = {
    async scan() {
      return { ref: complete("scan"), candidates: ["end of interval"] };
    },
    async engineer() {
      return complete("engineer");
    },
    async verify() {
      return complete("verify");
    },
    async publish() {
      return complete("publish");
    },
  };
  const config: DurableConfig = {
    runId: digest("run"),
    sessionId,
    inputDigest: digest("input"),
    generation: 1,
    assertActive() {},
    refFor: (node) => refs.get(node),
    checkpointed() {},
  };
  const run = (opts: Partial<DurableConfig> = {}, drain?: AbortSignal) =>
    runTrialGraph(input, sessionId, provider, handlers, {
      ...durableOmega(db, { ...config, ...opts }),
      drain,
    });
  async function pause(step: number) {
    const drain = new AbortController();
    expect(
      await run(
        {
          checkpointed(_, current) {
            if (current === step) drain.abort();
          },
        },
        drain.signal,
      ),
    ).toEqual({ status: "paused" });
  }
  return { refs, calls, provider, handlers, config, run, pause };
}

test("a fresh connection resumes a drained workflow without repeating completed nodes", async () => {
  const { calls, run, pause } = fixture();
  await pause(2);
  expect(calls).toEqual(order.slice(0, 2));
  db.close();
  db = open();
  expect(await run({ generation: 2 })).toEqual({
    status: "succeeded",
    ref: digest("publish"),
  });
  expect(calls).toEqual(order);
});

const failure = /^Omega trial failed$/;

test("a finished checkpoint resumes as finished with a separate last sequence", async () => {
  const { run, calls, config } = fixture();
  const boundaries: string[] = [];
  const events: string[] = [];
  await run({
    boundary(stage, seq) {
      boundaries.push(stage + " " + seq);
    },
    checkpointed(seq, step, phase) {
      events.push([seq, step, phase].join(" "));
    },
  });
  expect(events.slice(-2)).toEqual(["8 7 after_superstep", "9 7 finished"]);
  expect(boundaries).toEqual(
    events.flatMap((_, i) => [
      "before-checkpoint " + (i + 1),
      "after-checkpoint " + (i + 1),
    ]),
  );
  const options = durableOmega(db, config);
  if (!options.journal) throw Error("Expected journal");
  const store: OmegaDurableTaskJournalStore = options.journal.store;
  expect(
    (await store.list({ status: "succeeded" }))
      .map((r) => r.metadata?.workflowNodeId)
      .sort(),
  ).toEqual(["engineer", "publish", "scan", "verify"]);
  await run({ generation: 2 });
  expect(calls).toEqual(order);
});

test("a checkpoint and its event roll back together then a journal hit avoids repeating scan", async () => {
  const { run, calls } = fixture();
  db.run("CREATE TABLE events (seq INTEGER PRIMARY KEY)");
  await expect(
    run({
      checkpointed(seq) {
        db.run("INSERT INTO events VALUES (?)", [seq]);
        if (seq === 3) throw Error("private");
      },
    }),
  ).rejects.toThrow(failure);
  for (const table of ["events", "omega_checkpoints"])
    expect(db.query(`SELECT seq FROM ${table} ORDER BY seq`).values()).toEqual([
      [1],
      [2],
    ]);
  expect(calls).toEqual(["planner", "scan"]);
  await run({ generation: 2 });
  expect(calls).toEqual(order);
});

test("a corrupted snapshot falls back to a recent intact checkpoint, never an unbounded restart", async () => {
  const { run, calls, config, pause } = fixture();
  await pause(2);
  db.run("UPDATE omega_checkpoints SET payload='broken' WHERE seq=3");
  expect(durableOmega(db, config).checkpoint?.superstep).toBe(1);
  await run({ generation: 2 });
  expect(calls).toEqual(order);
  db.run("UPDATE omega_checkpoints SET checksum='bad' WHERE seq>=8");
  expect(() => durableOmega(db, { ...config, generation: 3 })).toThrow(
    DurableStateError,
  );
});

test("changed session, input, workflow version or committed job cannot silently roll back", async () => {
  const { config, refs, pause } = fixture();
  await pause(4);
  for (const change of [
    { sessionId: digest("other") },
    { inputDigest: digest("other") },
  ]) {
    expect(() => durableOmega(db, { ...config, ...change })).toThrow(
      DurableStateError,
    );
  }
  for (const node of ["planner", "scan", "engineer"]) {
    refs.set(node, digest("other"));
    expect(() => durableOmega(db, config)).toThrow(DurableStateError);
    refs.set(node, digest(node));
  }
  db.run("UPDATE omega_runs SET version='future'");
  expect(() => durableOmega(db, config)).toThrow(DurableStateError);
});

test("a completed agent result cannot be rebound while its next checkpoint is pending", async () => {
  const { run, refs, calls } = fixture();
  await expect(
    run({
      boundary(stage, seq) {
        if (stage === "after-checkpoint" && seq === 2)
          refs.set("planner", digest("other"));
      },
    }),
  ).rejects.toThrow(failure);
  expect(calls).toEqual(["planner"]);
  expect(db.query("SELECT seq FROM omega_runs").values()).toEqual([[2]]);
});

test("an expired owner cannot continue after its successor takes the next generation", async () => {
  const { config, provider, handlers, calls, pause } = fixture();
  await pause(2);
  const old = durableOmega(db, config);
  durableOmega(db, { ...config, generation: 2 });
  expect(() => durableOmega(db, config)).toThrow(DurableStateError);
  await expect(
    runTrialGraph(input, sessionId, provider, handlers, old),
  ).rejects.toThrow(failure);
  expect(calls).toEqual(["planner", "scan"]);
});

test.each([true, false])(
  "an interrupted tool resumes with a committed result = %s",
  async (committed) => {
    const { run, handlers, calls, refs } = fixture();
    let active = true;
    const execute = handlers.engineer;
    handlers.engineer = async (...args) => {
      active = false;
      if (committed) return execute(...args);
      throw Error("private");
    };
    await expect(
      run({
        assertActive() {
          if (!active) throw Error("lost claim");
        },
      }),
    ).rejects.toThrow(failure);
    const read = db.query(
      "SELECT status,generation FROM omega_journal WHERE node='engineer'",
    );
    expect(read.values()).toEqual([["started", 1]]);
    handlers.engineer = async (...args) =>
      refs.get("engineer") ?? execute(...args);
    await run({ generation: 2 });
    expect(read.values()).toEqual([["succeeded", 2]]);
    expect(calls).toEqual(order);
  },
);

test("a terminal tool failure is recorded without raw diagnostics and never reissued", async () => {
  const { config, run, handlers } = fixture();
  handlers.scan = async () => {
    throw Error("private");
  };
  await expect(run()).rejects.toThrow(failure);
  expect(db.query("SELECT status FROM omega_journal").values()).toEqual([
    ["failed"],
  ]);
  const rows = db
    .query(
      "SELECT payload FROM omega_checkpoints UNION ALL SELECT payload FROM omega_journal",
    )
    .values();
  expect(JSON.stringify(rows)).not.toContain("private");
  expect(() => durableOmega(db, config)).toThrow(DurableStateError);
});

test("missing or corrupted tool evidence stops a checkpoint from advancing", async () => {
  const { config, handlers, run, refs } = fixture();
  const scan = handlers.scan;
  handlers.scan = async (focus) => {
    const result = await scan(focus);
    refs.delete("scan");
    return result;
  };
  await expect(run()).rejects.toThrow(failure);
  expect(
    db
      .query(
        "SELECT MAX(superstep) FROM omega_checkpoints WHERE phase='after_superstep'",
      )
      .values(),
  ).toEqual([[1]]);
  db.run("UPDATE omega_journal SET payload='private'");
  expect(() => durableOmega(db, config)).toThrow(DurableStateError);
});
