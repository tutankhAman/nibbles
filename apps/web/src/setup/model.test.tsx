import { expect, test } from "bun:test";
import {
  initialDraft,
  checkKey,
  checkStatus,
  pendingChecks,
  activeStep,
  canLaunch,
  presetFor,
  checkIds,
  type SetupState,
  type SetupDraft,
} from "./model";

const draft: SetupDraft = {
  ...initialDraft,
  step: "review",
  login: "fox",
};
function state(input: SetupDraft = draft): SetupState {
  return {
    account: { login: "fox", canList: true },
    connected: true,
    checkout: true,
    draft: input,
    checks: Object.fromEntries(
      checkIds.map((id) => [
        id,
        { key: checkKey(id, input), status: "passed" },
      ]),
    ),
  };
}

test("restoring a review checks the current account and checkout again", () => {
  const ready = state();
  expect(activeStep(ready)).toBe("review");
  for (const account of [
    null,
    { login: "fox", canList: false },
    { login: "dog", canList: true },
  ]) {
    const changed = { ...ready, account };
    expect(activeStep(changed)).toBe("github");
    expect(canLaunch(changed)).toBe(false);
  }
  expect(activeStep({ ...ready, checkout: false })).toBe("repository");
  expect(canLaunch({ ...ready, checkout: false })).toBe(false);
  expect(activeStep({ ...ready, connected: false })).toBe("review");
  expect(canLaunch({ ...ready, connected: false })).toBe(false);
});

test("only checks for this local preset block launch", () => {
  const trial = state();
  expect(canLaunch(trial)).toBe(true);
  for (const id of checkIds) {
    const checks = { ...trial.checks, [id]: undefined };
    const optional = id === "github" || id === "sonar";
    expect(canLaunch({ ...trial, checks })).toBe(optional);
    expect(activeStep({ ...trial, checks })).toBe(
      optional ? "review" : "checks",
    );
  }
  const night = state({ ...draft, preset: "shift" });
  expect(canLaunch(night)).toBe(true);
  night.checks.github = {
    key: checkKey("github", night.draft),
    status: "failed",
  };
  expect(canLaunch(night)).toBe(true);
  night.checks.sonar = {
    key: checkKey("sonar", night.draft),
    status: "running",
  };
  expect(canLaunch(night)).toBe(false);
});

test("changing scope, account or mode invalidates only affected results", () => {
  const trial = state();
  const moduleChange = {
    ...trial,
    draft: { ...draft, module: "differenceInDays" as const },
  };
  expect(checkStatus(moduleChange, "baseline")).toBe("pending");
  expect(checkStatus(moduleChange, "runner")).toBe("passed");
  expect(canLaunch(moduleChange)).toBe(false);
  const owner = { ...trial, draft: { ...draft, login: "dog" } };
  expect(checkStatus(owner, "github")).toBe("pending");
  expect(checkStatus(owner, "sonar")).toBe("pending");
  expect(checkStatus(owner, "baseline")).toBe("passed");
  const night = { ...trial, draft: { ...draft, preset: "shift" as const } };
  expect(checkStatus(night, "sonar")).toBe("pending");
  expect(checkStatus(night, "baseline")).toBe("pending");
  expect(checkStatus(night, "tirion")).toBe("passed");
  expect(canLaunch(night)).toBe(false);
});

test("presets expose local ceilings and the recorded two-module scope", () => {
  expect(initialDraft.step).toBe("github");
  expect(presetFor(initialDraft)).toMatchObject({
    modules: ["isWithinInterval"],
    output: "local",
    durationSec: 300,
    requestLimit: 3,
    tokenLimit: 256000,
    prLimit: 0,
  });
  expect(presetFor({ ...draft, module: "differenceInDays" }).modules).toEqual([
    "differenceInDays",
  ]);
  expect(presetFor({ ...draft, preset: "shift" })).toMatchObject({
    modules: ["isWithinInterval", "differenceInDays"],
    output: "local",
    durationSec: 21600,
    requestLimit: 6,
    tokenLimit: 512000,
    prLimit: 0,
  });
});
test("editing an account on a trial reruns affected checks even on direct return to review", () => {
  const updated = {
    ...state(),
    account: { login: "second-user", canList: true },
    draft: { ...draft, login: "second-user" },
  };
  expect(activeStep(updated)).toBe("review");
  expect(pendingChecks(updated)).toEqual(["github", "sonar"]);
  expect(pendingChecks({ ...updated, connected: false })).toEqual([]);
  expect(pendingChecks({ ...updated, checkout: false })).toEqual([]);
  expect(pendingChecks({ ...updated, account: null })).toEqual([]);
  expect(pendingChecks(state())).toEqual([]);
});
