import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execute, minimalEnv, type Command } from "./index";

const cwd = realpathSync(mkdtempSync(join(tmpdir(), "host-test-")));
afterAll(() => rmSync(cwd, { recursive: true, force: true }));

function run(source: string, options: Partial<Command> = {}) {
  return execute({
    argv: [process.execPath, "-e", source],
    cwd,
    env: {},
    timeoutMs: 3000,
    ...options,
  });
}

test("passes literal arguments, cwd and only the supplied environment", async () => {
  const arg = "$HOME ; *";
  const source = `process.stdout.write([process.cwd(), process.argv.at(-1), process.env.VALUE, process.env.PATH].join('|'))`;
  expect(
    await run(source, {
      argv: [process.execPath, "-e", source, arg],
      env: { VALUE: "ok" },
    }),
  ).toEqual({ stdout: `${cwd}|${arg}|ok|`, stderr: "", code: 0 });
});

test("empty environment does not inherit host settings", async () => {
  expect(
    (await run(`process.exitCode = 'PATH' in process.env ? 1 : 0`)).code,
  ).toBe(0);
});

test("preserves stderr and normal failure status", async () => {
  expect(
    await run(`process.stderr.write('failed'); process.exitCode = 17`),
  ).toEqual({ stdout: "", stderr: "failed", code: 17 });
});

test("minimal environment contains only trusted command settings", () => {
  const env = minimalEnv();
  expect(Object.keys(env).sort()).toEqual(["HOME", "LANG", "PATH", "TMPDIR"]);
  for (const key of Object.keys(env))
    expect(env[key]).toBe(process.env[key] ?? "");
});

test("writes exact stdin and delivers EOF", async () => {
  const input = "猫\nend";
  expect(
    (await run(`process.stdout.write(await Bun.stdin.text())`, { input }))
      .stdout,
  ).toBe(input);
});

test("early stdin close does not mask child status", async () => {
  expect(
    (await run(`process.exit(9)`, { input: "x".repeat(4 * 1024 * 1024) })).code,
  ).toBe(9);
});

test("counts combined output bytes, including UTF-8, with an inclusive limit", async () => {
  const source = `process.stdout.write('猫'); process.stderr.write('!')`;
  expect(await run(source, { maxBytes: 4 })).toEqual({
    stdout: "猫",
    stderr: "!",
    code: 0,
  });
  await expect(run(source, { maxBytes: 3 })).rejects.toThrow(
    /^Command output limit exceeded$/,
  );
});

test("default stdout limit is two MiB", async () => {
  await expect(
    run(`process.stdout.write('x'.repeat(2097153))`).then((r) => r.code),
  ).rejects.toThrow(/^Command output limit exceeded$/);
});

const wait = `setTimeout(() => {}, 800)`;
test("times out a running child", async () => {
  await expect(run(wait, { timeoutMs: 80 })).rejects.toThrow(
    /^Command timed out$/,
  );
});

test("aborts a running child", async () => {
  await expect(run(wait, { signal: AbortSignal.timeout(80) })).rejects.toThrow(
    /^Command aborted$/,
  );
});

test("pre-abort wins before launch", async () => {
  await expect(
    run(wait, { argv: [], signal: AbortSignal.abort("private") }),
  ).rejects.toThrow(/^Command aborted$/);
});

test("timeout kills an orphan holding inherited output pipes", async () => {
  const grandchild = `require('node:fs').writeFileSync('ready', ''); setTimeout(() => require('node:fs').writeFileSync('survived', ''), 600)`;
  const parent = `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(grandchild)}], {stdio:'inherit'}).unref(); process.exit(0)`;
  await expect(run(parent, { timeoutMs: 300 })).rejects.toThrow(
    /^Command timed out$/,
  );
  expect(await Bun.file(join(cwd, "ready")).exists()).toBe(true);
  await Bun.sleep(500);
  expect(await Bun.file(join(cwd, "survived")).exists()).toBe(false);
});

for (const [label, file] of [
  ["missing binary", "missing-private"],
  ["embedded NUL", "invalid\0private"],
  ["empty argv", ""],
]) {
  test(`sanitizes launch errors for ${label}`, async () => {
    await expect(
      execute({
        argv: file ? [join(cwd, file)] : [],
        cwd,
        env: {},
        timeoutMs: 1000,
      }),
    ).rejects.toThrow(/^Command failed$/);
  });
}

test("invalid resource limits fail without launching a child", async () => {
  const marker = "unsafe";
  const badLimits = [
    { maxBytes: Number.NaN },
    { maxBytes: Infinity },
    { maxBytes: -1 },
    { timeoutMs: 0 },
    { timeoutMs: Infinity },
    { timeoutMs: 2 ** 31 },
  ];
  for (const limits of badLimits) {
    await expect(
      run(`require('node:fs').writeFileSync('${marker}', '')`, limits),
    ).rejects.toThrow(/^Invalid command limits$/);
  }
  expect(await Bun.file(join(cwd, marker)).exists()).toBe(false);
});
