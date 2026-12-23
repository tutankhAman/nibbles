import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { browserTrust } from "./trust";
import { trustedSeconds } from "../session-policy";
import { expect, test } from "bun:test";
import { Sessions } from "./session";
import { EventStreams } from "./events";
import { recording, shiftId } from "./fixtures/recording";
import { sessionSeconds } from "./loopback";

const host = "127.0.0.1:3757";
const origin = "http://" + host;
function get(path = "/v1/session", headers: Record<string, string> = {}) {
  return new Request(origin + path, { headers: { host, ...headers } });
}
function post(
  path: string,
  body: BodyInit | null,
  headers: Record<string, string> = {},
  signal?: AbortSignal,
) {
  return new Request(origin + path, {
    method: "POST",
    headers: { host, origin, "content-type": "application/json", ...headers },
    body,
    signal,
  });
}
function pair(code: string) {
  return post("/v1/pair", JSON.stringify({ code }));
}
async function auth(sessions: Sessions, request: Request) {
  const response = await sessions.route(request);
  if (!response) throw Error("unhandled authentication path");
  return response;
}
async function login(sessions: Sessions, code = sessions.issue()) {
  const response = await auth(sessions, pair(code));
  expect(response.status).toBe(200);
  const header = response.headers.get("set-cookie")!;
  const cookie = header.split(";")[0];
  const { csrf } = (await response.json()) as { csrf: string };
  return {
    response,
    header,
    cookie,
    csrf,
    authHeaders: { cookie, "x-nibbles-csrf": csrf },
  };
}
function lease(sessions: Sessions, request: Request) {
  const result = sessions.authorize(request);
  if (result instanceof Response) throw Error("Expected a session lease");
  return result;
}
async function denied(response: unknown, status = 403) {
  expect(response).toBeInstanceOf(Response);
  if (!(response instanceof Response)) throw Error();
  expect(response.status).toBe(status);
  expect(response.headers.has("set-cookie")).toBeFalse();
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(await response.json()).toEqual({
    error: status === 401 ? "unauthorized" : "forbidden",
  });
}

test("pairing uses an independent terminal code, session cookie and origin-bound CSRF token", async () => {
  const sessions = new Sessions(3757);
  expect(sessions.local(get("/"))).toBeTrue();
  expect(await sessions.route(get("/v1/shifts"))).toBeUndefined();
  await denied(await auth(sessions, get()), 401);
  const code = sessions.issue();
  expect(code).toMatch(/^[0-9a-f]{32}$/);
  const { response, header, cookie, csrf, authHeaders } = await login(
    sessions,
    code,
  );
  expect(header).toContain("SameSite=Strict");
  expect(header).toContain("HttpOnly");
  expect(header).toContain("Max-Age=" + sessionSeconds);
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(cookie).toMatch(/^nibbles_3757=[0-9a-f]{64}$/);
  expect(csrf).toMatch(/^[0-9a-f]{64}$/);
  expect(header).not.toContain(csrf);
  expect(header).not.toContain(code);
  expect(JSON.stringify(sessions)).not.toContain(csrf);
  expect(JSON.stringify(sessions)).not.toContain(cookie.split("=")[1]);
  const refresh = await auth(sessions, get("/v1/session", authHeaders));
  expect(refresh.headers.has("set-cookie")).toBeFalse();
  expect(refresh.status).toBe(204);
  expect(await refresh.text()).toBe("");
  await denied(await auth(sessions, pair(code)));
  const authorized = lease(sessions, get("/v1/shifts", authHeaders));
  expect(authorized.active()).toBeTrue();
  expect(JSON.stringify(authorized)).toBe("{}");
});

test("one code accepts exactly one simultaneous redemption and invalidates previous codes", async () => {
  const sessions = new Sessions(3757);
  const initial = sessions.issue();
  const code = sessions.issue();
  expect(code).not.toBe(initial);
  await denied(await auth(sessions, pair(initial)));
  const results = await Promise.all(
    Array.from({ length: 4 }, () => auth(sessions, pair(code))),
  );
  expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([
    200, 403, 403, 403,
  ]);
  expect(results.filter((r) => r.headers.has("set-cookie"))).toHaveLength(1);
});

test("one pending code expires after two minutes or five failed guesses", async () => {
  let now = 10000;
  const sessions = new Sessions(3757, () => now);
  const stale = sessions.issue();
  now += 120000;
  await denied(await auth(sessions, pair(stale)));
  const code = sessions.issue();
  const wrong = (code[0] === "f" ? "0" : "f") + code.slice(1);
  for (let index = 0; index < 5; index++)
    await denied(await auth(sessions, pair(wrong)));
  await denied(await auth(sessions, pair(code)));
  const next = sessions.issue();
  now += 119999;
  await login(sessions, next);
});

