import {
  timeline,
  type TimelineEvent,
} from "../../../packages/contracts/src/timeline";

const encoder = new TextEncoder();
export const pageSize = 32;
const maxBytes = 65_536;

function decimal(value: string): number | undefined {
  if (!/^(?:0|[1-9][0-9]{0,15})$/.test(value)) return undefined;
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : undefined;
}

export function eventCursor(request: Request): number | undefined {
  if (request.method !== "GET") return undefined;

  const { search } = new URL(request.url);
  let after = 0;
  if (search !== "") {
    if (!search.startsWith("?after=")) return undefined;
    const value = decimal(search.slice(7));
    if (value === undefined) return undefined;
    after = value;
  }

  const last = request.headers.get("Last-Event-ID");
  return last === null ? after : decimal(last);
}

export function encodePage(
  shiftId: string,
  after: number,
  limit: number,
  rows: readonly TimelineEvent[],
): { cursor: number; chunk: Uint8Array } | undefined {
  if (
    !Number.isSafeInteger(after) ||
    after < 0 ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    !Array.isArray(rows) ||
    limit > pageSize ||
    rows.length > limit
  )
    return undefined;

  let cursor = after;
  let text = "";
  let bytes = 0;
  for (const row of rows) {
    const parsed = timeline.safeParse(row);
    if (!parsed.success || parsed.data.shiftId !== shiftId) return undefined;

    const event = parsed.data;
    if (event.seq <= cursor) continue;
    if (event.seq !== cursor + 1) return undefined;

    const frame = `id: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`;
    bytes += Buffer.byteLength(frame);
    if (bytes > maxBytes) return undefined;
    text += frame;
    cursor = event.seq;
  }

  if (cursor === after) return undefined;
  return { cursor, chunk: encoder.encode(text) };
}

export function notice(
  kind: "resync" | "done" | "expired",
  cursor: number,
): Uint8Array {
  return encoder.encode(
    `event: ${kind}\ndata: ${JSON.stringify({ cursor })}\n\n`,
  );
}
