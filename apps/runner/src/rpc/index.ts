import { challenges, channel, payloadLimit, ticket } from "./channel";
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
const maxProbe = 256;
const maxEnvelope =
  payloadLimit(maxBody) +
  JSON.stringify({ ticket: "0".repeat(64), payload: "" }).length;
const maxResponse = payloadLimit(maxReply) + 2; // JSON string quotes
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
      if (done) return text + decoder.decode();
      size += value.byteLength;
      if (size > maximum) throw new RunnerError("invalid");
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel();
  }
}

function allowed(request: Request, expected: URL) {
  const h = request.headers;
  return (
    request.method === "POST" &&
    request.url === expected.href &&
    h.get("host") === expected.host &&
    !h.has("origin") &&
    !h.has("authorization") &&
    h.get("content-type") === "application/json" &&
    !h.has("content-encoding")
  );
}

function reject() {
  return new Response(null, { status: 403, headers });
}

function receiver(token: string, handle: Handle) {
  const tickets = challenges(deadline);
  return async (request: Request, url: URL, signal: AbortSignal) => {
    const link = channel(token, url);
    const raw = await read(request.body, maxEnvelope);
    const { packet, body } = link.receive(parseJson(raw));
    signal.throwIfAborted();
    const respond = (text: string, status = 200) =>
      Response.json(link.respond(packet, status, text), { status, headers });
    if (!packet.ticket) {
      if (body || raw.length > maxProbe) return reject();
      return respond(tickets.issue());
    }
    if (!tickets.consume(packet.ticket) || Buffer.byteLength(body) > maxBody)
      return reject();
    try {
      const data = parseRequest(parseJson(body));
      const output = JSON.stringify(reply(data, await handle(data)));
      if (Buffer.byteLength(output) > maxReply) throw new RunnerError("failed");
      return respond(output);
    } catch (error) {
      const { code } = publicError(error);
      return respond(
        JSON.stringify({ error: code }),
        code === "invalid" ? 400 : 500,
      );
    }
  };
}

async function timed(
  request: Request,
  url: URL,
  dispatch: ReturnType<typeof receiver>,
) {
  const controller = new AbortController();
  const timeout = setTimeout(controller.abort.bind(controller), deadline);
  const signal = AbortSignal.any([controller.signal, request.signal]);
  try {
    const expired = new Promise<never>((_, reject) =>
      signal.addEventListener("abort", reject, { once: true }),
    );
    return await Promise.race([dispatch(request, url, signal), expired]);
  } catch {
    return reject();
  } finally {
    clearTimeout(timeout);
  }
}

export function serveRunner(home: string, handle: Handle) {
  try {
    const ad = advertisement(home);
    const dispatch = receiver(ad.token, handle);
    const server = Bun.serve({
      hostname: listenAddress,
      port: 0,
      development: false,
      reusePort: false,
      maxRequestBodySize: maxEnvelope,
      idleTimeout: 10,
      fetch(request, server) {
        if (!server.port) return reject();
        const url = endpoint(server.port);
        return allowed(request, url) ? timed(request, url, dispatch) : reject();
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

async function exchange(
  home: string,
  body: string,
  parent?: AbortSignal,
  authorized?: () => boolean,
) {
  const { token, port } = discover(home);
  const url = endpoint(port);
  const link = channel(token, url);
  const timeout = AbortSignal.timeout(deadline);
  const signal = parent ? AbortSignal.any([parent, timeout]) : timeout;
  async function post(packet: ReturnType<typeof link.request>, limit: number) {
    signal.throwIfAborted();
    const response = await fetch(url, {
      method: "POST",
      redirect: "error",
      proxy: false,
      credentials: "omit",
      signal,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(packet),
    });
    const raw = parseJson(await read(response.body, limit));
    return { ok: response.ok, text: link.verify(packet, response.status, raw) };
  }
  const probe = await post(link.request(), maxProbe);
  if (!probe.ok) throw new RunnerError("unavailable");
  const challenge = ticket.parse(probe.text);
  if (authorized && !authorized()) throw new RunnerError("unavailable");
  return post(link.request(body, challenge), maxResponse);
}

export function sendRunner<T extends RequestData>(
  home: string,
  request: T,
  signal?: AbortSignal,
  authorized?: () => boolean,
): Promise<Reply<T>>;
export async function sendRunner(
  home: string,
  request: RequestData,
  signal?: AbortSignal,
  authorized?: () => boolean,
): Promise<unknown> {
  const data = parseRequest(request);
  const body = JSON.stringify(data);
  if (Buffer.byteLength(body) > maxBody) throw new RunnerError("invalid");
  const response = await exchange(home, body, signal, authorized).catch(() => {
    throw new RunnerError("unavailable");
  });
  const raw = parseJson(response.text);
  if (!response.ok) throw decodeError(raw);
  return reply(data, raw);
}