test("session lifetime is absolute and a clock rollback cannot revive access", async () => {
  let now = 300000;
  const sessions = new Sessions(3757, () => now);
  const invalid = sessions.issue();
  now -= 1;
  await denied(await auth(sessions, pair(invalid)));
  now += 1;
  await denied(await auth(sessions, pair(invalid)));
  const first = await login(sessions);
  const view = lease(sessions, get("/v1/shifts", first.authHeaders));
  now += sessionSeconds * 1000 - 1;
  expect(view.active()).toBeTrue();
  now += 1;
  expect(view.active()).toBeFalse();
  await denied(
    await auth(sessions, get("/v1/session", first.authHeaders)),
    401,
  );
  const second = await login(sessions);
  const active = lease(sessions, get("/v1/shifts", second.authHeaders));
  now -= 1;
  expect(active.active()).toBeFalse();
  now += 1;
  expect(active.active()).toBeFalse();
});

test("same-origin writes require both the cookie and matching CSRF token", async () => {
  const sessions = new Sessions(3757);
  const { cookie, csrf, authHeaders } = await login(sessions);
  const send = (headers: Record<string, string>) =>
    post("/v1/shifts", "{}", headers);
  expect(lease(sessions, send(authHeaders)).active()).toBeTrue();
  await denied(sessions.authorize(send({ "x-nibbles-csrf": csrf })), 401);
  await denied(sessions.authorize(send({ cookie })));
  await denied(sessions.authorize(send({ ...authHeaders, origin: "null" })));
  await denied(
    sessions.authorize(send({ ...authHeaders, host: "localhost:3757" })),
  );
  await denied(
    sessions.authorize(send({ ...authHeaders, "x-nibbles-csrf": "invalid" })),
  );
  const duplicate = send(authHeaders);
  duplicate.headers.append("X-Nibbles-CSRF", csrf);
  await denied(sessions.authorize(duplicate));
  await denied(
    sessions.authorize(
      send({ ...authHeaders, cookie: cookie + "; " + cookie }),
    ),
    401,
  );
  const old = lease(sessions, get("/v1/shifts", authHeaders));
  const replacement = await login(sessions);
  expect(old.active()).toBeFalse();
  await denied(sessions.authorize(send(authHeaders)), 401);
  await denied(
    sessions.authorize(
      send({ cookie: replacement.cookie, "x-nibbles-csrf": csrf }),
    ),
  );
});

test("logout requires a protected, empty JSON object and invalidates outstanding leases", async () => {
  const sessions = new Sessions(3757);
  const { cookie, authHeaders } = await login(sessions);
  const view = lease(sessions, get("/v1/shifts", authHeaders));
  await denied(await auth(sessions, post("/v1/logout", "{}", { cookie })));
  await denied(
    await auth(sessions, post("/v1/logout", '{"x":true}', authHeaders)),
  );
  expect(view.active()).toBeTrue();
  const response = await auth(sessions, post("/v1/logout", "{}", authHeaders));
  expect(response.status).toBe(204);
  expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
  expect(await response.text()).toBe("");
  expect(view.active()).toBeFalse();
  await denied(await auth(sessions, get("/v1/session", authHeaders)), 401);
  const next = await login(sessions);
  const code = sessions.issue();
  sessions.revoke();
  await denied(await auth(sessions, pair(code)));
  await denied(await auth(sessions, get("/v1/session", next.authHeaders)), 401);
});

test("pairing accepts only a short unambiguous payload on its dedicated endpoint", async () => {
  const sessions = new Sessions(3757);
  const code = sessions.issue();
  const body = JSON.stringify({ code });
  for (const request of [
    get("/v1/pair"),
    get("/v1/logout"),
    post("/v1/session", "{}"),
    post("/v1/pair?code=" + code, body),
    post("/v1/pair", body, { origin: "http://127.0.0.1:1234" }),
    post("/v1/pair", body, { host: "localhost:3757" }),
    post("/v1/pair", body, { "content-length": "1" }),
    post("/v1/pair", body, { "content-length": "254" }),
    post("/v1/pair", body, { "content-length": "257" }),
    post("/v1/pair", null),
    post("/v1/pair", body + " ".repeat(257)),
    post("/v1/pair", new Uint8Array([255])),
    post("/v1/pair", '{"code":"' + code + '","code":"' + code + '"}'),
    post("/v1/pair", '{"other":true,"code":"' + code + '"}'),
    post("/v1/pair", JSON.stringify([code])),
    post("/v1/pair", body.slice(0, -1)),
    post("/v1/pair", body, {}, AbortSignal.abort()),
  ])
    await denied(await auth(sessions, request));
  const good = post("/v1/pair", ' { "code" : "' + code + '" } ');
  expect((await auth(sessions, good)).status).toBe(200);
});

