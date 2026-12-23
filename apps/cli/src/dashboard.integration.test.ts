import { expect, test } from "bun:test";
import { existsSync, mkdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { site } from "../../web/server/fixtures/site";

const command = [
  process.execPath,
  "--no-env-file",
  join(import.meta.dir, "nibbles.ts"),
];

test("CLI help advertises dashboard and rejects JSON, extra flags and redirected pairing", () => {
  using web = site();
  const dataRoot = web.file("private");
  const invoke = (...args: string[]) =>
    Bun.spawnSync([...command, ...args], {
      cwd: web.root,
      env: { NIBBLES_HOME: dataRoot },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      timeout: 5000,
    });
  const help = invoke("--help");
  expect(help.stdout.toString()).toContain("dashboard [--port n]");
  for (const args of [
    ["--json", "dashboard"],
    ["dashboard", "--json"],
  ]) {
    const result = invoke(...args);
    expect(result.exitCode).toBe(1);
    expect(result.stderr.length).toBe(0);
    expect(JSON.parse(result.stdout.toString())).toEqual({
      step: "arguments",
      error: "Expected dashboard [--port n] in a terminal",
    });
  }
  for (const args of [
    ["--port", "-1"],
    ["--port", "0"],
  ]) {
    const result = invoke("dashboard", ...args);
    expect(result.exitCode).toBe(1);
    expect(result.stdout.length).toBe(0);
    const message = result.stderr.toString();
    expect(message.includes("dashboard")).toBeTrue();
    expect(/[0-9a-f]{32}|http:/.test(message)).toBeFalse();
  }
  expect(existsSync(dataRoot)).toBeFalse();
}, 15000);

test("terminal pairing, reissue and SIGTERM work without a runner", async () => {
  using web = site();
  const dataRoot = web.file("state");
  mkdirSync(web.file("dist/web"), { recursive: true });
  for (const input of ["index.html", "assets", ".vite"])
    renameSync(web.file(input), web.file("dist/web/" + input));

  const decoder = new TextDecoder();
  let pending = "";
  let origin = "";
  let code = Promise.withResolvers<string>();
  let unsafe = false;
  await using terminal = new Bun.Terminal({
    data(_, bytes) {
      pending += decoder.decode(bytes, { stream: true });
      const lines = pending.split(/\r?\n/);
      pending = lines.pop()!;
      for (const line of lines) {
        const link = /^Dashboard · (http:\/\/127\.0\.0\.1:[0-9]+)\/$/.exec(
          line,
        );
        if (link) origin = link[1];
        const match = /^Pairing code · ([0-9a-f]{32})$/.exec(line);
        if (match) code.resolve(match[1]);
        else if (/[0-9a-f]{32}|[?&#]/.test(line)) unsafe = true;
      }
    },
  });
  // Discard stdout so only the operator's stderr terminal can receive the code.
  const child = Bun.spawn(
    [
      "/bin/sh",
      "-c",
      'exec "$@" >/dev/null',
      "dashboard-test",
      ...command,
      "dashboard",
      "--port",
      "0",
    ],
    {
      cwd: web.root,
      env: { NIBBLES_HOME: dataRoot },
      terminal,
    },
  );
  let timer: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("Dashboard CLI timed out")),
      12000,
    );
  });
  const next = async () => {
    const value = await Promise.race([
      code.promise,
      deadline,
      child.exited.then(() => {
        throw new Error("Dashboard closed before pairing");
      }),
    ]);
    code = Promise.withResolvers<string>();
    return value;
  };
  const get = (path: string, options: RequestInit = {}) =>
    fetch(origin + path, {
      redirect: "error",
      proxy: false,
      signal: AbortSignal.timeout(3000),
      ...options,
    });
  const post = (
    path: string,
    body: unknown,
    headers: Record<string, string> = {},
  ) =>
    get(path, {
      method: "POST",
      headers: { ...headers, origin, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const pair = async (value: string) => {
    const response = await post("/v1/pair", { code: value });
    expect(response.status).toBe(200);
    const cookie = response.headers.get("set-cookie")!.split(";")[0];
    const { csrf } = (await response.json()) as { csrf: string };
    return { cookie, "x-nibbles-csrf": csrf };
  };
  try {
    const initial = await next();
    expect(Boolean(origin)).toBeTrue();
    expect((await get("/")).status).toBe(200);
    const first = await pair(initial);
    expect((await post("/v1/pair", { code: initial })).status).toBe(403);
    expect((await get("/v1/session", { headers: first })).status).toBe(204);
    expect((await get("/v1/health", { headers: first })).status).toBe(503);
    const setup = await post("/v1/setup", { action: "load" }, first);
    expect(await setup.json()).toEqual({
      onboarding: expect.objectContaining({ step: 1, profiles: [] }),
      draft: null,
      account: null,
      checkout: false,
    });
    terminal.write("\r");
    const fresh = await next();
    expect(fresh === initial).toBeFalse();
    const second = await pair(fresh);
    expect((await get("/v1/session", { headers: first })).status).toBe(401);
    expect((await get("/v1/session", { headers: second })).status).toBe(204);
    const save = {
      action: "onboarding",
      command: "save",
      input: { kind: "ollama", model: "local-test" },
    };
    expect((await post("/v1/setup", save, first)).status).toBe(401);
    const freshLoad = await post(
      "/v1/setup",
      { action: "onboarding", command: "read" },
      second,
    );
    expect(await freshLoad.json()).toMatchObject({ profiles: [] });
    const profile = await post("/v1/setup", save, second);
    expect(await profile.json()).toMatchObject({
      profiles: [{ kind: "ollama", tested: false }],
    });
    expect(unsafe).toBeFalse();
    child.kill("SIGTERM");
    expect(await Promise.race([child.exited, deadline])).toBe(0);
  } finally {
    clearTimeout(timer!);
    if (child.exitCode === null && child.signalCode === null)
      child.kill("SIGKILL");
    await child.exited;
  }
}, 15000);
