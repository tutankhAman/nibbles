import { expect, test } from "bun:test";
import { treaty } from "@elysiajs/eden";
import { recording, shiftId } from "./fixtures/recording";
import { site } from "./fixtures/site";
import {
  startDashboard,
  type DashboardApi,
  type DashboardOptions,
} from "./server";
import { maxBodyBytes } from "./body";

const defaults: Pick<DashboardOptions, "dispatch" | "reader"> = {
  dispatch: async (input) => input,
  reader: () => ({
    status: async () => ({ shiftId, latest: recording.at(-1)!, ended: 1 }),
    events: async (after, limit) => recording.slice(after, after + limit),
  }),
};

function host(root: string, overrides: Partial<typeof defaults> = {}) {
  const app = startDashboard({ root, port: 0, ...defaults, ...overrides });
  const origin = "http://127.0.0.1:" + app.port;
  const call = (path: string, options: RequestInit = {}) =>
    fetch(origin + path, {
      redirect: "error",
      proxy: false,
      signal: AbortSignal.timeout(3000),
      ...options,
    });
  async function pair() {
    const code = app.issue();
    const response = await call("/v1/pair", {
      method: "POST",
      body: JSON.stringify({ code }),
      headers: { origin, "content-type": "application/json" },
    });
    expect(response.status).toBe(200);
    const cookie = response.headers.get("set-cookie")!.split(";")[0];
    const { csrf } = (await response.json()) as { csrf: string };
    return { origin, cookie, "x-nibbles-csrf": csrf };
  }
  return { ...app, origin, call, pair, [Symbol.asyncDispose]: app.close };
}

function expectPrivate(headers: Headers) {
  expect(headers.get("access-control-allow-origin")).toBeNull();
  expect(headers.get("cache-control")).toContain("no-store");
  expect(headers.get("x-content-type-options")).toBe("nosniff");
  expect(headers.get("referrer-policy")).toBe("no-referrer");
  expect(headers.get("cross-origin-resource-policy")).toBe("same-origin");
  const csp = headers.get("content-security-policy")?.split("; ");
  for (const directive of [
    "default-src 'none'",
    "frame-ancestors 'none'",
    "connect-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "style-src-attr 'unsafe-inline'",
    "img-src 'self' data:",
  ])
    expect(csp).toContain(directive);
}

test("serve the SPA and its assets on a private port with consistent headers", async () => {
  using web = site();
  await using server = host(web.root);
  expect(server.port).toBeGreaterThan(0);
  const html = await server.call("/shifts/" + shiftId + "/report");
  expect(html.status).toBe(200);
  expectPrivate(html.headers);
  expect(await html.text()).toContain(web.entry.file);
  const js = await server.call("/" + web.lazy.file);
  expectPrivate(js.headers);
  expect(js.headers.get("content-type")).toContain("text/javascript");
  expect(await js.text()).toBe("asset " + web.lazy.file);

  for (const path of [
    "/.vite/manifest.json",
    "/index.html",
    "/assets/missing.js",
    "/v1/missing",
    "/missing",
  ]) {
    const response = await server.call(path);
    expect(response.status).toBe(404);
    expectPrivate(response.headers);
    expect(await response.json()).toEqual({ error: "not_found" });
  }
});

test("reject rebinding, foreign origins, preflights and unexpected requests", async () => {
  using web = site();
  await using server = host(web.root);
  const rejected: Record<string, string>[] = [
    { host: "unexpected.invalid" },
    { origin: "http://127.0.0.1:1" },
    { "x-forwarded-host": "unexpected.invalid" },
    { "sec-fetch-site": "cross-site" },
  ];
  for (const headers of rejected) {
    const response = await server.call("/", { headers });
    expect(response.status).toBe(403);
    expectPrivate(response.headers);
  }
  const encoded = await server.call("/", {
    headers: { "content-encoding": "gzip" },
  });
  expect(encoded.status).toBe(400);
  expectPrivate(encoded.headers);
  const preflight = await server.call("/v1/pair", {
    method: "OPTIONS",
    headers: { origin: "https://unexpected.invalid" },
  });
  expect(preflight.status).toBe(403);
  expectPrivate(preflight.headers);
  expect(
    (await server.call("/", { method: "POST", body: "hello" })).status,
  ).toBe(405);
  expect((await server.call("/v1/status?" + "x".repeat(4096))).status).toBe(
    400,
  );
});

