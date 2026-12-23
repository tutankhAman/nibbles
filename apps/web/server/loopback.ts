import { trustedSeconds } from "../session-policy";

const tokenPattern = /^[0-9a-f]{64}$/;
const jsonType = /^application\/json(?:[ \t]*;[ \t]*charset=utf-8)?$/i;
export const sessionSeconds = 12 * 60 * 60;

function forbiddenHeaders(headers: Headers): boolean {
  for (const name of headers.keys()) {
    if (
      name === "forwarded" ||
      name.startsWith("x-forwarded-") ||
      name === "x-real-ip" ||
      name === "authorization" ||
      name === "proxy-authorization"
    )
      return true;
  }
  return false;
}

function validLength(value: string | null): boolean {
  return (
    value === null ||
    (/^(?:0|[1-9][0-9]{0,15})$/.test(value) &&
      Number.isSafeInteger(Number(value)))
  );
}

export class Loopback {
  private readonly host: string;
  private readonly origin: string;
  private readonly name: string;

  constructor(
    port: number,
    private readonly trusted = false,
  ) {
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new RangeError("Invalid loopback port");
    }
    this.host = `127.0.0.1:${port}`;
    this.origin = new URL(`http://${this.host}`).origin;
    this.name = `nibbles_${port}`;
  }

  local(request: Request): boolean {
    return this.#check(request, false);
  }

  // Keep a single origin for cookies, browser state and API calls.
  redirectLocalhost(request: Request) {
    if (
      request.method !== "GET" ||
      request.body ||
      !this.#check(request, false, true)
    )
      return;
    const url = new URL(request.url);
    if (url.pathname.startsWith("/v1/") || url.pathname === "/launch") return;
    url.hostname = "127.0.0.1";
    return url.href;
  }

  // Only the file opener may POST a form. An opaque origin is not proof
  // of identity. The single-use ticket is still required.
  launch(request: Request): boolean {
    const h = request.headers;
    return (
      request.method === "POST" &&
      request.url === this.origin + "/launch" &&
      h.get("content-type") === "application/x-www-form-urlencoded" &&
      !h.has("content-encoding") &&
      (!h.has("sec-fetch-mode") || h.get("sec-fetch-mode") === "navigate") &&
      (!h.has("sec-fetch-dest") || h.get("sec-fetch-dest") === "document") &&
      this.#check(request, true)
    );
  }

  #check(request: Request, launch: boolean, alias = false): boolean {
    if (request.signal.aborted || request.url.includes("#")) return false;
    const url = URL.parse(request.url);
    const expected = alias
      ? this.origin.replace("127.0.0.1", "localhost")
      : this.origin;
    if (
      !url ||
      url.protocol !== "http:" ||
      url.origin !== expected ||
      url.username ||
      url.password
    )
      return false;

    const headers = request.headers;
    const host = headers.get("host");
    if (host !== url.host && (alias || host !== this.host)) return false;
    const origin = headers.get("origin");
    if (launch ? origin !== "null" : origin !== null && origin !== expected)
      return false;
    const site = headers.get("sec-fetch-site");
    if (!launch && site !== null && site !== "same-origin" && site !== "none")
      return false;
    return (
      !forbiddenHeaders(headers) &&
      !headers.has("transfer-encoding") &&
      validLength(headers.get("content-length"))
    );
  }

  api(request: Request): boolean {
    if (!this.local(request)) return false;
    const headers = request.headers;
    if (
      headers.get("sec-fetch-site") === "none" ||
      headers.has("content-encoding")
    ) {
      return false;
    }
    const path = new URL(request.url).pathname;
    if (!path.startsWith("/v1/") || path.includes("%") || path.includes("//"))
      return false;

    if (request.method === "GET") {
      return (
        request.body === null && (headers.get("content-length") ?? "0") === "0"
      );
    }
    if (request.method !== "POST" && request.method !== "PUT") return false;
    return (
      headers.get("origin") === this.origin &&
      jsonType.test(headers.get("content-type") ?? "")
    );
  }

  cookie(value: string | null, seconds: number): string {
    if (value !== null && !tokenPattern.test(value)) {
      throw new TypeError("Invalid loopback token");
    }
    if (
      !Number.isSafeInteger(seconds) ||
      seconds < (value === null ? 0 : 1) ||
      seconds > (this.trusted ? trustedSeconds : sessionSeconds)
    ) {
      throw new RangeError("Invalid cookie lifetime");
    }
    const age = value === null ? 0 : seconds;
    return `${this.name}=${value ?? ""}; Path=/v1; HttpOnly; SameSite=Strict; Max-Age=${age}`;
  }

  token(request: Request): string | undefined {
    const header = request.headers.get("cookie");
    if (!header || header.length > 8192 || /[,\r\n]/.test(header))
      return undefined;

    let result: string | undefined;
    for (const part of header.split(";")) {
      const pair = part.trimStart();
      const equals = pair.indexOf("=");
      const name = equals < 0 ? pair : pair.slice(0, equals);
      if (name.trimEnd() !== this.name) continue;
      if (name !== this.name || equals < 0 || result !== undefined)
        return undefined;
      const value = pair.slice(equals + 1);
      if (!tokenPattern.test(value)) return undefined;
      result = value;
    }
    return result;
  }
}
