type Options = {
  shiftId: string;
  after: number;
  csrf: string;
  signal: AbortSignal;
  request: (path: string, init: RequestInit) => Promise<Response>;
  onCommit: (cursor: number) => void;
};

type Reason = "done" | "expired" | "resync" | "disconnected" | "aborted";
type Result = { reason: Reason; cursor: number };

const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const token = /^[0-9a-f]{64}$/;

function validCursor(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function parseFrame(
  bytes: Uint8Array,
  decoder: TextDecoder,
  shiftId: string,
  cursor: number,
): number | Reason {
  try {
    const text = decoder.decode(bytes).replaceAll("\r\n", "\n").slice(0, -2);
    const lines = text.split("\n");
    if (text.includes("\r")) return "resync";
    if (lines.every((line) => line.startsWith(":"))) return cursor;

    const [header, data] = lines;
    if (lines.length !== 2 || !header || !data?.startsWith("data: {"))
      return "resync";
    const payload = data.slice(6);
    const value = JSON.parse(payload);
    // event-wire emits compact JSON. A round trip also rejects duplicate keys.
    if (JSON.stringify(value) !== payload) return "resync";

    if (header.startsWith("event: ")) {
      const kind = header.slice(7);
      if (kind !== "done" && kind !== "expired" && kind !== "resync")
        return "resync";
      return value.cursor === cursor && Object.keys(value).length === 1
        ? kind
        : "resync";
    }

    if (!/^id: [1-9][0-9]{0,15}$/.test(header)) return "resync";
    const id = Number(header.slice(4));
    if (
      !validCursor(id) ||
      value.version !== 1 ||
      value.shiftId !== shiftId ||
      value.seq !== id ||
      id > cursor + 1
    )
      return "resync";
    return Math.max(cursor, id);
  } catch {
    return "resync";
  }
}

function complete(frame: Uint8Array, size: number): boolean {
  return (
    frame[size - 1] === 10 &&
    (frame[size - 2] === 10 ||
      (frame[size - 2] === 13 &&
        frame[size - 3] === 10 &&
        frame[size - 4] === 13))
  );
}

type State = { cursor: number };

function classify(response: Response): Reason | undefined {
  if (response.status === 401 || response.status === 403) return "expired";
  if (response.status !== 200) return "disconnected";
  const type = response.headers.get("Content-Type")?.split(";", 1)[0];
  if (type?.trim().toLowerCase() !== "text/event-stream") return "resync";
  if (!response.body) return "disconnected";
}

// Only announce a committed cursor. The view obtains validated data from the snapshot.
function frames({ signal, shiftId, onCommit }: Options, state: State) {
  const frame = new Uint8Array(65_536);
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let size = 0;
  return (chunk: Uint8Array): Reason | undefined => {
    for (const byte of chunk) {
      if (size === frame.length) return "resync";
      frame[size++] = byte;
      if (byte !== 10 || !complete(frame, size)) continue;

      const next = parseFrame(
        frame.subarray(0, size),
        decoder,
        shiftId,
        state.cursor,
      );
      size = 0;
      if (typeof next !== "number") return next;
      if (next === state.cursor) continue;
      onCommit(next);
      state.cursor = next;
      if (signal.aborted) return "aborted";
    }
  };
}

async function consume(
  response: Response,
  options: Options,
  state: State,
): Promise<Reason> {
  const { signal } = options;
  const reader = response.body?.getReader();
  const cancel = () => {
    void reader?.cancel().catch(() => {});
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    if (signal.aborted) return "aborted";
    const problem = classify(response);
    if (problem || !reader) return problem ?? "disconnected";
    const accept = frames(options, state);
    for (;;) {
      const { done, value } = await reader.read();
      if (signal.aborted) return "aborted";
      if (done) return "disconnected";
      const end = accept(value);
      if (end) return end;
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
    reader?.releaseLock();
  }
}

export async function followEvents(options: Options): Promise<Result> {
  const { shiftId, after, csrf, signal, request, onCommit } = options;
  const state = { cursor: validCursor(after) ? after : 0 };
  const result = (reason: Reason): Result => ({ reason, cursor: state.cursor });
  if (
    !validCursor(after) ||
    typeof shiftId !== "string" ||
    !uuid.test(shiftId) ||
    typeof csrf !== "string" ||
    !token.test(csrf) ||
    !(signal instanceof AbortSignal) ||
    typeof request !== "function" ||
    typeof onCommit !== "function"
  )
    return result("resync");
  if (signal.aborted) return result("aborted");

  try {
    const response = await request(`/v1/shifts/${shiftId}/events`, {
      method: "GET",
      headers: {
        Accept: "text/event-stream",
        "Last-Event-ID": String(after),
        "X-Nibbles-CSRF": csrf,
      },
      credentials: "same-origin",
      mode: "same-origin",
      cache: "no-store",
      redirect: "error",
      signal,
    });
    return result(await consume(response, options, state));
  } catch {
    return result(signal.aborted ? "aborted" : "disconnected");
  }
}
