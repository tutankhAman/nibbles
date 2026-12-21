import { digest } from "../../../packages/contracts/src/identity";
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

export function wireEvent(
  shiftId: string,
  row: TimelineEvent,
): { seq: number; json: string } | undefined {
  const parsed = timeline.safeParse(row);
  if (!parsed.success || parsed.data.shiftId !== shiftId) return undefined;

  const json = JSON.stringify(parsed.data);
  if (Buffer.byteLength(json) > maxBytes) return undefined;
  return { seq: parsed.data.seq, json };
}

function consistent(
  event: { seq: number; json: string },
  seen: Map<number, string>,
  expectedDigests?: ReadonlyMap<number, string>,
) {
  const { seq, json } = event;
  const previous = seen.get(seq);
  if (previous !== undefined) return previous === json;
  const known = expectedDigests?.get(seq);
  if (known !== undefined && digest(json) !== known) return false;
  seen.set(seq, json);
  return true;
}

export function encodePage(
  shiftId: string,
  after: number,
  limit: number,
  rows: readonly TimelineEvent[],
  expectedDigests?: ReadonlyMap<number, string>,
): { cursor: number; chunk: Uint8Array; lastDigest: string } | undefined {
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

  const seen = new Map<number, string>();
  let cursor = after;
  let text = "";
  let bytes = 0;
  for (const row of rows) {
    const event = wireEvent(shiftId, row);
    if (!event || !consistent(event, seen, expectedDigests)) return undefined;
    const { seq, json } = event;
    if (seq <= cursor) continue;
    if (seq !== cursor + 1) return undefined;

    const frame = `id: ${seq}\ndata: ${json}\n\n`;
    bytes += Buffer.byteLength(frame);
    if (bytes > maxBytes) return undefined;
    text += frame;
    cursor = seq;
  }

  const last = cursor > after && seen.get(cursor);
  if (!last) return undefined;
  return {
    cursor,
    chunk: encoder.encode(text),
    lastDigest: expectedDigests?.get(cursor) ?? digest(last),
  };
}

export function notice(
  kind: "resync" | "done" | "expired",
  cursor: number,
): Uint8Array {
  return encoder.encode(
    `event: ${kind}\ndata: ${JSON.stringify({ cursor })}\n\n`,
  );
}
