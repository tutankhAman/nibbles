import { expect, test } from "bun:test";
import { recording } from "../../../runner/src/report/recordings";
import { logBlob, patchBlob, sameVersion } from "./download";

const first = recording("recovery").events[0]!;
const id = first.shiftId;
const event = (seq: number) => ({ ...first, seq });
const events = (count: number) =>
  Array.from({ length: count }, (_, i) => event(i + 1));
const jsonl = (rows: ReturnType<typeof event>[]) =>
  rows.map((row) => JSON.stringify(row) + "\n").join("");

test("logBlob downloads 731 contiguous events in bounded pages pinned to upper", async () => {
  const rows = events(750);
  const { signal } = new AbortController();
  const calls: [number, number][] = [];
  const blob = await logBlob(
    {
      async events(shiftId, after, limit, suppliedSignal) {
        expect(shiftId).toBe(id);
        expect(suppliedSignal).toBe(signal);
        expect(limit).toBeGreaterThan(0);
        expect(limit).toBeLessThanOrEqual(300);
        expect(after + limit).toBeLessThanOrEqual(731);
        calls.push([after, limit]);
        return rows.slice(after, after + limit);
      },
    },
    id,
    731,
    signal,
  );
  expect(calls).toEqual([
    [0, 300],
    [300, 300],
    [600, 131],
  ]);
  expect(blob.type).toBe("application/x-ndjson");
  expect(await blob.text()).toBe(jsonl(rows.slice(0, 731)));
});

test("logBlob continues after short pages using the last received sequence", async () => {
  const rows = events(11);
  const { signal } = new AbortController();
  const offsets: number[] = [];
  const blob = await logBlob(
    {
      async events(shiftId, after, limit, suppliedSignal) {
        expect(shiftId).toBe(id);
        expect(suppliedSignal).toBe(signal);
        expect(limit).toBeGreaterThan(0);
        expect(limit).toBeLessThanOrEqual(Math.min(300, 11 - after));
        offsets.push(after);
        return rows.slice(after, after + Math.min(3, limit));
      },
    },
    id,
    11,
    signal,
  );
  expect(offsets).toEqual([0, 3, 6, 9]);
  expect(await blob.text()).toBe(jsonl(rows));
});

test("logBlob allows an empty log without fetching a page", async () => {
  const blob = await logBlob(
    {
      async events() {
        throw new Error("unexpected page request");
      },
    },
    id,
    0,
    new AbortController().signal,
  );
  expect(blob.type).toBe("application/x-ndjson");
  expect(await blob.text()).toBe("");
});

for (const [name, rows] of [
  ["missing first event", [event(2), event(3)]],
  ["interior gap", [event(1), event(3), event(4)]],
  ["interior duplicate", [event(1), event(1), event(3)]],
  ["out-of-order interior events", [event(1), event(3), event(2), event(4)]],
  [
    "foreign shift",
    [event(1), { ...event(2), shiftId: `${id}-other` }, event(3)],
  ],
] as const) {
  test(`logBlob rejects ${name}`, async () => {
    await expect(
      logBlob(
        {
          async events() {
            return [...rows];
          },
        },
        id,
        rows.length,
        new AbortController().signal,
      ),
    ).rejects.toThrow();
  });
}

for (const seq of [300, 302]) {
  test(`logBlob rejects sequence ${seq} at the start of the second page`, async () => {
    let calls = 0;
    await expect(
      logBlob(
        {
          async events() {
            calls++;
            return calls === 1
              ? events(300)
              : [event(seq), event(302), event(303)];
          },
        },
        id,
        303,
        new AbortController().signal,
      ),
    ).rejects.toThrow();
    expect(calls).toBe(2);
  });
}

test("logBlob rejects an empty page before reaching upper", async () => {
  let calls = 0;
  await expect(
    logBlob(
      {
        async events() {
          calls++;
          return calls === 1 ? [event(1)] : [];
        },
      },
      id,
      2,
      new AbortController().signal,
    ),
  ).rejects.toThrow();
  expect(calls).toBe(2);
});

test("logBlob rejects when aborted while the final page is in flight", async () => {
  const controller = new AbortController();
  let calls = 0;
  const result = logBlob(
    {
      async events(_id, _after, _limit, signal) {
        calls++;
        expect(signal).toBe(controller.signal);
        await Promise.resolve();
        controller.abort();
        return [event(1)];
      },
    },
    id,
    1,
    controller.signal,
  );
  await expect(result).rejects.toThrow();
  expect(calls).toBe(1);
});

test("sameVersion compares shiftId, revision and cursor independently", () => {
  const version = { shiftId: id, revision: 7, cursor: 42 };
  expect(sameVersion(version, { ...version })).toBe(true);
  expect(sameVersion(version, { ...version, shiftId: `${id}-other` })).toBe(
    false,
  );
  expect(sameVersion(version, { ...version, revision: 8 })).toBe(false);
  expect(sameVersion(version, { ...version, cursor: 43 })).toBe(false);
});

const proof = (verdict: string, diff: string) => ({
  finding: { proof: { verdict }, patch: { diff } },
});

test("patchBlob preserves the exact UTF-8 bytes of a verified patch", async () => {
  const diff = "--- a/file\n+++ b/file\n@@ -1 +1 @@\n-old\n+café 世界 🚀\n";
  const blob = patchBlob(proof("verified", diff));
  expect(blob).toBeInstanceOf(Blob);
  expect(await blob.text()).toBe(diff);
  expect(await blob.arrayBuffer()).toEqual(
    await new Blob([diff]).arrayBuffer(),
  );
});

test("patchBlob does not append a newline to a verified patch", async () => {
  const diff = "-before\n+after";
  expect(await patchBlob(proof("verified", diff)).text()).toBe(diff);
});

test("patchBlob rejects missing findings, empty patches and nonverified verdicts", () => {
  expect(() => patchBlob({ finding: null })).toThrow();
  expect(() => patchBlob(proof("verified", ""))).toThrow();
  for (const verdict of ["failed", "pending", "unverified", "VERIFIED", ""]) {
    expect(() => patchBlob(proof(verdict, "+change\n"))).toThrow();
  }
});
