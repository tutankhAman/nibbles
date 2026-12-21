import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { Database } from "bun:sqlite";
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { trialPlan } from "../../../../packages/contracts/src";
import { ledgerSql } from "../../../../packages/storage/src/ledger";
import {
  Registry,
  shiftSql,
} from "../../../../packages/storage/src/shifts/registry";
import {
  RunnerError,
  sendRunner,
  serveRunner,
  type RequestData,
} from "./index";

let root: string, file: string;
let server: ReturnType<typeof serveRunner> | undefined;
const health = { live: true, ready: true, pid: process.pid };
test("a registry reply must match the requested identity, cursor and limit", async () => {
  using db = new Database(":memory:", { strict: true });
  db.exec(ledgerSql + shiftSql);
  const registry = new Registry(db);
  const accepted = registry.start("test", trialPlan("isBefore"), Date.now());
  const { shiftId } = accepted;
  const events = registry.events(shiftId);
  server = serveRunner(root, (request) => {
    if (request.op === "events") return events;
    if (request.op === "history")
      return [registry.get(shiftId), registry.get(shiftId)];
    if (request.op === "status")
      return {
        ...registry.get(shiftId),
        totals: registry.ledger.totals(shiftId),
        latest: events[0],
        checkpoint: 0,
        activeJob: null,
      };
    return accepted;
  });
  const request = { op: "events", shiftId, after: 0, limit: 1 } as const;
  expect(await sendRunner(root, request)).toEqual(events);
  expect((await sendRunner(root, { op: "status", shiftId }))?.latest).toEqual(
    events[0],
  );
  for (const bad of [
    { ...request, after: 1 },
    { ...request, shiftId: crypto.randomUUID() },
    { op: "history", limit: 1, offset: 0 },
    { op: "pause", shiftId: crypto.randomUUID(), key: "pause", revision: 1 },
  ] as const)
    await expect(sendRunner(root, bad)).rejects.toThrow(
      "Runner operation failed",
    );
});

test("client does not follow redirects or leak an aborted request to another server", async () => {
  const called = mock(() => Response.json(health));
  const target = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: called });
  const redirect = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => Response.redirect(target.url, 307),
  });
  try {
    writeFileSync(
      file,
      JSON.stringify({ port: redirect.port, token: "f".repeat(64) }),
      { mode: 0o600 },
    );
    await expect(sendRunner(root, { op: "health" })).rejects.toThrow(
      RunnerError,
    );
    await expect(
      sendRunner(root, { op: "health" }, AbortSignal.abort("private")),
    ).rejects.toThrow(RunnerError);
    expect(called).not.toHaveBeenCalled();
  } finally {
    await redirect.stop(true);
    await target.stop(true);
  }
});
beforeEach(() => {
  root = mkdtempSync(join(realpathSync(tmpdir()), "rpc-"));
  file = join(root, "runner.json");
});
afterEach(async () => {
  await server?.close();
  server = undefined;
  rmSync(root, { recursive: true, force: true });
});
function descriptor(): { port: number; token: string } {
  return JSON.parse(readFileSync(file, "utf8"));
}

test("the loopback server uses a private rotating capability and cleans up only its descriptor", async () => {
  const handle = mock(() => health);
  server = serveRunner(root, handle);
  const old = descriptor();
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(old.token).toHaveLength(64);
  expect(await sendRunner(root, { op: "health" })).toEqual(health);
  expect(handle).toHaveBeenCalledWith({ op: "health" });
  await server.close();
  expect(existsSync(file)).toBe(false);
  await expect(sendRunner(root, { op: "health" })).rejects.toThrow(RunnerError);
  writeFileSync(file, JSON.stringify(old), { mode: 0o600 });
  server = serveRunner(root, handle);
  expect(descriptor().token).not.toBe(old.token);
  writeFileSync(file, JSON.stringify(old));
  await server.close();
  expect(descriptor()).toEqual(old);
});

test("links, unsafe permissions and unrelated files fail closed", async () => {
  const other = join(root, "unrelated");
  writeFileSync(other, "do not replace", { mode: 0o600 });
  for (const link of [symlinkSync, linkSync]) {
    link(other, file);
    expect(() => serveRunner(root, () => health)).toThrow(RunnerError);
    await expect(sendRunner(root, { op: "health" })).rejects.toThrow(
      RunnerError,
    );
    rmSync(file);
  }
  for (const mode of [0o644, 0o600]) {
    writeFileSync(file, "private");
    chmodSync(file, mode);
    expect(() => serveRunner(root, () => health)).toThrow(RunnerError);
    expect(readFileSync(file, "utf8")).toBe("private");
  }
  expect(readFileSync(other, "utf8")).toBe("do not replace");
});

test("requests must be local authenticated POST JSON without an Origin", async () => {
  const handle = mock(() => health);
  server = serveRunner(root, handle);
  const { port, token } = descriptor();
  const url = `http://127.0.0.1:${port}/rpc`;
  const request = (
    body: string | undefined,
    headers: Record<string, string> = {},
    path = "",
  ) =>
    fetch(url + path, {
      method: body === undefined ? "GET" : "POST",
      proxy: false,
      headers: {
        "content-type": "application/json",
        authorization: "Bearer " + token,
        ...headers,
      },
      body,
    });
  const ok = JSON.stringify({ op: "health" });
  const replies = [
    request(undefined),
    request(ok, { origin: "null" }),
    request(ok, { host: "localhost:" + port }),
    request(ok, { authorization: "Bearer incorrect" }),
    request(ok, { "content-type": "text/plain" }),
    request(ok, {}, "?unsafe"),
    request("not json"),
    request('{"op":"health","__proto__":{}}'),
    request('{"op":"start","plan":{"constructor":{}}}'),
    request(" ".repeat(128 * 1024) + ok),
  ];
  for (const response of await Promise.all(replies)) {
    expect(response.ok).toBe(false);
    expect(response.headers.has("access-control-allow-origin")).toBe(false);
    expect(await response.text()).not.toContain(token);
  }
  expect(handle).not.toHaveBeenCalled();
});

test("request validation precedes transport and never echoes invalid inputs", async () => {
  const handle = mock(() => health);
  server = serveRunner(root, handle);
  const id = crypto.randomUUID();
  for (const bad of [
    { op: "status", shiftId: "bad" },
    { op: "history", offset: 0, limit: 301 },
    { op: "events", shiftId: id, after: -1, limit: 3 },
    { op: "resume", shiftId: id, key: "private", revision: 1.5 },
    { op: "start", key: "a".repeat(129), plan: trialPlan("isBefore") },
    { op: "pause", key: "not a key", shiftId: id, revision: 1 },
    { op: "health", secret: "private" },
    Object.create({ op: "health" }),
  ])
    await expect(sendRunner(root, bad as RequestData)).rejects.toThrow(
      "Invalid runner request",
    );
  expect(handle).not.toHaveBeenCalled();
});

test("handler failures and malformed responses are never forwarded verbatim", async () => {
  server = serveRunner(root, (request) => {
    if (request.op === "health") return { ...health, secret: "private" };
    if (request.op === "start") throw new RunnerError("credential");
    throw Error("private");
  });
  await expect(sendRunner(root, { op: "health" })).rejects.toThrow(
    "Runner operation failed",
  );
  await expect(sendRunner(root, { op: "status" })).rejects.toThrow(
    "Runner operation failed",
  );
  await expect(
    sendRunner(root, { op: "start", plan: trialPlan("isAfter"), key: "ok" }),
  ).rejects.toThrow("Missing model credential");
});
