import { trustedSeconds } from "../session-policy";
import type { browserTrust, TrustedBrowser } from "./trust";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readBody } from "./body";
import { Loopback, sessionSeconds } from "./loopback";

const pairLifetime = 120_000;
const bodyLimit = 256;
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

function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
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

export class Sessions {
  readonly #loopback: Loopback;
  readonly #now: () => number;
  #last: number | undefined;
  #pending: Pairing | undefined;
  #launch:
    { stage: "ticket" | "pair"; code: string; expires: number } | undefined;
  #sessions = new Map<string, TrustedBrowser>();

  constructor(
    port: number,
    now: () => number = Date.now,
    private readonly trust?: ReturnType<typeof browserTrust>,
  ) {
    this.#loopback = new Loopback(port, !!trust);
    this.#now = now;
    for (const session of trust?.load() ?? [])
      this.#sessions.set(session.token, session);
    this.#tick();
  }

  #save(next: Map<string, TrustedBrowser>) {
    this.trust?.save([...next.values()]);
    this.#sessions = next;
  }

  #tick(): number {
    const now = this.#now();
    if (
      !Number.isFinite(now) ||
      (this.#last !== undefined && now < this.#last)
    ) {
      this.revoke();
      this.trust?.save([]);
    }
    this.#last = now;
    if (this.#pending && now >= this.#pending.expires)
      this.#pending = undefined;
    if (this.#launch && now >= this.#launch.expires) this.#launch = undefined;
    for (const [id, session] of this.#sessions)
      if (now >= session.expires) this.#sessions.delete(id);
    return now;
  }

  issue(): string {
    const now = this.#tick();
    if (!Number.isFinite(now)) throw new RangeError("Invalid clock");
    const code = randomBytes(16).toString("hex");
    this.#launch = undefined;
    this.#pending = { code, expires: now + pairLifetime, failures: 0 };
    return code;
  }

  issueLaunch(): string {
    const now = this.#tick();
    if (!Number.isFinite(now)) throw new RangeError("Invalid clock");
    const code = randomBytes(16).toString("hex");
    this.#launch = { stage: "ticket", code, expires: now + pairLifetime };
    return code;
  }

  async exchange(request: Request) {
    if (!this.#loopback.launch(request)) return forbidden();
    const body = await readBody(request, "ticket=".length + 32);
    this.#tick();
    const grant = this.#launch;
    if (
      request.signal.aborted ||
      grant?.stage !== "ticket" ||
      !body?.startsWith("ticket=") ||
      !matches(body.slice(7), grant.code, codePattern)
    )
      return;
    const code = randomBytes(16).toString("hex");
    this.#launch = { stage: "pair", code, expires: grant.expires };
    return code;
  }

  revoke(): void {
    this.#launch = undefined;
    this.#pending = undefined;
    this.#sessions.clear();
  }

  redirectLocalhost(request: Request) {
    return this.#loopback.redirectLocalhost(request);
  }

  local(request: Request): boolean {
    return this.#loopback.local(request);
  }

  authorize(request: Request): Response | Lease {
    if (!this.#loopback.api(request)) return forbidden();
    this.#tick();
    const token = this.#loopback.token(request);
    const session = token && this.#sessions.get(digest(token));
    if (!session) return unauthorized();
    const csrf = request.headers.get("x-nibbles-csrf");
    if (
      !csrf ||
      !tokenPattern.test(csrf) ||
      !matches(digest(csrf), session.csrf, tokenPattern)
    )
      return forbidden();

    return {
      active: () => {
        this.#tick();
        return (
          !request.signal.aborted &&
          this.#sessions.get(session.token) === session
        );
      },
    };
  }

  async #pair(request: Request): Promise<Response> {
    this.#tick();
    const pending = this.#pending;
    const launch = this.#launch;
    if (!pending && launch?.stage !== "pair") return forbidden();
    const body = await readBody(request, bodyLimit);
    const code = body === undefined ? undefined : pairBody.exec(body)?.[1];
    const now = this.#tick();
    if (!code || request.signal.aborted) return forbidden();

    const automatic =
      launch?.stage === "pair" &&
      this.#launch === launch &&
      matches(code, launch.code, codePattern);
    if (!automatic) {
      if (!pending || this.#pending !== pending) return forbidden();
      if (!matches(code, pending.code, codePattern)) {
        pending.failures++;
        if (pending.failures >= 5) this.#pending = undefined;
        return forbidden();
      }
    }

    this.#pending = undefined;
    this.#launch = undefined;
    const token = randomBytes(32).toString("hex");
    const csrf = randomBytes(32).toString("hex");
    const lifetime = this.trust ? trustedSeconds : sessionSeconds;
    const session = {
      token: digest(token),
      csrf: digest(csrf),
      expires: now + lifetime * 1000,
    };
    const next = this.trust
      ? new Map(this.#sessions)
      : new Map<string, TrustedBrowser>();
    const previous = this.#loopback.token(request);
    if (previous) next.delete(digest(previous));
    if (next.size >= 32) {
      const oldest = [...next.values()].sort(
        (a, b) => a.expires - b.expires,
      )[0];
      next.delete(oldest.token);
    }
    next.set(session.token, session);
    this.#save(next);
    return reply(200, { csrf }, this.#loopback.cookie(token, lifetime));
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
      if (!lease.active()) return unauthorized();
      if (!this.trust) return reply(204);
      const token = this.#loopback.token(request)!;
      const session = this.#sessions.get(digest(token))!;
      const expires = this.#now() + trustedSeconds * 1000;
      if (expires - session.expires >= 86400000) {
        const previous = session.expires;
        session.expires = expires;
        try {
          this.#save(this.#sessions);
        } catch (error) {
          session.expires = previous;
          throw error;
        }
      }
      return reply(
        204,
        undefined,
        this.#loopback.cookie(token, trustedSeconds),
      );
    }

    const body = await readBody(request, bodyLimit);
    if (body === undefined || !logoutBody.test(body) || request.signal.aborted)
      return forbidden();
    if (!lease.active()) return unauthorized();
    const next = new Map(this.#sessions);
    next.delete(digest(this.#loopback.token(request)!));
    this.#save(next);
    return reply(204, undefined, this.#loopback.cookie(null, 0));
  }
}
