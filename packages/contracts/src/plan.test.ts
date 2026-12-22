import { expect, test } from "bun:test";
import {
  fingerprint,
  forkBase,
  target,
  planSchema,
  trialPlan,
  workAt,
  workCount,
} from "./index";

test("an explicit regional subset can shrink in selected zones without repeating work", () => {
  const plan = {
    ...trialPlan("add"),
    mode: "shift" as const,
    modules: ["add", "isAfter", "differenceInDays", "getYear"],
    timezones: ["UTC", "America/New_York", "Europe/Paris", "Asia/Tokyo"],
    regionalModules: ["getYear", "differenceInDays", "add"],
    zoneModules: {
      "America/New_York": ["add"],
      "Asia/Tokyo": ["differenceInDays", "getYear"],
    },
  };
  const parsed = planSchema.parse(plan);
  expect(parsed).toEqual(plan);
  expect(workCount(parsed)).toBe(10);
  expect(Array.from({ length: 10 }, (_, i) => workAt(parsed, i))).toEqual([
    ...plan.modules.map((module) => ({ module, timezone: "UTC" })),
    { module: "add", timezone: "America/New_York" },
    ...plan.regionalModules.map((module) => ({
      module,
      timezone: "Europe/Paris",
    })),
    { module: "differenceInDays", timezone: "Asia/Tokyo" },
    { module: "getYear", timezone: "Asia/Tokyo" },
  ]);
  for (const i of [-1, 1.5, 10, NaN, Infinity])
    expect(() => workAt(parsed, i)).toThrow();
  for (const zoneModules of [
    {},
    null,
    [],
    { UTC: ["add"] },
    { "Asia/Tokyo": [] },
    { "Asia/Tokyo": ["add", "add"] },
    { "Asia/Tokyo": ["isAfter"] },
    { "Asia/Tokyo": ["other"] },
    { "Asia/Seoul": ["add"] },
    { "asia/tokyo": ["add"] },
    { XX: ["add"] },
  ])
    expect(planSchema.safeParse({ ...plan, zoneModules }).success).toBeFalse();
  for (const overrides of [
    { target },
    { output: "draft", prLimit: 1 },
    { regionalModules: undefined },
  ])
    expect(planSchema.safeParse({ ...plan, ...overrides }).success).toBeFalse();
});

test("an exhausted fork read and an uncertain model request need independent opt-ins", () => {
  const plan = {
    ...trialPlan("addDays"),
    mode: "shift",
    onForkUnavailable: "scan",
  } as const;
  expect(planSchema.parse(plan)).toEqual(plan);
  const both = { ...plan, onUncertainModel: "scan" } as const;
  expect(planSchema.parse(both)).toEqual(both);
  for (const change of [
    { mode: "trial" },
    { target },
    { output: "draft", prLimit: 1 },
    { onForkUnavailable: "retry" },
    { onForkUnavailable: null },
  ])
    expect(planSchema.safeParse({ ...plan, ...change }).success).toBeFalse();
});

test("a local schedule must opt in to scanning after an uncertain model call", () => {
  const initial = { ...trialPlan("addDays"), mode: "shift" as const };
  const candidate = { ...initial, onUncertainModel: "scan" as const };
  const parsed = planSchema.parse(candidate);
  expect(parsed).toEqual(candidate);
  expect(fingerprint(parsed)).not.toBe(fingerprint(initial));
  expect(planSchema.parse(initial)).toEqual(initial);
  for (const change of [
    { mode: "trial" },
    { output: "draft", prLimit: 1 },
    { target },
    { onUncertainModel: "retry" },
    { onUncertainModel: null },
  ])
    expect(
      planSchema.safeParse({ ...candidate, ...change }).success,
    ).toBeFalse();
});

test("a bounded trial needs one scope and no GitHub permissions", () => {
  const plan = trialPlan("isWithinInterval");
  expect(plan).toMatchObject({
    mode: "trial",
    output: "local",
    target: { ...target, baseSha: forkBase },
    timezones: ["UTC"],
    durationSec: 300,
    requestLimit: 3,
    prLimit: 0,
  });
  expect(workCount(plan)).toBe(1);
  for (const change of [
    { timezones: [] },
    { timezones: ["UTC", "Pacific/Apia"] },
    { output: "draft", prLimit: 1 },
    { durationSec: 301 },
    { tokenLimit: 0 },
    { requestLimit: 4 },
    { shiftId: crypto.randomUUID() },
    { extra: true },
  ])
    expect(planSchema.safeParse({ ...plan, ...change }).success).toBe(false);
});

test("each calendar observation has a stable index and unrelated modules run once", () => {
  const plan = planSchema.parse({
    ...trialPlan("add"),
    mode: "shift",
    modules: ["add", "isAfter", "differenceInDays"],
    timezones: ["UTC", "America/New_York", "Australia/Lord_Howe"],
    regionalModules: ["differenceInDays", "add"],
  });
  expect(workCount(plan)).toBe(7);
  expect(workAt(plan, 1)).toEqual({ module: "isAfter", timezone: "UTC" });
  expect(workAt(plan, 3)).toEqual({
    module: "differenceInDays",
    timezone: "America/New_York",
  });
  expect(workAt(plan, 6)).toEqual({
    module: "add",
    timezone: "Australia/Lord_Howe",
  });
  for (const slot of [7, -1, NaN, 1.1])
    expect(() => workAt(plan, slot)).toThrow();
  for (const change of [
    { timezones: ["UTC", "utc"] },
    { timezones: ["bad/timezone"] },
    { regionalModules: ["unknown"] },
    { regionalModules: [] },
    { regionalModules: ["add", "add"] },
    { output: "draft", prLimit: 0 },
  ])
    expect(planSchema.safeParse({ ...plan, ...change }).success).toBe(false);
  const all = planSchema.parse({ ...plan, regionalModules: undefined });
  expect(workCount(all)).toBe(9);
  expect(workAt(all, 8)).toEqual({
    module: "differenceInDays",
    timezone: "Australia/Lord_Howe",
  });
});

test("plans distinguish the fork workflow update from the immutable study source", () => {
  expect(target.baseSha).toBe("a9739fb3e5384a810e90d7376446f6d84ecc5029");
  const plan = trialPlan("isWithinInterval");
  expect(forkBase).toBe("bc035107682cc34165ac243c7851834c92256c8c");
  for (const baseSha of [target.baseSha, forkBase] as const) {
    const record = { ...plan, target: { ...target, baseSha } };
    const parsed = planSchema.parse(record);
    expect(parsed).toEqual(record);
    expect(JSON.stringify(parsed)).toBe(JSON.stringify(record));
  }
  expect(
    planSchema.safeParse({
      ...plan,
      target: { ...target, baseSha: "a".repeat(40) },
    }).success,
  ).toBeFalse();
});

test("the local two-module plan pins the same base as trials and forbids writes", async () => {
  const value = await Bun.file(
    new URL("../../../deploy/local-plan.json", import.meta.url),
  ).json();
  expect(planSchema.parse(value)).toMatchObject({
    target: trialPlan("isWithinInterval").target,
    modules: ["isWithinInterval", "differenceInDays"],
    output: "local",
    mode: "shift",
    prLimit: 0,
    requestLimit: 6,
  });
  expect(value.target.baseSha).toBe(forkBase);
});
