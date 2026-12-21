import { timingSafeEqual } from "node:crypto";
import { endpoint, listenAddress } from "./endpoint";
import { advertisement, discover } from "./descriptor";
import {
  decodeError,
  parseJson,
  parseRequest,
  publicError,
  reply,
  RunnerError,
  type RequestData,
  type Reply,
} from "./protocol";
export { RunnerError, type RequestData } from "./protocol";

const maxBody = 128 * 1024;
const maxReply = 2 * 1024 * 1024;
const deadline = 8000;
const headers = {
  "cache-control": "no-store",
  "content-type": "application/json",
  "x-content-type-options": "nosniff",
};
type Handle = (request: RequestData) => unknown | Promise<unknown>;

async function read(body: ReadableStream<Uint8Array> | null, maximum: number) {
  if (!body) throw new RunnerError("invalid");
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let text = "",
    size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return parseJson(text + decoder.decode());
      size += value.byteLength;
      if (size > maximum) throw new RunnerError("invalid");
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel();
  }
}

function authorize(request: Request, port: number, auth: Buffer) {
  const expected = endpoint(port);
  const h = request.headers;
  if (
    request.method !== "POST" ||
    request.url !== expected.href ||
    h.get("host") !== expected.host ||
    h.has("origin") ||
    h.get("content-type") !== "application/json" ||
    h.has("content-encoding")
  )
    return false;
  const supplied = Buffer.from(h.get("authorization") ?? "");
  return supplied.length === auth.length && timingSafeEqual(supplied, auth);
}

function reject(error: unknown) {
  const { code } = publicError(error);
  const status = code === "invalid" ? 400 : 500;
  return Response.json({ error: code }, { status, headers });
}

async function dispatch(request: Request, handle: Handle, signal: AbortSignal) {
  const data = parseRequest(await read(request.body, maxBody));
  signal.throwIfAborted();
  const output = reply(data, await handle(data));
  const bytes = JSON.stringify(output);
  if (Buffer.byteLength(bytes) > maxReply) throw new RunnerError("failed");
  return new Response(bytes, { headers });
}

async function timed(request: Request, handle: Handle) {
  const controller = new AbortController();
  const timeout = setTimeout(controller.abort.bind(controller), deadline);
  const signal = AbortSignal.any([controller.signal, request.signal]);
  try {
    const expired = new Promise<never>((_, reject) =>
      signal.addEventListener("abort", reject, { once: true }),
    );
    return await Promise.race([dispatch(request, handle, signal), expired]);
  } catch (error) {
    return reject(error);
  } finally {
    clearTimeout(timeout);
  }
}

export function serveRunner(home: string, handle: Handle) {
  try {
    const ad = advertisement(home);
    const auth = Buffer.from("Bearer " + ad.token);
    const server = Bun.serve({
      hostname: listenAddress,
      port: 0,
      development: false,
      reusePort: false,
      maxRequestBodySize: maxBody,
      idleTimeout: 10,
      fetch(request, server) {
        if (!server.port || !authorize(request, server.port, auth))
          return new Response(null, { status: 403, headers });
        return timed(request, handle);
      },
      error: reject,
    });
    try {
      if (!server.port) throw new RunnerError("unavailable");
      const remove = ad.publish(server.port);
      return {
        async close() {
          await server.stop(true);
          try {
            remove();
          } catch {
            throw new RunnerError("unavailable");
          }
        },
      };
    } catch {
      void server.stop(true);
      throw new RunnerError("unavailable");
    }
  } catch {
    throw new RunnerError("unavailable");
  }
}

export function sendRunner<T extends RequestData>(
  home: string,
  request: T,
  signal?: AbortSignal,
): Promise<Reply<T>>;
export async function sendRunner(
  home: string,
  request: RequestData,
  signal?: AbortSignal,
): Promise<unknown> {
  const data = parseRequest(request);
  const body = JSON.stringify(data);
  if (Buffer.byteLength(body) > maxBody) throw new RunnerError("invalid");
  try {
    const { token, port } = discover(home);
    const timeout = AbortSignal.timeout(deadline);
    const response = await fetch(endpoint(port), {
      method: "POST",
      redirect: "error",
      proxy: false,
      credentials: "omit",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer " + token,
      },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      body,
    });
    const raw = await read(response.body, maxReply);
    if (!response.ok) throw decodeError(raw);
    return reply(data, raw);
  } catch (error) {
    throw publicError(error, "unavailable");
  }
}
