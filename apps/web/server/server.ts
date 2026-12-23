import { loadAssets } from "./assets";
import { maxBodyBytes } from "./body";
import {
  createApi,
  failure,
  type DashboardApi,
  type DashboardBridge,
} from "./routes";
import { browserTrust } from "./trust";
import { Sessions } from "./session";

export type { DashboardApi } from "./routes";
export type DashboardOptions = DashboardBridge & {
  root: string;
  port: number;
  trustHome?: string;
};

const policy = [
  "default-src 'none'",
  "base-uri 'none'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "style-src-attr 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "connect-src 'self'",
].join("; ");

function secure(response: Response): Response {
  const headers = response.headers;
  headers.set("Content-Security-Policy", policy);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("Cross-Origin-Resource-Policy", "same-origin");
  headers.set("Cross-Origin-Opener-Policy", "same-origin");
  headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  headers.set("Cache-Control", "no-store");
  return response;
}

export function startDashboard(options: DashboardOptions) {
  const { port, root } = options;
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new RangeError("Invalid dashboard port");

  const assets = loadAssets(root);
  let sessions: Sessions;
  let api: DashboardApi;
  let closing: Promise<void> | undefined;

  async function launch(request: Request) {
    const code = await sessions.exchange(request);
    if (code instanceof Response) return code;
    const index = assets(new URL("/", request.url))!;
    const html = await index.text();
    return new Response(
      code
        ? html.replace(
            "<head>",
            `<head><meta name="nibbles-launch" content="${code}">`,
          )
        : html,
      {
        status: code ? 200 : 403,
        headers: index.headers,
      },
    );
  }

  function handle(request: Request) {
    if (request.url.length > 4096) return failure(400, "invalid");
    if (closing) return failure(403, "forbidden");
    const url = URL.parse(request.url);
    if (!url) return failure(403, "forbidden");
    if (url.pathname === "/launch" && request.method === "POST")
      return launch(request);
    if (!sessions.local(request)) {
      const location = sessions.redirectLocalhost(request);
      return location
        ? new Response(null, { status: 302, headers: { location } })
        : failure(403, "forbidden");
    }
    if (url.pathname.startsWith("/v1/")) return api.fetch(request);
    if (request.method !== "GET") return failure(405, "method_not_allowed");
    if (
      request.body !== null ||
      request.headers.has("content-encoding") ||
      (request.headers.get("content-length") ?? "0") !== "0"
    )
      return failure(400, "invalid");
    return assets(url) ?? failure(404, "not_found");
  }

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    development: false,
    reusePort: false,
    maxRequestBodySize: maxBodyBytes,
    idleTimeout: 30,
    async fetch(request) {
      return secure(await handle(request));
    },
    error() {
      return secure(failure(503, "unavailable"));
    },
  });

  // A zero port is resolved by the OS. Bind session checks to that exact origin.
  const bound = server.port;
  try {
    if (!bound) throw new Error("Missing port");
    sessions = new Sessions(
      bound,
      Date.now,
      options.trustHome && port
        ? browserTrust(options.trustHome, bound)
        : undefined,
    );
    // The baseline alone can take a minute. Each probe has its own deadline.
    api = createApi(sessions, options, (request) => server.timeout(request, 0));
  } catch {
    void server.stop(true);
    throw new Error("Dashboard unavailable");
  }

  return {
    port: bound,
    issueLaunch() {
      if (closing) throw new Error("Dashboard closed");
      return sessions.issueLaunch();
    },
    issue() {
      if (closing) throw new Error("Dashboard closed");
      return sessions.issue();
    },
    close() {
      sessions.revoke();
      return (closing ??= server.stop(true));
    },
  };
}
