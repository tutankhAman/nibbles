import { expect, test } from "bun:test";
import { RunnerError } from "../../runner/src/rpc/protocol";
import { recording, shiftId } from "./fixtures/recording";
import { createApi, type DashboardBridge } from "./routes";
import { Sessions } from "./session";

const host = "127.0.0.1:3757";
const origin = "http://" + host;
const shift = "/v1/shifts/" + shiftId;
const mutationId = "a".repeat(64);
const postHeaders = { origin, "content-type": "application/json" };
function request(path: string, headers: Record<string, string>, body?: string) {
  return new Request(origin + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { host, ...headers },
    body,
  });
}

async function app(
  dispatch: DashboardBridge["dispatch"] = async (input) => input,
  onProbe?: (request: Request) => void,
) {
  const sessions = new Sessions(3757);
  const seen: unknown[] = [];
  const reads: string[] = [];
  const api = createApi(
    sessions,
    {
      async dispatch(input, signal, active) {
        seen.push(input);
        return dispatch(input, signal, active);
      },
      reader(id) {
        reads.push(id);
        return {
          status: async () => ({
            shiftId,
            ended: 1,
            latest: recording.at(-1)!,
          }),
          events: async (after, limit) => recording.slice(after, after + limit),
        };
      },
    },
    onProbe,
  );
  const raw = async (req: Request) => api.fetch(req);
  const code = sessions.issue();
  const pair = () =>
    raw(request("/v1/pair", postHeaders, JSON.stringify({ code })));
  const result = await pair();
  if (result.status !== 200) throw Error("Fixture pairing failed");
  const cookie = result.headers.get("set-cookie")!.split(";")[0];
  const { csrf } = (await result.json()) as { csrf: string };
  const auth = { cookie, "x-nibbles-csrf": csrf };
  const get = (path: string, headers: Record<string, string> = {}) =>
    raw(request(path, { ...auth, ...headers }));
  const post = (
    path: string,
    body: unknown,
    headers: Record<string, string> = {},
  ) =>
    raw(
      request(
        path,
        { ...postHeaders, ...auth, ...headers },
        JSON.stringify(body),
      ),
    );
  return { seen, reads, raw, pair, auth, get, post };
}

test("extend the connection only for authorized setup probes with a parsed body", async () => {
  const probes: Request[] = [];
  const { get, post } = await app(undefined, (req) => probes.push(req));
  const path = "/v1/setup";
  const check = { action: "check" };
  expect((await post(path, check, { origin: "null" })).status).toBe(403);
  expect((await post(path + "?bad", check)).status).toBe(400);
  expect((await post(path, null)).status).toBe(400);
  expect((await post(path, { action: "account" })).status).toBe(200);
  expect((await get("/v1/status")).status).toBe(200);
  expect(
    (await post("/v1/shifts", { key: "request-123", settings: {} })).status,
  ).toBe(200);
  expect(probes).toHaveLength(0);
  for (const action of ["check", "preflight"]) {
    expect((await post(path, { action })).status).toBe(200);
    expect(probes).toHaveLength(1);
    const req = probes.pop()!;
    expect(req.url).toBe(origin + path);
    expect(req.method).toBe("POST");
    expect(req.bodyUsed).toBe(true);
  }
});

test("translate all read endpoints to exact RPC operations", async () => {
  const { get, seen } = await app();
  const cases: [string, unknown][] = [
    ["/v1/health", { op: "health" }],
    ["/v1/status", { op: "status" }],
    ["/v1/shifts", { op: "history", offset: 0, limit: 25 }],
    ["/v1/shifts?offset=41&limit=11", { op: "history", offset: 41, limit: 11 }],
    [shift, { op: "status", shiftId }],
    [
      shift + "/log?after=14&limit=16",
      { op: "events", shiftId, after: 14, limit: 16 },
    ],
    [shift + "/report", { op: "report", shiftId }],
    [shift + "/markdown", { op: "markdown", shiftId }],
    [
      shift +
        "/findings?offset=0&limit=3&module=getDay&metric=gaps&review=local&outcome=Mixed",
      {
        op: "findings",
        shiftId,
        query: {
          offset: 0,
          limit: 3,
          module: "getDay",
          metric: "gaps",
          review: "local",
          outcome: "Mixed",
        },
      },
    ],
    [
      shift + "/proof/0/" + mutationId,
      { op: "proof", shiftId, slot: 0, mutationId },
    ],
  ];
  for (const [path, input] of cases) {
    const res = await get(path);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(input);
  }
  expect(seen).toEqual(cases.map((c) => c[1]));
});

test("translate writes without allowing a body to override the route", async () => {
  const { post } = await app();
  const body = { preset: "trial", module: "getDay" };
  const key = "request-123";
  expect(await (await post("/v1/setup", body)).json()).toEqual({
    op: "setup",
    body,
  });
  expect(
    await (await post("/v1/shifts", { key, settings: body })).json(),
  ).toEqual({ op: "start", key, settings: body });
  for (const op of ["pause", "resume", "end"]) {
    const command = { op, key, revision: 0 };
    expect(await (await post(shift + "/commands", command)).json()).toEqual({
      ...command,
      shiftId,
    });
  }
});

