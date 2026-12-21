import { expect, mock, test } from "bun:test";
import { forkBase, target, digest } from "../../../contracts/src";
import { type Command } from "../host";
import { publication } from "./identity";
import { pushTestCommit } from "./push";

const identity = publication([digest("first")], forkBase);
const head = "a".repeat(40),
  prior = "f".repeat(40);
const install = {
  root: "/private/installed",
  gitDir: "/private/installed/target.git",
  toolsDir: "/private/installed/tools",
  targetDir: "/private/installed/target",
};
const ok = { code: 0, stdout: "", stderr: "" };
function fixture() {
  const exec = mock(async (_cmd: Command) => ok);
  const signal = new AbortController();
  const send = (parent: string = forkBase) =>
    pushTestCommit(
      install,
      { identity, head, parent },
      { signal: signal.signal, exec },
    );
  return { send, exec, signal };
}
test("push one immutable SHA to an absent fork branch with the GitHub CLI credential helper", async () => {
  const { exec, send, signal } = fixture();
  await send();
  expect(exec).toHaveBeenCalledTimes(1);
  const { argv, env, cwd, signal: active } = exec.mock.calls[0][0];
  const ref = "refs/heads/" + identity.branch;
  expect(active).toBe(signal.signal);
  expect(cwd).toBe(install.root + "/fork/installed");
  expect(argv[0]).toBe("git");
  expect(argv).toContain(cwd + "/target.git");
  expect(argv).not.toContain(install.gitDir);
  expect(argv).toContain("core.hooksPath=/dev/null");
  expect(argv).toContain("credential.helper=");
  expect(argv).toContain(
    "credential.https://github.com.helper=!gh auth git-credential",
  );
  expect(argv).toContain("http.followRedirects=false");
  expect(argv.slice(-2)).toEqual([
    "https://github.com/tutankhAman/date-fns.git",
    head + ":" + ref,
  ]);
  expect(argv).toContain("--force-with-lease=" + ref + ":");
  expect(argv).not.toContain("--force");
  expect(argv).not.toContain("--all");
  expect(env).toMatchObject({
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_ALLOW_PROTOCOL: "https",
    GIT_TERMINAL_PROMPT: "0",
    GH_PROMPT_DISABLED: "1",
  });
  expect(env.OMEGA_MODEL_API_KEY).toBeUndefined();
  expect(env.GH_TOKEN).toBeUndefined();
});
test("repair pins the previously witnessed commit and never retries an ambiguous push", async () => {
  const { exec, send } = fixture();
  exec.mockResolvedValueOnce({
    code: 1,
    stderr: "private",
    stdout: "remote accepted",
  });
  await expect(send(prior)).rejects.toThrow(/^Push unconfirmed$/);
  expect(exec).toHaveBeenCalledTimes(1);
  expect(exec.mock.calls[0][0].argv).toContain(
    "--force-with-lease=refs/heads/" + identity.branch + ":" + prior,
  );
  exec.mockRejectedValueOnce(Error("private"));
  await expect(send()).rejects.toThrow(/^Push unconfirmed$/);
  expect(exec).toHaveBeenCalledTimes(2);
});
test("refuse unowned destinations, noncommits, same-SHA repairs and pre-cancelled requests", async () => {
  const { exec, send, signal } = fixture();
  for (const override of [
    { head: target.baseSha },
    { head: forkBase },
    { parent: target.baseSha },
    { identity: publication(identity.mutationIds, target.baseSha) },
    {
      identity: publication(identity.mutationIds, target.baseSha),
      parent: forkBase,
    },
    { head: "HEAD" },
    { parent: head },
    { parent: "" },
    { parent: "0".repeat(40) },
    { identity: { ...identity, branch: "main" } },
  ])
    await expect(
      pushTestCommit(
        install,
        { identity, parent: prior, head, ...override },
        { exec },
      ),
    ).rejects.toThrow();
  signal.abort("private");
  await expect(send()).rejects.toThrow(/^Push unconfirmed$/);
  expect(exec).not.toHaveBeenCalled();
});