test("Eden client and fetched event replay require both session credentials", async () => {
  using web = site();
  await using server = host(web.root);
  const headers = await server.pair();
  const options = {
    redirect: "error" as const,
    proxy: false,
    signal: AbortSignal.timeout(3000),
  };
  const client = treaty<DashboardApi>(server.origin, {
    headers,
    parseDate: false,
    fetch: options,
  }).v1;
  expect((await client.session.get()).status).toBe(204);
  const shift = client.shifts({ id: shiftId });
  const body = { op: "pause", key: "ui-command", revision: 3 };
  expect((await shift.commands.post(body)).data).toEqual({ ...body, shiftId });
  expect((await shift.report.get()).data).toEqual({ op: "report", shiftId });
  expect(
    (await shift.findings.get({ query: { offset: 1, limit: 5 } })).data,
  ).toEqual({
    op: "findings",
    shiftId,
    query: { offset: 1, limit: 5 },
  });
  const path = "/v1/shifts/" + shiftId + "/events";
  expect(
    (await server.call(path, { headers: { cookie: headers.cookie } })).status,
  ).toBe(403);
  const stream = await server.call(path, {
    headers: { ...headers, "last-event-id": "62" },
  });
  expectPrivate(stream.headers);
  expect(stream.headers.get("content-type")).toContain("text/event-stream");
  const text = await stream.text();
  expect(text).toContain("id: 63\n");
  expect(text).toEndWith('event: done\ndata: {"cursor":63}\n\n');
  expect((await client.logout.post({})).status).toBe(204);
  expect((await client.session.get()).status).toBe(401);
});

test("oversize bodies never reach dispatch", async () => {
  using web = site();
  let count = 0;
  await using server = host(web.root, { dispatch: async () => ++count });
  const auth = await server.pair();
  const response = await server.call("/v1/setup", {
    headers: { ...auth, "content-type": "application/json" },
    method: "POST",
    body: JSON.stringify({ data: "a".repeat(maxBodyBytes) }),
  });
  expect(response.status).toBe(413);
  expect(count).toBe(0);
});

test("reject invalid ports and stop the listener once", async () => {
  using web = site();
  for (const port of [-1, 1.2, 65536, NaN]) {
    expect(() => startDashboard({ ...defaults, root: web.root, port })).toThrow(
      "Invalid dashboard port",
    );
  }
  await using server = host(web.root);
  expect(() =>
    startDashboard({ ...defaults, root: web.root, port: server.port }),
  ).toThrow();
  const closing = server.close();
  expect(server.close()).toBe(closing);
  await closing;
  expect(() => server.issue()).toThrow("Dashboard closed");
});

for (const action of ["client disconnect", "dashboard shutdown"] as const) {
  test(
    action + " cancels in-flight SSE reads",
    async () => {
      using web = site();
      const started = Promise.withResolvers<AbortSignal>();
      const stopped = Promise.withResolvers<void>();
      await using server = host(web.root, {
        reader: () => ({
          async status(signal) {
            started.resolve(signal);
            signal.addEventListener("abort", () => stopped.resolve(), {
              once: true,
            });
            await stopped.promise;
            return null;
          },
          async events() {
            throw new Error("unexpected read");
          },
        }),
      });
      const headers = await server.pair();
      const controller = new AbortController();
      const response = await server.call("/v1/shifts/" + shiftId + "/events", {
        headers,
        signal: controller.signal,
      });
      const reader = response.body!.getReader();
      const ready = await reader.read();
      expect(new TextDecoder().decode(ready.value)).toContain(": connected");
      const signal = await started.promise;
      expect(signal.aborted).toBeFalse();
      if (action === "client disconnect") controller.abort();
      else await server.close();
      await stopped.promise;
      expect(signal.aborted).toBeTrue();
      await reader.cancel().catch(() => {});
    },
    2000,
  );
}

test("localhost navigations share the numeric origin without opening an API alias", async () => {
  using web = site();
  await using server = host(web.root);
  const hostName = "localhost:" + server.port;
  const path = "/shifts/" + shiftId + "/findings?slot=1";
  const response = await server.call(path, {
    headers: { host: hostName },
    redirect: "manual",
  });
  expect(response.status).toBe(302);
  expect(response.headers.get("location")).toBe(server.origin + path);
  expectPrivate(response.headers);
  for (const host of [
    hostName + ".evil",
    "localhost:1",
    "example.com:" + server.port,
  ]) {
    expect((await server.call("/", { headers: { host } })).status).toBe(403);
  }
  for (const route of ["/v1/status", "/launch"]) {
    expect(
      (await server.call(route, { headers: { host: hostName } })).status,
    ).toBe(403);
  }
  expect(
    (
      await server.call("/", {
        headers: { host: hostName, origin: "https://evil.example" },
      })
    ).status,
  ).toBe(403);
});