function pendingBody() {
  const ready = Promise.withResolvers<void>();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let cancelled = false;
  return {
    body: new ReadableStream<Uint8Array>(
      {
        start(stream) {
          controller = stream;
        },
        pull() {
          ready.resolve();
        },
        cancel() {
          cancelled = true;
        },
      },
      { highWaterMark: 0 },
    ),
    waiting: ready.promise,
    cancelled: () => cancelled,
    finish(value: string) {
      controller.enqueue(new TextEncoder().encode(value));
      controller.close();
    },
  };
}

test("an interrupted body is discarded without consuming a valid pairing code", async () => {
  const sessions = new Sessions(3757);
  const code = sessions.issue();
  const source = pendingBody();
  const abort = new AbortController();
  const pending = auth(
    sessions,
    post("/v1/pair", source.body, {}, abort.signal),
  );
  await source.waiting;
  abort.abort("private");
  await denied(await pending);
  expect(source.cancelled()).toBeTrue();
  await login(sessions, code);
});

test("a delayed request cannot redeem a superseded pairing code", async () => {
  const sessions = new Sessions(3757);
  const old = sessions.issue();
  const source = pendingBody();
  const pending = auth(sessions, post("/v1/pair", source.body));
  await source.waiting;
  const code = sessions.issue();
  source.finish(JSON.stringify({ code: old }));
  await denied(await pending);
  await login(sessions, code);
});

test("a delayed logout cannot invalidate a replacement session", async () => {
  const sessions = new Sessions(3757);
  const previous = await login(sessions);
  const source = pendingBody();
  const pending = auth(
    sessions,
    post("/v1/logout", source.body, previous.authHeaders),
  );
  await source.waiting;
  const replacement = await login(sessions);
  source.finish("{}");
  await denied(await pending, 401);
  expect(
    lease(sessions, get("/v1/shifts", replacement.authHeaders)).active(),
  ).toBeTrue();
});

test("a session lease expires on request cancellation or invalid time", async () => {
  let now = 0;
  const sessions = new Sessions(3757, () => now);
  const { authHeaders } = await login(sessions);
  const abort = new AbortController();
  const current = lease(
    sessions,
    new Request(origin + "/v1/shifts", {
      headers: { host, ...authHeaders },
      signal: abort.signal,
    }),
  );
  abort.abort();
  expect(current.active()).toBeFalse();
  const second = lease(sessions, get("/v1/shifts", authHeaders));
  now = Number.NaN;
  expect(second.active()).toBeFalse();
  expect(() => sessions.issue()).toThrow();
});

test("logout fences a pending page of real recorded events", async () => {
  const sessions = new Sessions(3757);
  const { authHeaders } = await login(sessions);
  const request = get(
    "/v1/shifts/" + shiftId + "/events?after=61",
    authHeaders,
  );
  const access = lease(sessions, request);
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const stream = new EventStreams().response(
    request,
    shiftId,
    {
      status: async () => ({ shiftId, latest: recording.at(-1)!, ended: 1 }),
      async events(after, limit) {
        started.resolve();
        await release.promise;
        return recording.slice(after, after + limit);
      },
    },
    access.active,
  );
  const received = stream.text();
  await started.promise;
  expect(
    (await auth(sessions, post("/v1/logout", "{}", authHeaders))).status,
  ).toBe(204);
  release.resolve();
  expect(await received).toBe(
    ': connected\n\nevent: expired\ndata: {"cursor":61}\n\n',
  );
});

test("a body reader failure cannot leak its diagnostic or revoke the pending code", async () => {
  const sessions = new Sessions(3757);
  const code = sessions.issue();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.error(Error("private"));
    },
  });
  await denied(await auth(sessions, post("/v1/pair", stream)));
  const consumed = pair(code);
  await consumed.text();
  await denied(await auth(sessions, consumed));
  await login(sessions, code);
});

test("a cookie alone cannot recover the session or authorize reads and event streams", async () => {
  const sessions = new Sessions(3757);
  const { cookie, csrf, authHeaders } = await login(sessions);
  await denied(await auth(sessions, get("/v1/session", { cookie })));
  for (const path of [
    "/v1/session",
    "/v1/shifts",
    "/v1/shifts/" + shiftId + "/events?after=1",
  ]) {
    const read = (headers: Record<string, string>) =>
      sessions.authorize(get(path, headers));
    await denied(read({ cookie }));
    await denied(read({ "x-nibbles-csrf": csrf }), 401);
    await denied(read({ cookie, "x-nibbles-csrf": cookie.split("=")[1] }));
    await denied(read({ ...authHeaders, origin: "http://127.0.0.1:8080" }));
    const duplicate = get(path, authHeaders);
    duplicate.headers.append("X-Nibbles-CSRF", csrf);
    await denied(sessions.authorize(duplicate));
    expect(lease(sessions, get(path, authHeaders)).active()).toBeTrue();
  }
  const replacement = await login(sessions);
  await denied(
    await auth(
      sessions,
      get("/v1/session", {
        cookie: replacement.cookie,
        "x-nibbles-csrf": csrf,
      }),
    ),
  );
});

