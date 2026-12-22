import { expect, test } from "bun:test";
import {
  planSchema,
  target,
  workAt,
  workCount,
} from "../../../../packages/contracts/src";
import { initialDraft, presetFor } from "../setup/model";
import {
  launchKey,
  launchStatus,
  startAndClose,
  withScope,
  type LaunchSettings,
  type LaunchReadiness,
} from "./model";

const trial = presetFor(initialDraft);
const night = presetFor({ ...initialDraft, preset: "shift" });
const draft: LaunchSettings = { ...night, output: "draft", prLimit: 1 };
const passed = (settings: LaunchSettings): LaunchReadiness => ({
  status: "passed",
  key: launchKey(settings),
});

test("the existing setup presets match the runner and need a current pass", () => {
  for (const settings of [trial, night]) {
    expect(
      planSchema.safeParse({ version: 1, target, ...settings }).success,
    ).toBeTrue();
    expect(launchStatus(settings, null)).toBe("pending");
    expect(launchStatus(settings, passed(settings))).toBe("passed");
    for (const status of ["running", "failed"] as const) {
      expect(launchStatus(settings, { ...passed(settings), status })).toBe(
        status,
      );
    }
  }
});

test("a late pass for a different scope, budget, time or output never authorizes a launch", () => {
  const stale = passed(night);
  for (const changed of [
    { ...night, modules: [night.modules[1]!] },
    { ...night, durationSec: night.durationSec - 1 },
    { ...night, tokenLimit: 1 },
    { ...night, requestLimit: 1 },
    { ...night, timezones: ["Europe/London"] },
    { ...night, regionalModules: [night.modules[0]!] },
    trial,
    draft,
  ]) {
    expect(launchStatus(changed, stale, true)).toBe("pending");
  }
  expect(launchStatus({ ...draft, prLimit: 2 }, passed(draft), true)).toBe(
    "pending",
  );
});

test("only enabled night shifts can request a positive draft allowance", () => {
  expect(launchStatus(draft, passed(draft))).toBe("invalid");
  expect(launchStatus(draft, passed(draft), true)).toBe("passed");
  expect(launchStatus(trial, passed(trial), true)).toBe("passed");
});

test("invalid settings cannot pass even with a matching readiness key", () => {
  const invalid: LaunchSettings[] = [
    { ...night, onUncertainModel: "scan" },
    { ...night, onForkUnavailable: "scan" },
    { ...night, modules: [] },
    { ...night, modules: [...night.modules, night.modules[0]!] },
    { ...night, regionalModules: ["isMonday"] },
    { ...night, timezones: ["UTC", "utc"] },
    { ...night, timezones: ["Bad/Zone"] },
    { ...trial, modules: night.modules },
    { ...trial, timezones: ["UTC", "Europe/London"] },
    { ...trial, durationSec: 301 },
    { ...trial, requestLimit: 4 },
    { ...trial, output: "draft", prLimit: 1 },
    { ...night, durationSec: 0 },
    { ...night, durationSec: 86401 },
    { ...night, requestLimit: 10001 },
    { ...night, tokenLimit: 1.5 },
    { ...night, tokenLimit: 1000000001 },
    { ...night, prLimit: 1 },
    { ...draft, prLimit: 0 },
    { ...draft, prLimit: 6 },
  ];
  for (const settings of invalid) {
    expect(
      planSchema.safeParse({ version: 1, target, ...settings }).success,
    ).toBeFalse();
    expect(launchStatus(settings, passed(settings), true)).toBe("invalid");
  }
});

const regional: LaunchSettings = {
  ...night,
  timezones: ["America/New_York", "Asia/Kolkata", "Europe/London"],
  regionalModules: ["differenceInDays"],
};

test("changing scope removes orphaned regional work without changing any limits", () => {
  const next = withScope(regional, ["isWithinInterval"]);
  expect(next).toEqual({
    ...night,
    modules: ["isWithinInterval"],
    timezones: ["America/New_York"],
  });
  expect("regionalModules" in next).toBeFalse();
  const plan = planSchema.parse({ version: 1, target, ...next });
  expect(workCount(plan)).toBe(1);
  expect(workAt(plan, 0)).toEqual({
    module: "isWithinInterval",
    timezone: "America/New_York",
  });
  expect(launchStatus(next, passed(regional))).toBe("pending");
  expect(launchStatus(next, passed(next))).toBe("passed");
});

test("retained regional functions keep their original order and zones", () => {
  const next = withScope(
    { ...regional, regionalModules: [...night.modules].reverse() },
    ["differenceInDays"],
  );
  expect(next.regionalModules).toEqual(["differenceInDays"]);
  expect(next.timezones).toEqual(regional.timezones);
  expect(
    planSchema.safeParse({ version: 1, target, ...next }).success,
  ).toBeTrue();
});

test("adding a function does not enroll it in the other zones automatically", () => {
  const source = {
    ...night,
    modules: ["differenceInDays"],
    timezones: regional.timezones,
  };
  const next = withScope(source, night.modules);
  const plan = planSchema.parse({ version: 1, target, ...next });
  expect(next.regionalModules).toEqual(["differenceInDays"]);
  expect(workCount(plan)).toBe(4);
  expect(workAt(plan, 2)).toEqual({
    module: "differenceInDays",
    timezone: "Asia/Kolkata",
  });
  expect(workAt(plan, 3)).toEqual({
    module: "differenceInDays",
    timezone: "Europe/London",
  });
  expect(withScope(trial, ["differenceInDays"])).toEqual({
    ...trial,
    modules: ["differenceInDays"],
  });
});

function modal() {
  return {
    open: true,
    isConnected: true,
    close() {
      this.open = false;
    },
  };
}

test("the native sheet closes and notifies the caller once on acceptance", async () => {
  const dialog = modal();
  const pending = Promise.withResolvers<void>();
  const events: string[] = [];
  const result = startAndClose(
    {
      settings: night,
      onStart: (settings) => {
        expect(settings).toBe(night);
        events.push("start");
        return pending.promise;
      },
      onClose: () => {
        expect(dialog.open).toBeFalse();
        events.push("close");
      },
    },
    dialog,
  );
  expect(dialog.open).toBeTrue();
  expect(events).toEqual(["start"]);
  pending.resolve();
  expect(await result).toBeTrue();
  expect(events).toEqual(["start", "close"]);
});

test("rejection preserves the sheet for retry and ignores a late success after unmount", async () => {
  const dialog = modal();
  let dismissed = 0;
  const base = {
    settings: night,
    onClose: () => {
      dismissed++;
    },
  };
  expect(
    await startAndClose(
      {
        ...base,
        onStart: async () => {
          throw Error("rejected");
        },
      },
      dialog,
    ),
  ).toBeFalse();
  expect(dialog.open).toBeTrue();
  expect(dismissed).toBe(0);
  expect(
    await startAndClose({ ...base, onStart: () => {} }, dialog),
  ).toBeTrue();
  expect(dismissed).toBe(1);
  const detached = { ...modal(), isConnected: false };
  expect(
    await startAndClose({ ...base, onStart: () => {} }, detached),
  ).toBeTrue();
  expect(dismissed).toBe(1);
});
