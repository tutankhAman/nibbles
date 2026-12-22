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
import { acquireOwner } from "../../../../packages/storage/src/owner";
import { openRunner } from "../service";
import { challenges, channel } from "./channel";
import { endpoint } from "./endpoint";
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
    pointAt(redirect.port, "f".repeat(64));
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

test("a stale port receives no capability or command and cannot spoof success", async () => {
  const requests: string[] = [];
  const token = "a".repeat(64),
    shiftId = crypto.randomUUID(),
    key = "private.control";
  const stale = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      requests.push(
        JSON.stringify(Object.fromEntries(request.headers)) +
          (await request.text()),
      );
      return Response.json({
        kind: "accepted",
        state: "pausing",
        shiftId,
        revision: 2,
      });
    },
  });
  try {
    pointAt(stale.port, token);
    const outcome = await sendRunner(root, {
      op: "pause",
      shiftId,
      key,
      revision: 1,
    }).catch((error) => error);
    expect(requests).toHaveLength(1);
    for (const privateText of [token, shiftId, key, '"op"', '"revision"'])
      expect(requests[0].includes(privateText)).toBe(false);
    expect(outcome).toBeInstanceOf(RunnerError);
  } finally {
    await stale.stop(true);
  }
});

test("concurrent clients authenticate independent requests", async () => {
  const handle = mock(() => health);
  server = serveRunner(root, handle);
  const responses = await Promise.all(
    Array.from({ length: 20 }, () => sendRunner(root, { op: "health" })),
  );
  expect(responses.every((r) => r.pid === health.pid)).toBe(true);
  expect(handle).toHaveBeenCalledTimes(20);
});

test("the client verifies the command reply even after a successful probe", async () => {
  const token = "b".repeat(64);
  let commands = 0;
  const peer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const link = channel(token, new URL(request.url));
      const { packet } = link.receive(await request.json());
      if (!packet.ticket)
        return Response.json(link.respond(packet, 200, "c".repeat(64)));
      commands++;
      return Response.json(health);
    },
  });
  try {
    pointAt(peer.port, token);
    await expect(sendRunner(root, { op: "health" })).rejects.toThrow(
      "Runner unavailable",
    );
    expect(commands).toBe(1);
  } finally {
    await peer.stop(true);
  }
});

