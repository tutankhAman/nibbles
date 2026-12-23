import { expect, test } from "bun:test";
import { createSession } from "./session";

const code = "b".repeat(32),
  csrf = "a".repeat(64);
const signal = () => new AbortController().signal;
const ok = () => Response.json({ csrf });
const rejected = (run: () => unknown) =>
  expect(Promise.resolve().then(run)).rejects.toThrow();

function setup(
  reply: (path: string, init: RequestInit) => Promise<Response> = async () =>
    ok(),
) {
  const calls: { path: string; init: RequestInit }[] = [];
  const session = createSession(async (path: string, init: RequestInit) => {
    calls.push({ path, init });
    return reply(path, init);
  });
  return { session, calls };
}

function secure(init: RequestInit, paired = true) {
  expect(init).toMatchObject({
    credentials: "same-origin",
    mode: "same-origin",
    redirect: "error",
    cache: "no-store",
  });
  expect(new Headers(init.headers).get("x-nibbles-csrf")).toBe(
    paired ? csrf : null,
  );
}

test("rejects malformed codes and unpaired access without requesting", async () => {
  const { session, calls } = setup();
  expect(session.paired()).toBe(false);
  for (const bad of [
    "",
    code.slice(1),
    code + "a",
    code.toUpperCase(),
    "g" + code.slice(1),
    code + "\n",
  ])
    await rejected(() => session.pair(bad, signal()));
  await rejected(() => session.fetch("/v1/items", {}));
  expect(calls).toHaveLength(0);
});

test("pairs with JSON and protects every request while preserving caller options", async () => {
  const { session, calls } = setup();
  const s = signal();
  await session.pair(code, s);
  expect(session.paired()).toBe(true);
  const { path, init } = calls[0]!;
  expect(path).toBe("/v1/pair");
  expect(init.method).toBe("POST");
  expect(init.signal).toBe(s);
  expect(new Headers(init.headers).get("content-type")).toContain(
    "application/json",
  );
  expect(JSON.parse(String(init.body))).toEqual({ code });
  secure(init, false);
  for (const method of ["GET", "POST"]) {
    await session.fetch("/v1/items?q=1", {
      method,
      signal: s,
      headers: { accept: "application/json" },
    });
    const call = calls.at(-1)!;
    expect(call.path).toBe("/v1/items?q=1");
    expect(call.init.method).toBe(method);
    expect(call.init.signal).toBe(s);
    expect(new Headers(call.init.headers).get("accept")).toBe(
      "application/json",
    );
    secure(call.init);
  }
});

test("accepts only a successful exact lowercase csrf response", async () => {
  for (const body of [
    null,
    [],
    {},
    { csrf, extra: true },
    { csrf: 1 },
    { csrf: csrf.slice(1) },
    { csrf: csrf + "a" },
    { csrf: csrf.toUpperCase() },
    { csrf: "g" + csrf.slice(1) },
    { csrf: csrf + "\n" },
  ]) {
    const { session } = setup(async () => Response.json(body));
    await rejected(() => session.pair(code, signal()));
    expect(session.paired()).toBe(false);
  }
  for (const response of [
    new Response("invalid"),
    Response.json({ csrf }, { status: 403 }),
  ]) {
    const { session } = setup(async () => response);
    await rejected(() => session.pair(code, signal()));
    expect(session.paired()).toBe(false);
  }
});

test("blocks unsafe paths, pairing aliases and injected csrf headers before dispatch", async () => {
  const { session, calls } = setup();
  await session.pair(code, signal());
  for (const path of [
    "https://other.invalid/v1/x",
    "//other.invalid/v1/x",
    "/other",
    "/v1",
    "/v1/../x",
    "/v1/./x",
    "/v1/x/../y",
    "/v1/%2e%2e/x",
    "/v1/%2Fother",
    "/v1/\\other",
    "/v1/pair",
    "/v1/pair?q=1",
    "/v1/%70air",
    "/v1/x\n",
  ])
    await rejected(() => session.fetch(path, {}));
  for (const headers of [
    { "X-Nibbles-Csrf": "injected" },
    new Headers({ "x-nibbles-csrf": "injected" }),
  ])
    await rejected(() => session.fetch("/v1/items", { headers }));
  expect(calls).toHaveLength(1);
});

test("rejects concurrent pairing", async () => {
  const pending = Promise.withResolvers<Response>();
  const { session, calls } = setup(() => pending.promise);
  const first = session.pair(code, signal());
  await rejected(() => session.pair(code, signal()));
  expect(calls).toHaveLength(1);
  pending.resolve(ok());
  await first;
  expect(session.paired()).toBe(true);
});

for (const status of [401, 403])
  test(`discards credential on ${status}`, async () => {
    const { session } = setup(async (path) =>
      path === "/v1/pair" ? ok() : new Response(null, { status }),
    );
    await session.pair(code, signal());
    await session.fetch("/v1/items", {}).catch(() => {});
    expect(session.paired()).toBe(false);
    await rejected(() => session.fetch("/v1/items", {}));
  });

for (const offline of [false, true])
  test(`logout clears credential, offline=${offline}`, async () => {
    const { session, calls } = setup(async (path) => {
      if (offline && path === "/v1/logout") throw new Error("offline");
      return ok();
    });
    await session.pair(code, signal());
    const s = signal();
    await session.logout(s).catch((error) => {
      if (!offline) throw error;
    });
    expect(session.paired()).toBe(false);
    const { path, init } = calls[1]!;
    expect(path).toBe("/v1/logout");
    expect(init.method).toBe("POST");
    expect(init.signal).toBe(s);
    expect(JSON.parse(String(init.body))).toEqual({});
    expect(new Headers(init.headers).get("content-type")).toContain(
      "application/json",
    );
    secure(init);
  });

test("late 401 cannot invalidate a newer pairing even with identical csrf", async () => {
  const pending = Promise.withResolvers<Response>();
  const { session } = setup(async (path) =>
    path === "/v1/slow" ? pending.promise : ok(),
  );
  await session.pair(code, signal());
  const slow = session.fetch("/v1/slow", {}).catch(() => {});
  await session.logout(signal());
  await session.pair(code, signal());
  pending.resolve(new Response(null, { status: 401 }));
  await slow;
  expect(session.paired()).toBe(true);
});

for (const before of [true, false])
  test(`aborted pairing never installs csrf, preaborted=${before}`, async () => {
    const controller = new AbortController();
    const { session, calls } = setup(async () => {
      const response = ok();
      controller.abort();
      return response;
    });
    if (before) controller.abort();
    await rejected(() => session.pair(code, controller.signal));
    expect(calls).toHaveLength(before ? 0 : 1);
    expect(session.paired()).toBe(false);
  });

test("resume requires server confirmation and discards expired proofs", async () => {
  const removed: string[] = [];
  const storage = {
    remember: () => {},
    forget: (value: string) => removed.push(value),
  };
  for (const status of [401, 403, 500, 200, 204]) {
    const session = createSession(
      async (path, init) => {
        expect(path).toBe("/v1/session");
        secure(init);
        return new Response(null, { status });
      },
      undefined,
      storage,
    );
    expect(await session.resume(csrf, signal())).toBe(status === 204);
    expect(session.paired()).toBe(status === 204);
  }
  expect(removed).toEqual([csrf, csrf]);
});
