import { expect, mock, test } from "bun:test";
import { forkBase, target } from "../../../contracts/src";
import { checkFork, checkBase, ForkBaseError } from "./access";
const owner = { login: target.owner, id: 132681496 };
const repo = {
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
const branch = {
  name: "main",
  protected: true,
  commit: { sha: forkBase },
};
const checks = [
  { context: "tests", app_id: 15368 },
  { context: "SonarCloud Code Analysis", app_id: 12526 },
];
const rule = {
  required_status_checks: { strict: true, checks },
  enforce_admins: { enabled: true },
  allow_force_pushes: { enabled: false },
  allow_deletions: { enabled: false },
};
function fixture(changes: Record<string, unknown> = {}) {
  const routes: Record<string, unknown> = {
    user: owner,
    "": repo,
    "branches/main": branch,
    "branches/main/protection": rule,
    ...changes,
  };
  return {
    viewer: mock(async () => routes.user),
    github: mock(async (path: string) => routes[path]),
  };
}
test("bind publishing to the owner of the public fork and two protected app identities", async () => {
  const api = fixture();
  await checkFork(api);
  expect(api.viewer).toHaveBeenCalledTimes(1);
  expect(api.github.mock.calls.map(([path]) => path).sort()).toEqual([
    "",
    "branches/main",
    "branches/main/protection",
  ]);
  expect(await checkBase(api.github)).toBeUndefined();
});
test("stop on a changed fork, user, base, permissions or missing credentials", async () => {
  for (const wrong of [{ login: "test" }, { id: 1 }]) {
    await expect(
      checkFork(fixture({ user: { ...owner, ...wrong } })),
    ).rejects.toThrow("Fork identity");
  }
  for (const wrong of [
    { private: true },
    { id: 1 },
    { archived: true },
    { disabled: true },
    { name: "other" },
    { fork: false },
    { owner: { id: 1 } },
    { parent: {} },
    { default_branch: "other" },
    { permissions: { push: false } },
  ]) {
    await expect(
      checkFork(fixture({ "": { ...repo, ...wrong } })),
    ).rejects.toThrow("Fork identity");
  }
  for (const wrong of [
    { protected: false },
    { name: "other" },
    { commit: { sha: target.baseSha } },
    { commit: { sha: "f".repeat(40) } },
  ]) {
    const api = fixture({ "branches/main": { ...branch, ...wrong } });
    await expect(checkFork(api)).rejects.toThrow(ForkBaseError);
    await expect(checkBase(api.github)).rejects.toThrow("Fork base");
  }
  const api = fixture();
  api.viewer.mockRejectedValueOnce(Error("private"));
  await expect(checkFork(api)).rejects.toThrow(/^Fork access unavailable$/);
});
test("missing, weaker, spoofed and unknown extra required checks block publication", async () => {
  for (const changed of [
    null,
    { enforce_admins: { enabled: false } },
    { allow_deletions: { enabled: true } },
    { allow_force_pushes: { enabled: true } },
    { required_status_checks: null },
    { required_status_checks: { strict: false, checks } },
    ...[
      [checks[0]],
      [checks[0], checks[0]],
      [...checks, { context: "Extra", app_id: 1 }],
      [{ ...checks[0], app_id: 1 }, checks[1]],
    ].map((checks) => ({ required_status_checks: { strict: true, checks } })),
  ]) {
    await expect(
      checkFork(
        fixture({
          "branches/main/protection": changed ? { ...rule, ...changed } : null,
        }),
      ),
    ).rejects.toThrow("Fork protection");
  }
});