function launch(ticket: string, headers: Record<string, string> = {}) {
  return post("/launch", "ticket=" + ticket, {
    origin: "null",
    "content-type": "application/x-www-form-urlencoded",
    "sec-fetch-site": "cross-site",
    "sec-fetch-mode": "navigate",
    "sec-fetch-dest": "document",
    ...headers,
  });
}

test("only the private launch form can redeem a ticket, once, before pairing", async () => {
  const sessions = new Sessions(3757);
  const manual = sessions.issue();
  const ticket = sessions.issueLaunch();
  await denied(await auth(sessions, pair(ticket)));
  const rejected: Record<string, string>[] = [
    { origin },
    { origin: "https://example.org" },
    { host: "localhost:3757" },
    { "sec-fetch-dest": "iframe" },
    { "sec-fetch-mode": "cors" },
    { "x-forwarded-host": host },
    { "content-type": "application/json" },
  ];
  for (const headers of rejected)
    await denied(await sessions.exchange(launch(ticket, headers)));
  expect(await sessions.exchange(launch(manual))).toBeUndefined();
  expect(
    await sessions.exchange(launch(ticket + "&ticket=" + ticket)),
  ).toBeUndefined();
  const results = await Promise.all([
    sessions.exchange(launch(ticket)),
    sessions.exchange(launch(ticket)),
  ]);
  const codes = results.filter(
    (value): value is string => typeof value === "string",
  );
  expect(codes).toHaveLength(1);
  expect(codes[0]).not.toBe(ticket);
  const { authHeaders } = await login(sessions, codes[0]);
  await denied(await auth(sessions, pair(codes[0])));
  await denied(await auth(sessions, pair(manual)));
  expect(lease(sessions, get("/v1/session", authHeaders)).active()).toBe(true);
});

test("launch exchange never extends the deadline and manual pairing cancels launch", async () => {
  let now = 0;
  const sessions = new Sessions(3757, () => now);
  const ticket = sessions.issueLaunch();
  now = 119999;
  const code = await sessions.exchange(launch(ticket));
  if (typeof code !== "string") throw Error();
  now++;
  await denied(await auth(sessions, pair(code)));
  const expired = sessions.issueLaunch();
  now += 120000;
  expect(await sessions.exchange(launch(expired))).toBeUndefined();
  const manual = sessions.issue();
  const late = sessions.issueLaunch();
  await login(sessions, manual);
  expect(await sessions.exchange(launch(late))).toBeUndefined();
  const abandoned = sessions.issueLaunch();
  sessions.revoke();
  expect(await sessions.exchange(launch(abandoned))).toBeUndefined();
});

test("trusted profiles survive restart, renew independently and sign out permanently", async () => {
  const home = mkdtempSync(join(tmpdir(), "browser-trust-"));
  try {
    let time = Date.now();
    const restart = () =>
      new Sessions(3757, () => time, browserTrust(home, 3757));
    const server = restart();
    const ardia = await login(server);
    const second = await login(server);
    const file = join(home, "dashboard-browsers-3757.json");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const disk = readFileSync(file, "utf8");
    for (const profile of [ardia, second]) {
      expect(disk).not.toContain(profile.csrf);
      expect(disk).not.toContain(profile.cookie.split("=")[1]);
    }
    expect(browserTrust(home, 3758).load()).toEqual([]);
    const request = (browser: typeof ardia) =>
      get("/v1/session", browser.authHeaders);
    const old = lease(server, request(ardia));
    server.revoke();
    expect(old.active()).toBeFalse();
    time += 24 * 60 * 60 * 1000;
    const live = restart();
    expect((await auth(live, request(ardia))).status).toBe(204);
    expect((await auth(live, request(second))).status).toBe(204);
    await denied(
      await auth(
        live,
        get("/v1/session", {
          cookie: second.cookie,
          "x-nibbles-csrf": ardia.csrf,
        }),
      ),
    );
    expect(
      (await auth(live, post("/v1/logout", "{}", second.authHeaders))).status,
    ).toBe(204);
    time += (trustedSeconds - 3600) * 1000;
    const again = restart();
    await denied(await auth(again, request(second)), 401);
    expect(lease(again, request(ardia)).active()).toBeTrue();
    time += 3600 * 1000;
    await denied(await auth(restart(), request(ardia)), 401);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
