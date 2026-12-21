import { RunnerError } from "../../runner/src/rpc/protocol";
export const maxBodyBytes = 64 * 1024;
const bodyTimeout = 3_000;

async function readBytes(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  expected: number | undefined,
  stopped: Promise<undefined>,
  bodyLimit: number,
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

export async function readBody(request: Request, bodyLimit: number) {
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
    return await readBytes(reader, expected, stopped.promise, bodyLimit);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

// JSON.parse overwrites repeated keys. Count members before decoding to detect them.
function memberCount(input: string) {
  let members = 0;
  let quoted = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quoted && ch === "\\") i++;
    else if (ch === '"') quoted = !quoted;
    else if (!quoted && ch === ":") members++;
  }

  return members;
}

export async function inputBody(request: Request) {
  const input = await readBody(request, maxBodyBytes);
  if (!input) throw new RunnerError("invalid");
  let members = memberCount(input);
  try {
    const result: unknown = JSON.parse(input, (key: string, value: unknown) => {
      if (key === "__proto__" || key === "constructor" || key === "prototype") {
        throw new TypeError("Forbidden object key");
      }
      if (typeof value === "number" && !Number.isFinite(value)) {
        throw new TypeError("Nonfinite number");
      }
      if (
        value !== null &&
        typeof value === "object" &&
        !Array.isArray(value)
      ) {
        members -= Object.keys(value).length;
      }
      return value;
    });

    if (
      members === 0 &&
      result !== null &&
      typeof result === "object" &&
      !Array.isArray(result)
    ) {
      return result as Record<string, unknown>;
    }
  } catch {
    throw new RunnerError("invalid");
  }
  throw new RunnerError("invalid");
}
