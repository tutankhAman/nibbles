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

  constructor(port: number) {
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new RangeError("Invalid loopback port");
    }
    this.host = `127.0.0.1:${port}`;
    this.origin = new URL(`http://${this.host}`).origin;
    this.name = `nibbles_${port}`;
  }

  local(request: Request): boolean {
    if (request.signal.aborted || request.url.includes("#")) return false;
    const url = URL.parse(request.url);
    if (
      !url ||
      url.protocol !== "http:" ||
      url.origin !== this.origin ||
      url.username ||
      url.password
    )
      return false;

    const headers = request.headers;
    const host = headers.get("host");
    if (host !== url.host && host !== this.host) return false;
    const origin = headers.get("origin");
    if (origin !== null && origin !== this.origin) return false;
    const site = headers.get("sec-fetch-site");
    if (site !== null && site !== "same-origin" && site !== "none")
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
      seconds > sessionSeconds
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
