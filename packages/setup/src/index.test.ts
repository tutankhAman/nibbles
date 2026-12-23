import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Execute } from "../../adapters/src/host/execute";
import { diagnostics, onboarding } from "./index";
import type { SetupInfo } from "./types";

const signal = new AbortController().signal;
const blank: SetupInfo = {
  step: 1,
  profiles: [],
  revision: "",
  overrides: {},
  legacy: false,
};

test("diagnostics identify the runner and tools without leaking command output", async () => {
  const exec: Execute = async ({ argv, env }) => {
    expect(Object.keys(env).sort()).toEqual(["HOME", "LANG", "PATH", "TMPDIR"]);
    const stdout =
      argv[0] === "git"
        ? "git version 2.50.0 (Apple Git)"
        : argv[0] === "node"
          ? "v22.15.0"
          : "sensitive details";
    return { code: 0, stdout, stderr: "sensitive errors" };
  };
  const rows = await diagnostics(
    "/tmp",
    { ...blank, legacy: true },
    signal,
    exec,
    async () => 321,
  );
  expect(rows.every((r) => r.ok)).toBe(true);
  expect(rows).toContainEqual({
    name: "Runner",
    ok: true,
    detail: "Ready · PID 321",
  });
  expect(JSON.stringify(rows)).not.toContain("sensitive");
});

test("doctor distinguishes a broken runtime, missing Docker and unsigned GitHub CLI", async () => {
  const exec: Execute = async ({ argv }) => {
    if (argv[0] === "docker") throw Error("not installed");
    return {
      code: argv[1] === "auth" ? 1 : 0,
      stdout: argv[0] === "node" ? "v18.13.1" : "private",
      stderr: "",
    };
  };
  const rows = await diagnostics(
    "/tmp",
    blank,
    signal,
    exec,
    async () => undefined,
  );
  for (const name of ["Git", "Docker", "Node.js", "AI provider", "Runner"])
    expect(rows.find((row) => row.name === name)).toMatchObject({
      ok: false,
      fix: expect.any(String),
    });
  expect(rows.find((row) => row.name === "GitHub CLI")?.fix).toContain(
    "gh auth login",
  );
  expect(JSON.stringify(rows)).not.toContain("private");
  await expect(
    diagnostics(
      "/tmp",
      blank,
      AbortSignal.abort(),
      exec,
      async () => undefined,
    ),
  ).rejects.toThrow();
});

test("setup checks authorization, rejects unexpected options and refuses untested profiles", async () => {
  const home = mkdtempSync(join(tmpdir(), "setup-command-"));
  try {
    const request = (command: Parameters<typeof onboarding>[1]) =>
      onboarding(home, command, signal, () => true);
    await expect(
      onboarding(home, { command: "prepare" }, signal, () => false),
    ).rejects.toThrow("expired");
    const invalid = { command: "prepare", options: ["unsafe"] } as const;
    expect((await request(invalid)).error).toContain("Unexpected");
    const result = await request({
      command: "save",
      input: { kind: "ollama", model: "fixture" },
    });
    expect(result.profiles).toHaveLength(1);
    expect((await request({ command: "startRunner" })).error).toContain("Test");
    expect((await request({ command: "read" })).defaultId).toBe(
      result.defaultId,
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
