import { expect, test } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { launchFile } from "./dashboard-launch";
import { PassThrough } from "node:stream";
import { dashboard, dashboardPort, operatorSession } from "./dashboard";

test("dashboard port accepts only one canonical local port and has a stable default", () => {
  expect(dashboardPort(["dashboard"])).toBe(4318);
  for (const n of [0, 1, 80, 4318, 65535])
    expect(dashboardPort(["dashboard", "--port", String(n)])).toBe(n);
  for (const args of [
    [],
    ["dashboard", "--port"],
    ["other"],
    ["dashboard", "--host", "0.0.0.0"],
    ["dashboard", "--port", "1", "--port", "2"],
    ["dashboard", "--json"],
    ["--json", "dashboard"],
    ["dashboard", "--port", "1", "--json"],
    ["dashboard", "--live"],
    ...["0.1", "01", "-1", "+12", "65536", "1e3", " 0", "1\n", ""].map((n) => [
      "dashboard",
      "--port",
      n,
    ]),
  ])
    expect(dashboardPort(args)).toBeUndefined();
});

function consoleFixture(interactive = true) {
  const stdin = Object.assign(new PassThrough(), { isTTY: interactive });
  const stderr = Object.assign(new PassThrough(), { isTTY: true });
  const terminal = { stdin, stderr };
  const controller = new AbortController();
  const printed: string[] = [];
  stderr.on("data", (bytes: Buffer) => printed.push(bytes.toString()));
  let issued = 0;
  const server = { port: 3210, issue: () => String(++issued) };
  return { terminal, controller, printed, server, issued: () => issued };
}

test("only blank lines renew a terminal code, and abort removes the listener", async () => {
  const { terminal, controller, server, printed, issued } = consoleFixture();
  const run = operatorSession(terminal, server, controller.signal);
  terminal.stdin.write("ignored\n");
  expect(issued()).toBe(1);
  terminal.stdin.write("\n");
  expect(issued()).toBe(2);
  expect(printed).toContain("Dashboard · http://127.0.0.1:3210/\n");
  expect(printed).toContain("Live controls · http://127.0.0.1:3210/pair\n");
  expect(printed).toContain("Pairing code · 2\n");
  controller.abort();
  terminal.stdin.write("\n");
  await run;
  expect(issued()).toBe(2);
  expect(terminal.stdin.listenerCount("data")).toBe(0);
});

test("noninteractive input cannot renew a code", async () => {
  const { terminal, controller, server, printed, issued } =
    consoleFixture(false);
  const run = operatorSession(terminal, server, controller.signal);
  terminal.stdin.write("\n");
  expect(issued()).toBe(1);
  expect(printed.join("")).not.toContain("Enter");
  controller.abort();
  await run;
});

test("terminal failures close the session without disclosing more codes", async () => {
  for (const kind of ["lost", "issuer", "stderr", "cancelled"] as const) {
    const { terminal, controller, server, printed, issued } = consoleFixture();
    if (kind === "cancelled") controller.abort();
    if (kind === "issuer")
      server.issue = () => {
        throw new Error("sensitive");
      };
    const run = operatorSession(terminal, server, controller.signal);
    if (kind === "cancelled") {
      await run;
      expect(printed).toEqual([]);
      continue;
    }
    if (kind === "lost") terminal.stderr.isTTY = false;
    if (kind === "stderr")
      terminal.stderr.emit("error", new Error("sensitive"));
    if (kind === "lost" || kind === "stderr") terminal.stdin.write("\n");
    await expect(run).rejects.toThrow("Terminal unavailable");
    expect(issued()).toBeLessThanOrEqual(1);
    expect(printed.join("")).not.toContain("sensitive");
  }
});

test("invalid CLI flags never echo their values", async () => {
  const messages: string[] = [];
  const io = {
    dataRoot: "unused",
    toolchain: "unused",
    out: (line: string) => messages.push(line),
    progress: (line: string) => messages.push(line),
    signal: AbortSignal.abort(),
  };
  for (const args of [
    ["dashboard", "--port", "sensitive"],
    ["dashboard", "--json", "sensitive"],
  ]) {
    expect(await dashboard(args, io)).toBe(1);
  }
  expect(messages).toHaveLength(2);
  expect(messages.join("")).not.toContain("sensitive");
});

test("browser handoff confines a single ticket to a private self-submitting form", () => {
  const ticket = "abc12345".repeat(4);
  const file = launchFile(3210, ticket);
  try {
    expect(statSync(dirname(file.path)).mode & 0o777).toBe(0o700);
    expect(statSync(file.path).mode & 0o777).toBe(0o600);
    expect(file.path).not.toContain(ticket);
    const html = readFileSync(file.path, "utf8");
    expect(html).toContain(
      'method="post" action="http://127.0.0.1:3210/launch"',
    );
    expect(html).toContain('name="referrer" content="no-referrer"');
    expect(html).toContain('name="ticket" value="' + ticket + '"');
    expect(html.split(ticket)).toHaveLength(2);
  } finally {
    file.close();
  }
  expect(existsSync(dirname(file.path))).toBe(false);
  file.close();
});

test("browser handoff rejects invalid tickets and unbound ports", () => {
  for (const ticket of ["", "a".repeat(31), "A".repeat(32), '"><script>'])
    expect(() => launchFile(3210, ticket)).toThrow("Invalid dashboard launch");
  for (const port of [0, 1.5, 65536, NaN])
    expect(() => launchFile(port, "a".repeat(32))).toThrow(
      "Invalid dashboard launch",
    );
});
