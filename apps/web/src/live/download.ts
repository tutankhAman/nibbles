import { readWindow, type Feed } from "./snapshot";

export async function logBlob(
  feed: Pick<Feed, "events">,
  id: string,
  upper: number,
  signal: AbortSignal,
): Promise<Blob> {
  signal.throwIfAborted();
  if (!Number.isSafeInteger(upper) || upper < 0) {
    throw new RangeError("Invalid upper bound");
  }

  const parts: Blob[] = [];
  for (let start = 1; start <= upper; start += 300) {
    signal.throwIfAborted();
    const through = Math.min(start + 299, upper);
    const events = await readWindow(
      feed,
      id,
      through,
      signal,
      through - start + 1,
    );
    signal.throwIfAborted();
    parts.push(new Blob(events.map((event) => JSON.stringify(event) + "\n")));
  }
  return new Blob(parts, { type: "application/x-ndjson" });
}

type Version = { shiftId: string; revision: number; cursor: number };

export function sameVersion(a: Version, b: Version): boolean {
  return (
    a.shiftId === b.shiftId &&
    a.revision === b.revision &&
    a.cursor === b.cursor
  );
}

export function patchBlob(proof: {
  finding: { proof: { verdict: string }; patch: { diff: string } } | null;
}): Blob {
  const { finding } = proof;
  if (finding?.proof.verdict !== "verified" || !finding.patch.diff) {
    throw new Error("A verified, nonempty patch is required");
  }
  return new Blob([finding.patch.diff], { type: "text/x-diff" });
}

export function download(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  try {
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
  } finally {
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}
