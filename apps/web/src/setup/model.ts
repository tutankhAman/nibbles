export const modules = ["isWithinInterval", "differenceInDays"] as const;
export const checkIds = [
  "runner",
  "omega",
  "tirion",
  "baseline",
  "github",
  "sonar",
] as const;

export type SetupStep = "github" | "repository" | "checks" | "review";
export type CheckId = (typeof checkIds)[number];

export type SetupDraft = {
  repository?: string;
  selection?: { id: string; file: string | null; revision?: string };
  step: SetupStep;
  login: string | null;
  preset: "trial" | "shift";
  module: (typeof modules)[number];
  editing: boolean;
};

export const initialDraft: SetupDraft = {
  step: "github",
  login: null,
  preset: "trial",
  module: modules[0],
  editing: false,
};

type Check = {
  baseline?: import("./project").TrialResult;
  reason?: string;
  key: string;
  status: "running" | "passed" | "failed";
};

export type SetupState = {
  onboarding?: import("../../../../packages/setup/src/types").SetupInfo;
  account: { login: string; canList: boolean } | null;
  connected: boolean;
  checkout: boolean;
  draft: SetupDraft;
  checks: Partial<Record<CheckId, Check>>;
};

export function presetFor(draft: SetupDraft) {
  const shift = draft.preset === "shift";
  return {
    mode: draft.preset,
    modules: shift ? [...modules] : [draft.module],
    timezones: ["UTC"],
    output: "local" as const,
    durationSec: shift ? 21600 : 300,
    requestLimit: shift ? 6 : 3,
    tokenLimit: shift ? 512000 : 256000,
    prLimit: 0,
  };
}

export function checkKey(id: CheckId, draft: SetupDraft): string {
  if (draft.selection)
    return JSON.stringify([
      id,
      draft.login,
      draft.preset,
      draft.selection.id,
      draft.selection.file,
      draft.selection.revision,
    ]);
  switch (id) {
    case "baseline":
      return JSON.stringify([id, draft.preset, presetFor(draft).modules]);
    case "github":
      return JSON.stringify([id, draft.login]);
    case "sonar":
      return JSON.stringify([id, draft.login, draft.preset]);
    default:
      return id;
  }
}

export function checkStatus(
  state: SetupState,
  id: CheckId,
): Check["status"] | "pending" {
  const check = state.checks[id];
  return check?.key === checkKey(id, state.draft) ? check.status : "pending";
}

export function required(id: CheckId, draft: SetupDraft): boolean {
  return (
    id !== "github" &&
    (id !== "sonar" || (!draft.selection && draft.preset === "shift"))
  );
}

export function checksReady(state: SetupState): boolean {
  return checkIds.every(
    (id) => !required(id, state.draft) || checkStatus(state, id) === "passed",
  );
}

export function activeStep(state: SetupState): SetupStep {
  const { account, checkout, draft } = state;
  if (
    draft.step === "github" ||
    (!(state.onboarding && draft.selection) &&
      (!account?.canList || account.login !== draft.login))
  ) {
    return "github";
  }
  if (draft.step === "repository" || (!checkout && !draft.selection))
    return "repository";
  if (draft.step === "review" && !checksReady(state)) return "checks";
  return draft.step;
}

export function canLaunch(state: SetupState): boolean {
  return state.connected && activeStep(state) === "review";
}

export function pendingChecks(state: SetupState): CheckId[] {
  if (!state.connected) return [];
  const step = activeStep(state);
  if (step !== "checks" && step !== "review") return [];
  return checkIds.filter((id) => checkStatus(state, id) === "pending");
}
