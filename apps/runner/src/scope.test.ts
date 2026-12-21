import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  digest,
  fingerprint,
  trialPlan,
} from "../../../packages/contracts/src";
import { Queue } from "../../../packages/storage/src/shifts/queue";
import { openVault } from "../../../packages/storage/src/vault";
import { type Ports } from "../../../packages/workflows/src/investigate";
import type { ModelProvider } from "@future-agi/omega-core";
import { Engine, type Unit } from "./engine";
import { fixture } from "./fixtures/fault";
import { Work } from "./work";
import { migrations, runScope } from "./scope";

test("a pause at a real checkpoint resumes on the next tool and preserves both model charges", async () => {
  const root = mkdtempSync(join(import.meta.dir, ".scope-"));
  const v = openVault(root, migrations);
  const queue = new Queue(v.db);
  const { shiftId: id } = queue.start("trial", trialPlan("getMonth"), 1000);
  const s = queue.move(id, "prepared", 1050);
  const calls: string[] = [];
  const provider: ModelProvider = {
    id: "fixture",
    supports: ["text"],
    async generate({ agent }) {
      calls.push(agent.id);
      return {
        content: agent.id === "planner" ? "calendar" : "NONE",
        usage: { totalTokens: 50 },
      };
    },
  };
  const reportDigest = digest("report");
  const never = async () => {
    throw Error("Unexpected dispatch");
  };
  const ports: Ports = {
    test: async () => ({
      outcome: "passed",
      passed: 10,
      failed: 0,
      skipped: 0,
      reportDigest,
      detail: "",
    }),
    signals: async () => ({
      status: "unavailable",
      revision: null,
      complexity: null,
      issues: null,
      coverage: null,
      ncloc: null,
    }),
    scan: async () => {
      calls.push("scan");
      return { reportDigest, mutations: [] };
    },
    generate: never,
    patch: never,
    property: never,
  };
  const pause = new AbortController();
  try {
    const work = new Work(queue, v, s, { now: () => 1100 });
    const partial = await runScope(work, provider, ports, {
      drain: pause.signal,
      boundary: (stage) => {
        if (
          stage === "after-checkpoint" &&
          work.ref("planner") &&
          !pause.signal.aborted
        ) {
          queue.act("pause", id, "pause", 2, 1100);
          pause.abort();
        }
      },
    });
    expect(partial).toBeNull();
    expect(calls).toEqual(["planner"]);
    const cp = queue.status()?.checkpoint;
    expect(cp).toBeGreaterThanOrEqual(2);
    queue.move(id, "boundary", 1110);
    queue.act("resume", id, "resume", 4, 1120);
    const next = new Work(queue, v, queue.move(id, "prepared", 1150), {
      now: () => 1200,
    });
    const study = await runScope(next, provider, ports);
    expect(study?.module).toBe("getMonth");
    expect(fingerprint(study)).toEqual(work.ref("publish")!);
    expect(calls).toEqual(["planner", "scan", "investigator"]);
    expect(queue.ledger.totals(id)).toMatchObject({ requests: 2, tokens: 100 });
    expect(queue.status()?.latest).toMatchObject({
      kind: "checkpoint",
      message: "Omega finished",
      checkpoint: 9,
    });
    expect(await runScope(next, provider, ports)).toEqual(study);
    expect(calls).toHaveLength(3);
  } finally {
    v.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test.each([
  [1, false],
  [2, false],
  [3, false],
  [3, true],
] as const)(
  "pause during fork check %i (read failed %s) resumes the pending step without a duplicate charge",
  async (at, failed) => {
    const root = mkdtempSync(join(import.meta.dir, ".scope-"));
    const { vault, queue, run, calls } = fixture(root);
    let checks = 0;
    const engine = new Engine(vault, {
      reap: async () => 0,
      save: async () => {},
      prepare: async () => (work, drain) =>
        run(work, drain, async () => {
          if (++checks !== at) return;
          const { shiftId, revision } = queue.active()!;
          engine.act("pause", shiftId, "pause", revision);
          if (failed) throw Error("Read failed");
        }),
    });
    try {
      await engine.boot();
      const { shiftId } = engine.start("start", trialPlan("isWithinInterval"));
      await engine.idle();
      const paused = queue.get(shiftId);
      expect(paused.state).toBe("paused");
      expect(queue.ledger.totals(shiftId)).toMatchObject({
        requests: at - 1,
        reservedRequests: 0,
        unknown: 0,
      });
      expect(calls).not.toContain("engineer");
      if (at === 3)
        expect(
          vault.db
            .query("SELECT status FROM omega_journal WHERE node='engineer'")
            .values(),
        ).toEqual([["started"]]);
      engine.act("resume", shiftId, "resume", paused.revision);
      await engine.idle();
      expect(queue.get(shiftId).state).toBe("completed");
      expect(queue.ledger.totals(shiftId)).toMatchObject({
        requests: 3,
        reservedRequests: 0,
        unknown: 0,
      });
      expect(calls).toEqual(["planner", "scan", "investigator", "engineer"]);
      expect(checks).toBe(4);
    } finally {
      await engine.close();
      vault.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test.each(["engineer", "repair"])(
  "a failed %s preflight stops the shift and keeps previously committed proof",
  async (stage) => {
    const root = mkdtempSync(join(import.meta.dir, ".scope-"));
    const { vault, queue, run, calls } = fixture(root);
    let checks = 0;
    const verify = async () => {
      if (++checks === (stage === "repair" ? 4 : 3))
        throw Error("Fork unavailable");
    };
    const unit: Unit = (work, drain) => run(work, drain, verify);
    unit.publish = async (work) => {
      await work.perform(
        {
          key: "repair.1.engineer",
          charge: "tirion",
          role: "engineer",
          summary: "Revise the reported test",
          input: {},
        },
        async () => calls.push("repair"),
        verify,
      );
    };
    const engine = new Engine(vault, {
      checkDraft: async () => {},
      reap: async () => 0,
      save: async () => {},
      prepare: async () => unit,
    });
    try {
      await engine.boot();
      const { shiftId } = engine.start("start", {
        ...trialPlan("isWithinInterval"),
        mode: "shift",
        output: "draft",
        prLimit: 1,
        requestLimit: 4,
        timezones: ["UTC", "Europe/Paris"],
      });
      await engine.idle();
      const repair = stage === "repair";
      expect(queue.status(shiftId)).toMatchObject({
        state: repair ? "partial" : "failed",
        reason: "preflight",
        slot: 0,
        accepted: Number(repair),
        totals: { requests: repair ? 3 : 2, reservedRequests: 0, unknown: 0 },
      });
      expect(calls).toEqual([
        "planner",
        "scan",
        "investigator",
        ...(repair ? ["engineer"] : []),
      ]);
      if (repair) {
        const ref = queue.ledger.ref(shiftId, "0.publish");
        expect(ref).toBeDefined();
        expect(queue.results(shiftId)).toMatchObject([{ slot: 0, ref }]);
      }
    } finally {
      await engine.close();
      vault.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);
