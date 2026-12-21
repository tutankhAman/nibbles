import { expect, mock, test } from "bun:test";
import { target } from "../../../contracts/src";
import { checkFork, checkBase, ForkBaseError } from "./access";
import { owner, repo, branch, checks, rule, forkAccess } from "./example";

function fixture(changes: Record<string, unknown> = {}) {
  const api = forkAccess(changes);
  return { viewer: mock(api.viewer), github: mock(api.github) };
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
test("invalid protection rules signal a fork failure even when main is still protected", async () => {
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
    ).rejects.toThrow(ForkBaseError);
  }
});

test("an unavailable protection response stays distinct from a confirmed policy change", async () => {
  const api = forkAccess();
  const failure = await checkFork({
    viewer: api.viewer,
    async github(path) {
      if (path === "branches/main/protection") throw Error("private");
      return api.github(path);
    },
  }).catch((error: unknown) => error);
  expect(failure).toEqual(Error("Fork access unavailable"));
  expect(failure).not.toBeInstanceOf(ForkBaseError);
});
