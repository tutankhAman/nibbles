import { randomBytes, timingSafeEqual } from "node:crypto";
import { Loopback, sessionSeconds } from "./loopback";

const pairLifetime = 120_000;
const bodyLimit = 256;
const bodyTimeout = 3_000;
const codePattern = /^[0-9a-f]{32}$/;
const tokenPattern = /^[0-9a-f]{64}$/;
// The narrow wire format rejects duplicate JSON keys before they can be overwritten.
const pairBody =
  /^[ \t\r\n]*\{[ \t\r\n]*"code"[ \t\r\n]*:[ \t\r\n]*"([0-9a-f]{32})"[ \t\r\n]*\}[ \t\r\n]*$/;
const logoutBody = /^[ \t\r\n]*\{[ \t\r\n]*\}[ \t\r\n]*$/;

interface Pairing {
  code: string;
  expires: number;
  failures: number;
}

interface Session {
  token: string;
  csrf: string;
  expires: number;
}

type Lease = { active: () => boolean };

function matches(
  value: string | null | undefined,
  secret: string,
  pattern: RegExp,
): boolean {
  return (
    typeof value === "string" &&
    value.length === secret.length &&
    pattern.test(value) &&
    timingSafeEqual(Buffer.from(value, "ascii"), Buffer.from(secret, "ascii"))
  );
}

function reply(
  status: number,
  body?: { csrf: string } | { error: string },
  cookie?: string,
): Response {
  const headers = new Headers({
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  if (cookie !== undefined) headers.set("Set-Cookie", cookie);
  return body === undefined
    ? new Response(null, { status, headers })
    : Response.json(body, { status, headers });
}

function forbidden(): Response {
  return reply(403, { error: "forbidden" });
}

function unauthorized(): Response {
  return reply(401, { error: "unauthorized" });
}

async function readBytes(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  expected: number | undefined,
  stopped: Promise<undefined>,
) {
  const bytes = new Uint8Array(bodyLimit);
  let size = 0;
  for (;;) {
    const chunk = await Promise.race([reader.read(), stopped]);
    if (!chunk) return;
    if (chunk.done) break;
    const length = chunk.value.byteLength;
    if (!length || length > (expected ?? bodyLimit) - size) return;
    bytes.set(chunk.value, size);
    size += length;
  }
  if (expected !== undefined && size !== expected) return;
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
    bytes.subarray(0, size),
  );
}

async function readBody(request: Request) {
  const length = request.headers.get("content-length");
  const expected = length === null ? undefined : Number(length);
  if (expected !== undefined && (expected < 1 || expected > bodyLimit)) return;
  const { body, signal } = request;
  if (!body || body.locked || request.bodyUsed || signal.aborted) return;
  const reader = body.getReader();
  const stopped = Promise.withResolvers<undefined>();
  const stop = () => stopped.resolve(undefined);
  const timer = setTimeout(stop, bodyTimeout);
  signal.addEventListener("abort", stop, { once: true });
  try {
    return await readBytes(reader, expected, stopped.promise);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export class Sessions {
  readonly #loopback: Loopback;
  readonly #now: () => number;
  #last: number | undefined;
  #pending: Pairing | undefined;
  #session: Session | undefined;

  constructor(port: number, now: () => number = Date.now) {
    this.#loopback = new Loopback(port);
    this.#now = now;
  }

  #tick(): number {
    const now = this.#now();
    if (
      !Number.isFinite(now) ||
      (this.#last !== undefined && now < this.#last)
    ) {
      this.revoke();
    }
    this.#last = now;
    if (this.#pending && now >= this.#pending.expires)
      this.#pending = undefined;
    if (this.#session && now >= this.#session.expires)
      this.#session = undefined;
    return now;
  }

  issue(): string {
    const now = this.#tick();
    if (!Number.isFinite(now)) throw new RangeError("Invalid clock");
    const code = randomBytes(16).toString("hex");
    this.#pending = { code, expires: now + pairLifetime, failures: 0 };
    return code;
  }

  revoke(): void {
    this.#pending = undefined;
    this.#session = undefined;
  }

  local(request: Request): boolean {
    return this.#loopback.local(request);
  }

  authorize(request: Request): Response | Lease {
    if (!this.#loopback.api(request)) return forbidden();
    this.#tick();
    const session = this.#session;
    if (
      !session ||
      !matches(this.#loopback.token(request), session.token, tokenPattern)
    ) {
      return unauthorized();
    }
    if (
      request.method !== "GET" &&
      !matches(
        request.headers.get("x-nibbles-csrf"),
        session.csrf,
        tokenPattern,
      )
    )
      return forbidden();

    return {
      active: () => {
        this.#tick();
        return !request.signal.aborted && this.#session === session;
      },
    };
  }

  async #pair(request: Request): Promise<Response> {
    this.#tick();
    const pending = this.#pending;
    if (!pending) return forbidden();
    const body = await readBody(request);
    const code = body === undefined ? undefined : pairBody.exec(body)?.[1];
    const now = this.#tick();
    if (!code || request.signal.aborted || this.#pending !== pending)
      return forbidden();

    if (!matches(code, pending.code, codePattern)) {
      pending.failures++;
      if (pending.failures >= 5) this.#pending = undefined;
      return forbidden();
    }

    this.#pending = undefined;
    const session: Session = {
      token: randomBytes(32).toString("hex"),
      csrf: randomBytes(32).toString("hex"),
      expires: now + sessionSeconds * 1000,
    };
    this.#session = session;
    return reply(
      200,
      { csrf: session.csrf },
      this.#loopback.cookie(session.token, sessionSeconds),
    );
  }

  async route(request: Request): Promise<Response | undefined> {
    const path = new URL(request.url).pathname;
    if (
      path !== "/v1/pair" &&
      path !== "/v1/session" &&
      path !== "/v1/logout"
    ) {
      return undefined;
    }
    if (
      request.url.includes("?") ||
      request.method !== (path === "/v1/session" ? "GET" : "POST") ||
      !this.#loopback.api(request)
    )
      return forbidden();

    if (path === "/v1/pair") return this.#pair(request);

    const lease = this.authorize(request);
    if (lease instanceof Response) return lease;
    if (path === "/v1/session") {
      const session = this.#session;
      if (!session || !lease.active()) return unauthorized();
      return reply(200, { csrf: session.csrf });
    }

    const body = await readBody(request);
    if (body === undefined || !logoutBody.test(body) || request.signal.aborted)
      return forbidden();
    if (!lease.active()) return unauthorized();
    this.revoke();
    return reply(204, undefined, this.#loopback.cookie(null, 0));
  }
}
