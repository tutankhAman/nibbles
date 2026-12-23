import type {
  Onboarding,
  SetupInfo,
} from "../../../../packages/setup/src/types";
import type { LaunchReadiness, LaunchSettings } from "../launch/model";
import type { CheckId, SetupDraft, SetupState } from "../setup/model";

type Account = Pick<SetupState, "account" | "checkout">;
type Loaded = Account & { draft: SetupDraft | null; onboarding?: SetupInfo };
type Receipt = { shiftId: string; kind: "accepted" | "existing" | "conflict" };

export type ConnectApi = {
  onboarding?: Onboarding;
  project?: import("../setup/project").ProjectApi;
  load: (signal: AbortSignal) => Promise<Loaded>;
  account: (signal: AbortSignal) => Promise<Account>;
  save: (
    draft: SetupDraft,
    signal: AbortSignal,
  ) => Promise<{ draft: SetupDraft }>;
  check: (
    id: CheckId,
    draft: SetupDraft,
    signal: AbortSignal,
  ) => Promise<{
    passed: boolean;
    baseline?: import("../setup/project").TrialResult;
    reason?: string;
  }>;
  preflight: (
    settings: LaunchSettings,
    signal: AbortSignal,
  ) => Promise<LaunchReadiness>;
  start: (
    settings: LaunchSettings,
    key: string,
    signal: AbortSignal,
  ) => Promise<Receipt>;
};

export type ConnectProps = {
  rerun?: string;
  onArchive?: () => void;
  onProjectStarted?: (id: string) => void;
  defaultPreset?: SetupDraft["preset"];
  startAtGitHub?: boolean;
  mode: "setup" | "launch" | "settings";
  api: ConnectApi;
  onClose: () => void;
  onStarted: (shiftId: string) => void;
  onLogout: () => void;
  onSetup: () => void;
  onConfigure: () => void;
};
