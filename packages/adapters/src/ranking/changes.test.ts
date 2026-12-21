import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { target } from "../../../contracts/src";
import { execute, minimalEnv, type Command, type Execute } from "../host";
import { origin } from "../host/git";
import { readChanges } from "./changes";

const names = ["addDays", "getMonth", "isWithinInterval", "setMonth"];
let dir: string, root: string;
beforeEach(() => {
  dir = mkdtempSync(join(realpathSync(import.meta.dir), ".changes-"));
  root = join(dir, "installed");
  mkdirSync(root, { mode: 0o700 });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function source() {
  const cwd = join(dir, "source");
  mkdirSync(cwd);
  const git = async (args: string[], input?: string) => {
    const result = await execute({
      argv: ["git", "-c", "core.hooksPath=/dev/null", ...args],
      cwd,
      input,
      timeoutMs: 4000,
      env: {
        PATH: minimalEnv().PATH,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_ALLOW_PROTOCOL: "file",
      },
    });
    if (result.code) throw Error(result.stderr);
    return result.stdout.trim();
  };
  await git(["init", "--bare", "--template="]);
  await git(["config", "uploadpack.allowFilter", "true"]);
  const edits: Record<number, string[]> = {
    0: ["getMonth/index.ts"],
    1: ["addDays/index.ts"],
    2: ["isWithinInterval/index.ts"],
    3: ["getMonth/index.ts"],
    4: ["addDays/test.ts", "isWithinInterval/_lib/index.ts"],
    101: ["setMonth/index.ts", "getMonth/index.ts"],
    102: ["addDays/index.ts"],
  };
  let input = "";
  for (let n = 0; n <= 102; n++) {
    input +=
      "commit refs/heads/main\ncommitter Tester <test@example.invalid> " +
      (1700000000 + n) +
      " +0000\ndata 3\nmsg\n";
    for (const file of edits[n] ?? ["readme.md"]) {
      input +=
        "M 100644 inline pkgs/core/src/" +
        file +
        "\ndata " +
        String(n).length +
        "\n" +
        n +
        "\n";
    }
    input += "\n";
  }
  await git(["fast-import", "--quiet"], input);
  return { cwd, sha: await git(["rev-parse", "refs/heads/main~1"]) };
}

test("count only direct source edits in the pinned 99 comparisons, excluding the shallow root and later HEAD", async () => {
  const { cwd, sha } = await source();
  const commands: Command[] = [];
  const local: Execute = async (command) => {
    commands.push(command);
    const result = await execute({
      ...command,
      argv: command.argv.map((arg) =>
        arg === origin
          ? pathToFileURL(cwd).href
          : arg.replace(target.baseSha, sha),
      ),
      env: { ...command.env, GIT_ALLOW_PROTOCOL: "file" },
    });
    return { ...result, stdout: result.stdout.replace(sha, target.baseSha) };
  };
  const counts = await readChanges(names, root, undefined, local);
  expect(counts).toEqual(
    new Map([
      ["addDays", 0],
      ["getMonth", 2],
      ["isWithinInterval", 0],
      ["setMonth", 1],
    ]),
  );
  const fetch = commands.find((c) => c.argv.includes("fetch"));
  expect(fetch?.argv).toEqual(
    expect.arrayContaining([
      "--no-tags",
      "--depth=100",
      "--filter=blob:none",
      origin,
      target.baseSha,
    ]),
  );
  for (const { argv, env, cwd } of commands) {
    expect(argv).toEqual(
      expect.arrayContaining([
        "core.hooksPath=/dev/null",
        "credential.helper=",
      ]),
    );
    expect(env).toMatchObject({
      HOME: cwd,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_TERMINAL_PROMPT: "0",
      GIT_NO_LAZY_FETCH: "1",
    });
    expect(env.GIT_ALLOW_PROTOCOL).toBe(argv.includes("fetch") ? "https" : "");
    expect(cwd.startsWith(root + "/")).toBe(true);
  }
  expect(readdirSync(root)).toEqual([]);
});

test("bad history, failed fetches and missing credentials result in unknown counts", async () => {
  for (const failure of ["init", "fetch", "rev-parse", "log"]) {
    const run: Execute = async ({ argv }) => {
      if (argv.includes(failure)) {
        if (failure === "init") throw Error("private");
        if (failure === "rev-parse")
          return { code: 0, stdout: "0".repeat(40), stderr: "" };
        return { code: 1, stderr: "private", stdout: "" };
      }
      return { code: 0, stdout: target.baseSha, stderr: "" };
    };
    expect(await readChanges(names, root, undefined, run)).toBeNull();
    expect(readdirSync(root)).toEqual([]);
  }
});

test("unsafe cache roots cannot create scratch files", async () => {
  const link = join(dir, "link");
  symlinkSync(root, link);
  const run = mock(async () => ({ code: 1, stderr: "", stdout: "" }));
  expect(await readChanges(names, link, undefined, run)).toBeNull();
  chmodSync(root, 0o755);
  expect(await readChanges(names, root, undefined, run)).toBeNull();
  expect(run).not.toHaveBeenCalled();
});

test("aborting Git cleans up the temporary repository and stops planning", async () => {
  const stop = new AbortController();
  const run = mock(async ({ signal }: Command) => {
    expect(signal).toBe(stop.signal);
    stop.abort(Error("cancelled"));
    throw Error("not public");
  });
  await expect(readChanges(names, root, stop.signal, run)).rejects.toThrow(
    "cancelled",
  );
  await expect(readChanges(names, root, stop.signal, run)).rejects.toThrow(
    "cancelled",
  );
  expect(run).toHaveBeenCalledTimes(1);
  expect(readdirSync(root)).toEqual([]);
});

test("cleanup never removes a replacement directory", async () => {
  const run: Execute = async ({ cwd }) => {
    renameSync(cwd, join(dir, "owned"));
    mkdirSync(cwd);
    throw Error();
  };
  expect(await readChanges(names, root, undefined, run)).toBeNull();
  expect(readdirSync(root)).toHaveLength(1);
});