test("challenges are short-lived, single-use and bounded", () => {
  const tickets = challenges(8000);
  const id = tickets.issue();
  for (let i = 1; i < 256; i++) tickets.issue();
  expect(() => tickets.issue()).toThrow();
  expect(tickets.consume(id)).toBeTrue();
  expect(tickets.consume(id)).toBeFalse();
  expect(tickets.issue()).toHaveLength(64);
  const expired = challenges(0);
  const stale = expired.issue();
  expired.issue();
  expect(expired.consume(stale)).toBeFalse();
  expect(expired.consume(expired.issue())).toBeFalse();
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
function pointAt(port: number | undefined, token: string) {
  if (!port) throw Error("Missing test server port");
  writeFileSync(file, JSON.stringify({ version: 4, port, token }), {
    mode: 0o600,
  });
}
function descriptor(): { version: number; port: number; token: string } {
  return JSON.parse(readFileSync(file, "utf8"));
}

function client() {
  const { port, token } = descriptor();
  const url = endpoint(port);
  const link = channel(token, url);
  const post = (packet: unknown) =>
    fetch(url, {
      method: "POST",
      proxy: false,
      redirect: "error",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(packet),
    });
  async function issue() {
    const packet = link.request();
    const response = await post(packet);
    expect(response.status).toBe(200);
    return link.verify(packet, response.status, await response.json());
  }
  return { link, post, issue, url };
}

test("only one authenticated request can use a challenge and open its reply", async () => {
  const handle = mock(() => health);
  server = serveRunner(root, handle);
  const { link, post, issue, url } = client();
  const body = JSON.stringify({ op: "health" });
  const id = await issue();
  const packet = link.request(body, id);
  const other = link.request(body, id);
  const invalid = [
    link.request(body),
    { ...packet, ticket: await issue() },
    { ...packet, payload: packet.payload + "=" },
    channel("d".repeat(64), url).request(body, id),
  ];
  for (const request of invalid) {
    const response = await post(request);
    expect(response.status).toBe(403);
    expect(await response.text()).toBe("");
  }
  const response = await post(packet);
  expect(response.status).toBe(200);
  const raw = await response.json();
  expect(JSON.stringify(raw)).not.toContain('"ready"');
  expect(JSON.stringify(raw)).not.toContain(descriptor().token);
  expect(JSON.parse(link.verify(packet, 200, raw))).toEqual(health);
  expect(() => link.verify(other, 200, raw)).toThrow();
  expect(() => link.verify(packet, 500, raw)).toThrow();
  expect(() => link.receive({ ticket: id, payload: raw })).toThrow();
  expect((await post(packet)).status).toBe(403);
  expect((await post(other)).status).toBe(403);
  expect(handle).toHaveBeenCalledTimes(1);
});

test("authenticated malformed commands fail before dispatch", async () => {
  const handle = mock(() => health);
  server = serveRunner(root, handle);
  const { link, post, issue } = client();
  for (const body of [
    "not json",
    '{"op":"health","__proto__":{}}',
    '{"op":"start","plan":{"constructor":{}}}',
    '{"op":"ignored"}',
  ]) {
    const packet = link.request(body, await issue());
    const response = await post(packet);
    expect(response.status).toBe(400);
    const raw = await response.json();
    expect(JSON.parse(link.verify(packet, 400, raw))).toEqual({
      error: "invalid",
    });
  }
  expect(handle).not.toHaveBeenCalled();
});

test("the command limit applies to decrypted UTF-8 bytes", async () => {
  const handle = mock(() => health);
  server = serveRunner(root, handle);
  const { link, post, issue } = client();
  const json = '{"op":"health"}';
  const atLimit = json.padEnd(128 * 1024);
  const packet = link.request(atLimit, await issue());
  const response = await post(packet);
  expect(response.status).toBe(200);
  expect(JSON.parse(link.verify(packet, 200, await response.json()))).toEqual(
    health,
  );
  const oversized = await post(link.request(atLimit + " ", await issue()));
  expect(oversized.ok).toBeFalse();
  expect(handle).toHaveBeenCalledTimes(1);
});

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

test.each([undefined, 2, 3])(
  "only the runner holding the vault lock replaces a stale descriptor (version %s)",
  async (version) => {
    const called = mock(() => Response.json(health));
    const previous = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: called,
    });
    const old = { port: previous.port, token: "e".repeat(64), version };
    const machine = {
      reap: async () => 0,
      save: async () => {},
      async prepare(): Promise<never> {
        throw Error("unexpected work");
      },
    };
    try {
      const original = JSON.stringify(old);
      writeFileSync(file, original, { mode: 0o600 });
      await expect(sendRunner(root, { op: "health" })).rejects.toThrow(
        "Runner unavailable",
      );
      expect(called).not.toHaveBeenCalled();
      const lock = acquireOwner(join(root, "state"));
      try {
        await expect(openRunner(root, machine)).rejects.toThrow(
          "Vault already in use",
        );
        expect(readFileSync(file, "utf8")).toBe(original);
      } finally {
        lock.close();
      }
      const next = await openRunner(root, machine);
      try {
        expect(descriptor().version).toBe(4);
        expect(descriptor().token).not.toBe(old.token);
        expect(await sendRunner(root, { op: "health" })).toEqual(health);
        expect(called).not.toHaveBeenCalled();
      } finally {
        await next.close();
      }
      expect(existsSync(file)).toBeFalse();
    } finally {
      await previous.stop(true);
    }
  },
);

test("a future descriptor is never replaced", () => {
  const future = JSON.stringify({
    port: 8123,
    token: "e".repeat(64),
    version: 5,
  });
  writeFileSync(file, future, { mode: 0o600 });
  expect(() => serveRunner(root, () => health)).toThrow(RunnerError);
  expect(readFileSync(file, "utf8")).toBe(future);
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
  const url = endpoint(port);
  const request = (
    body: string | undefined,
    headers: Record<string, string> = {},
    path = "",
  ) =>
    fetch(url.href + path, {
      method: body === undefined ? "GET" : "POST",
      proxy: false,
      headers: {
        "content-type": "application/json",
        ...headers,
      },
      body,
    });
  const ok = JSON.stringify(channel(token, url).request());
  const replies = [
    request(undefined),
    request(ok, { origin: "null" }),
    request(ok, { host: "localhost:" + port }),
    request(ok, { authorization: "Bearer incorrect" }),
    request('{"op":"health"}', { authorization: "Bearer " + token }),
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
