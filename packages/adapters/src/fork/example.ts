import { forkBase, target } from "../../../contracts/src";

export const owner = { login: target.owner, id: 132681496 };
export const repo = {
  id: target.repoId,
  owner,
  name: target.repo,
  private: false,
  archived: false,
  disabled: false,
  fork: true,
  parent: { full_name: "date-fns/date-fns" },
  default_branch: target.branch,
  permissions: { push: true },
};
export const branch = {
  name: "main",
  protected: true,
  commit: { sha: forkBase },
};
export const checks = [
  { context: "tests", app_id: 15368 },
  { context: "SonarCloud Code Analysis", app_id: 12526 },
];
export const rule = {
  required_status_checks: { strict: true, checks },
  enforce_admins: { enabled: true },
  allow_force_pushes: { enabled: false },
  allow_deletions: { enabled: false },
};
export function forkAccess(changes: Record<string, unknown> = {}) {
  const routes: Record<string, unknown> = {
    user: owner,
    "": repo,
    "branches/main": branch,
    "branches/main/protection": rule,
    ...changes,
  };
  return {
    viewer: async () => routes.user,
    github: async (path: string) => routes[path],
  };
}
