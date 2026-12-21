import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { orderModules } from "../../../packages/adapters/src/ranking";
import { missing } from "../../../packages/adapters/src/signals";
import {
  fingerprint,
  forkBase,
  target,
  trialPlan,
} from "../../../packages/contracts/src";
import { Queue } from "../../../packages/storage/src/shifts/queue";
import { openVault, type Vault } from "../../../packages/storage/src/vault";
import { example } from "../../../packages/workflows/src/bundle/example";
import type { Study } from "../../../packages/workflows/src/bundle";
import { migrations } from "./scope";
import { Work } from "./work";
import { loadRanking, priorSurvivors, validateRanking } from "./schedule";

let root: string, vault: Vault, q: Queue, now: number;
const name = "isWithinInterval";
const plan = {
  ...trialPlan(name),
  mode: "shift" as const,
  modules: [name, "getMonth"],
};
const available = {
  ...missing,
  status: "available",
  revision: forkBase,
  complexity: 3,
} as const;
const ranking = orderModules(
  plan.modules.map((module, changes) => ({
    module,
    signals: available,
    changes,
    survivors: null,
  })),
);

beforeEach(() => {
  root = mkdtempSync(join(import.meta.dir, ".schedule-"));
  vault = openVault(root, migrations);
  q = new Queue(vault.db);
  now = 1000;
});
afterEach(() => {
  vault.close();
  rmSync(root, { recursive: true, force: true });
});
function start() {
  return q.get(q.start("next", plan, ++now).shiftId);
}
async function save(studies: Study[], draft = false) {
  const { shiftId } = q.start(
    "prior-" + now,
    {
      ...plan,
      modules: [name],
      timezones: ["UTC", "Asia/Kolkata"].slice(0, studies.length),
      ...(draft ? { output: "draft", prLimit: 1 } : {}),
    },
    ++now,
    draft,
  );
  let lease = q.move(shiftId, "prepared", ++now);
  for (const study of studies) {
    const work = new Work(q, vault, lease, { now: () => now });
    const result = await work.perform(
      { key: "publish", role: "publisher", input: {}, summary: "Save study" },
      async () => ({ ...study, ...work.scope }),
    );
    lease = q.settle(lease, ++now, { ref: fingerprint(result) });
  }
  q.move(shiftId, "finish", ++now);
  return shiftId;
}

test("select the latest local result once per module and prefer its primary timezone", async () => {
  const { study } = await example();
  const unresolved = { ...study, proposal: null, finding: null };
  await save([study]);
  await save([unresolved, study]);
  expect(await priorSurvivors(vault, q, start())).toEqual({
    isWithinInterval: 1,
  });
});

test("exclude verified and killed mutations, even when an earlier run found unresolved survivors", async () => {
  const { study } = await example();
  await save([{ ...study, proposal: null, finding: null }]);
  await save([study]);
  expect(await priorSurvivors(vault, q, start())).toEqual({
    isWithinInterval: 0,
  });
});

test("unrelated revisions, invalid studies and missing history stay unknown", async () => {
  const { study } = await example();
  const old = await save([study]);
  vault.db
    .query(
      "UPDATE shifts SET plan=json_set(plan,'$.target.baseSha',?) WHERE shiftId=?",
    )
    .run("a".repeat(40), old);
  await save([{ ...study, proposal: null }]);
  const active = start();
  expect(await priorSurvivors(vault, q, active)).toEqual({});
  await expect(
    priorSurvivors(vault, q, active, AbortSignal.abort()),
  ).rejects.toThrow();
});

test("recover and validate the pinned ranking, including the approved and effective order", () => {
  const active = start();
  const ref = vault.write(ranking),
    order = ranking.rows.map((r) => r.module);
  const s = q.pinSchedule(active, { ref, order }, ++now);
  expect(loadRanking(vault, s)).toEqual(ranking);
  expect(() => loadRanking(vault, active)).toThrow();
  expect(() =>
    loadRanking(vault, { ...s, schedule: { ref, order: plan.modules } }),
  ).toThrow();
  expect(() =>
    validateRanking({ ...active, plan: { ...plan, modules: order } }, ranking),
  ).toThrow();
  expect(() =>
    validateRanking({ ...active, plan: { ...plan, modules: [name] } }, ranking),
  ).toThrow("length");
});

test("the schedule must match its plan even when both revisions are recognized", () => {
  const active = start();
  const current = active;
  const legacy = { ...active, plan: { ...plan, target } };
  const rows = (revision: string) =>
    orderModules(
      plan.modules.map((module, changes) => ({
        module,
        signals: { ...available, revision },
        changes,
        survivors: null,
      })),
    );
  const oldRanking = rows(target.baseSha);
  expect(() => validateRanking(current, oldRanking)).toThrow("SonarQube");
  const newRanking = rows(forkBase);
  expect(validateRanking(current, newRanking)).toEqual(newRanking);
  expect(validateRanking(legacy, oldRanking)).toEqual(oldRanking);
  expect(() => validateRanking(legacy, newRanking)).toThrow("SonarQube");
});

test("a full shift requires a measured, revision-matched signal for every approved module", () => {
  const s = start();
  for (const signals of [
    { ...missing, status: "unavailable", revision: null } as const,
    { ...missing, status: "stale", revision: "a".repeat(40) } as const,
    { ...available, complexity: null },
  ]) {
    const invalid = orderModules(
      plan.modules.map((module, index) => ({
        module,
        signals: index ? signals : available,
        changes: 0,
        survivors: null,
      })),
    );
    expect(() => validateRanking(s, invalid)).toThrow();
  }
});

test("mismatched results are ignored and historical scans yield to cancellation", async () => {
  const { study } = await example();
  for (let i = 0; i < 8; i++) await save([study]);
  const active = start();
  const wrong: Vault = { ...vault, read: <T>() => study as T };
  expect(await priorSurvivors(wrong, q, active)).toEqual({});
  const stop = new AbortController();
  const scan = priorSurvivors(wrong, q, active, stop.signal);
  stop.abort(Error("cancelled"));
  await expect(scan).rejects.toThrow("cancelled");
});

test("the next planner includes unresolved evidence from a completed draft shift", async () => {
  const { study } = await example();
  await save([study]);
  await save([{ ...study, proposal: null, finding: null }], true);
  expect(await priorSurvivors(vault, q, start())).toEqual({
    isWithinInterval: 1,
  });
});

test("the latest survivor count follows the unchanged study source across the fork update", async () => {
  const { study } = await example();
  await save([study]);
  const id = await save([{ ...study, proposal: null, finding: null }], true);
  const historical = { ...q.get(id).plan, target };
  const digest = fingerprint(historical);
  vault.db
    .query("UPDATE shifts SET plan=?, digest=? WHERE shiftId=?")
    .run(JSON.stringify(historical), digest, id);
  const current = start();
  expect(current.plan.target.baseSha).toBe(forkBase);
  expect(await priorSurvivors(vault, q, current)).toEqual({
    isWithinInterval: 1,
  });
  expect(q.get(id)).toMatchObject({ plan: historical, digest });
});
