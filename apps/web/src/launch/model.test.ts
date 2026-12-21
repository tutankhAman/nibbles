import { expect, test } from "bun:test";
import { planSchema, target } from "../../../../packages/contracts/src";
import { initialDraft, presetFor } from "../setup/model";
import {
  launchKey,
  launchStatus,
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
