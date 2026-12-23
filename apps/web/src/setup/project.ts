export const suggested = "tutankhAman/date-fns";
export function githubName(value: string) {
  const input = value
    .trim()
    .replace(/^git@github\.com:/i, "https://github.com/");
  const match =
    /^(?:https:\/\/(?:www\.)?github\.com\/)?([a-z0-9][a-z0-9-]{0,38})\/([a-z0-9_.-]{1,104})\/?(?:[?#][^\s]*)?$/i.exec(
      input,
    );
  if (!match) return;
  const repo = match[2].replace(/\.git$/i, "");
  if (!repo || repo.length > 100 || /^\.+$/.test(repo)) return;
  return match[1] + "/" + repo;
}
export type Project = {
  localPath?: string;
  id: string;
  name: string;
  sha: string;
  language: string;
  framework: "Vitest" | "Jest";
  manager: string;
  tests: string[];
  sources: number;
  mode?: string;
};
export type FailedTest = { file: string; name: string };
export type TrialResult = {
  dependencyHash?: string;
  file: string | null;
  elapsed: number;
  clean: boolean;
  passed: number;
  failed: number;
  skipped: number;
  suites: number;
  mutation?: {
    file: string;
    line: number;
    before: string;
    after: string;
    failedTests?: FailedTest[];
    outcome: "Detected" | "Survived" | "Inconclusive";
    failed: number;
  };
};
export const setupStages = [
  "Repository access",
  "Source checkout",
  "Test framework and files",
  "Docker",
] as const;
export const testStages = [
  "Dependencies",
  "Baseline tests",
  "Mutation check",
] as const;
export type Stage = (typeof setupStages)[number] | (typeof testStages)[number];
export type ProjectRequest =
  | { action: "launch"; id: string; file: string | null; preset: ProjectPreset }
  | { action: "run" | "stop"; id: string }
  | { action: "failures"; id: string; index: number }
  | { action: "runs" }
  | { action: "progress"; job: string }
  | { action: "discover"; job?: string; url: string }
  | { action: "permission"; id: string; login: string | null }
  | { action: "analysis"; id: string }
  | {
      action: "baseline";
      job?: string;
      id: string;
      file: string | null;
    }
  | { action: "repositories" };
export type ProjectResponse =
  | { run: ProjectRun }
  | { failures: FailedTest[]; replay: boolean }
  | { runs: ProjectRun[] }
  | { started: string }
  | { stage: Stage | null }
  | { error: string; stage?: Stage }
  | { passed: boolean }
  | { project: Project }
  | { result: TrialResult }
  | { repositories: string[] };
export type ProjectApi = (
  request: ProjectRequest,
  signal: AbortSignal,
  authorized?: () => boolean,
) => Promise<ProjectResponse>;

export type ProjectPreset = "trial" | "shift";
export const projectLimits = {
  trial: { seconds: 300, requests: 3, tokens: 256000 },
  shift: { seconds: 21600, requests: 6, tokens: 512000 },
};
export type AgentCall = {
  role: import("../../../../packages/setup/src/types").Role;
  provider: import("../../../../packages/setup/src/types").Kind | "tirion";
  model?: string;
  started: number;
  ended?: number;
  reason?: "interrupted" | "provider error" | "incomplete counts";
  status: "pending" | "received" | "rejected" | "unconfirmed";
  tokens?: number;
  inputTokens?: number;
  outputTokens?: number;
};
export type WorkflowLog = {
  at: number;
  step: string;
  message: string;
};
export type ProjectRun = {
  local?: boolean;
  calls?: AgentCall[];
  log?: WorkflowLog[];
  checkpoint?: string;
  verified?: { index: number; file: string; block: string; title: string }[];

  id: string;
  name: string;
  sha: string;
  preset: ProjectPreset;
  file: string | null;
  tests: number;
  started: number;
  deadline: number;
  ended: number | null;
  state: "running" | "completed" | "stopped" | "failed" | "partial";
  activity: string;
  requests: number;
  tokens: number;
  missingReceipt: boolean;
  baseline?: TrialResult;
  findings: (NonNullable<TrialResult["mutation"]> & { advice?: string })[];
  notes: string[];
};