test("reject malformed IDs, queries and command envelopes without dispatch", async () => {
  const { get, post, seen } = await app();
  for (const path of [
    "/v1/status?key=unsafe",
    "/v1/shifts?offset=1&offset=2",
    "/v1/shifts?after=1",
    "/v1/shifts/invalid",
    shift + "/report?q=1",
    shift + "/findings?metric=other",
    shift + "/findings?module=constructor",
    shift + "/findings?limit=101",
    shift + "/proof/01/" + mutationId,
    shift + "/proof/1/" + mutationId.toUpperCase(),
    shift + "/log?after=1.2",
    shift + "/log?limit=301",
    shift + "/log?limit=0",
  ])
    expect((await get(path)).status).toBe(400);
  for (const [path, input] of [
    ["/v1/setup?query=bad", {}],
    ["/v1/shifts", { op: "end", key: "key", settings: {} }],
    ["/v1/shifts", { key: "key" }],
    [shift + "/commands", { shiftId, key: "key", op: "pause", revision: 1 }],
    [shift + "/commands", { op: "start", revision: 2, key: "key" }],
    [shift + "/commands", { op: "end", revision: -1, key: "key" }],
    [shift + "/commands", { op: "pause", revision: 1, key: "" }],
  ] as const)
    expect((await post(path, input)).status).toBe(400);
  expect(seen).toEqual([]);
});

test("check pairing, same-origin session, SSE and logout before touching a reader", async () => {
  const { raw, get, post, auth, pair, seen, reads } = await app();
  expect((await pair()).status).toBe(403);
  expect((await get("/v1/session")).status).toBe(204);
  for (const path of ["/v1/session", "/v1/health", shift + "/events"]) {
    expect((await raw(request(path, {}))).status).toBe(401);
    expect((await raw(request(path, { cookie: auth.cookie }))).status).toBe(
      403,
    );
    expect((await get(path, { origin: "http://127.0.0.1:8013" })).status).toBe(
      403,
    );
  }
  expect(
    (await post("/v1/setup", { mode: "trial" }, { origin: "null" })).status,
  ).toBe(403);
  expect(seen).toEqual([]);
  expect(reads).toEqual([]);
  const sse = await get(shift + "/events", { "last-event-id": "61" });
  expect(sse.headers.get("content-type")).toContain("text/event-stream");
  const text = await sse.text();
  expect(text.match(/^id: \d+$/gm)).toEqual(["id: 62", "id: 63"]);
  expect(text).toEndWith('event: done\ndata: {"cursor":63}\n\n');
  expect(reads).toEqual([shiftId]);
  expect((await post("/v1/logout", {})).status).toBe(204);
  expect((await get("/v1/status")).status).toBe(401);
});

test("conflicts preserve the original receipt while internal failures stay private", async () => {
  const receipt = { kind: "conflict", revision: 13 };
  const { post } = await app(async () => receipt);
  const res = await post(shift + "/commands", {
    op: "pause",
    key: "request",
    revision: 2,
  });
  expect(res.status).toBe(409);
  expect(await res.json()).toEqual(receipt);

  for (const code of [
    "invalid",
    "failed",
    "credential",
    "unavailable",
    "other",
  ] as const) {
    const error =
      code === "other" ? new Error("do not echo") : new RunnerError(code);
    const { get } = await app(async () => {
      throw error;
    });
    const response = await get("/v1/health");
    expect(response.status).toBe(code === "invalid" ? 400 : 503);
    expect(await response.json()).toEqual({
      error: code === "invalid" ? "invalid" : "unavailable",
    });
  }
});

test("revoking an active session with work in flight prevents response disclosure", async () => {
  const started = Promise.withResolvers<() => boolean>();
  const finish = Promise.withResolvers<void>();
  const { get, post } = await app(async (_, signal, active) => {
    expect(signal.aborted).toBeFalse();
    started.resolve(active);
    await finish.promise;
    return { private: "do not echo" };
  });
  const response = get("/v1/status");
  const active = await started.promise;
  expect(active()).toBeTrue();
  expect((await post("/v1/logout", {})).status).toBe(204);
  expect(active()).toBeFalse();
  finish.resolve();
  const result = await response;
  expect(result.status).toBe(401);
  expect(await result.json()).toEqual({ error: "unauthorized" });
});

test("rejected requests do not create readers or reveal route or parser details", async () => {
  const { get, raw, seen, reads, auth } = await app();
  expect((await get(shift + "/events?after=-1")).status).toBe(400);
  expect(
    (await get(shift + "/events", { "last-event-id": "1,2" })).status,
  ).toBe(400);
  const missing = await get("/v1/missing/details");
  expect(missing.status).toBe(404);
  expect(await missing.json()).toEqual({ error: "not_found" });
  for (const body of ['{"key":"private"', '{"key":1,"key":2}', "null"]) {
    const result = await raw(
      request("/v1/setup", { ...postHeaders, ...auth }, body),
    );
    expect(result.status).toBe(400);
    expect(await result.json()).toEqual({ error: "invalid" });
  }
  expect(seen).toEqual([]);
  expect(reads).toEqual([]);
});

test("logout during an upload stops the command before dispatch", async () => {
  const probes: Request[] = [];
  const { raw, auth, post, seen } = await app(undefined, (req) =>
    probes.push(req),
  );
  const pulling = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const body = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        pulling.resolve();
        await finish.promise;
        controller.enqueue(new TextEncoder().encode('{"action":"check"}'));
        controller.close();
      },
    },
    { highWaterMark: 0 },
  );
  const upload = raw(
    new Request(origin + "/v1/setup", {
      headers: { host, ...postHeaders, ...auth },
      method: "POST",
      body,
    }),
  );
  await pulling.promise;
  expect((await post("/v1/logout", {})).status).toBe(204);
  finish.resolve();
  const result = await upload;
  expect(result.status).toBe(401);
  expect(seen).toEqual([]);
  expect(probes).toHaveLength(0);
});
