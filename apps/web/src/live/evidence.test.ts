import { expect, mock, test } from "bun:test";
import { reviewedSamples } from "../../sample-data";
import { defaultQuery } from "../navigation";
import { readEvidence } from "./evidence";

const [snapshot] = reviewedSamples();
const [proof] = snapshot.proofs;
const { shiftId, slot, mutationId, cursor, revision } = proof;
const route = {
  sample: false,
  view: "proof" as const,
  shiftId,
  slot,
  mutationId,
  query: defaultQuery(),
};

function fixture() {
  const controller = new AbortController();
  const read = mock(async () => proof);
  const refresh = mock(async () => snapshot);
  const api = {
    proof: read,
    findings: async () => {
      throw new Error("Unexpected page request");
    },
  };
  const run = () =>
    readEvidence(api, route, snapshot, refresh, controller.signal);
  return { read, refresh, controller, run };
}

test("retries evidence once if the refreshed report overtook it", async () => {
  const { read, refresh, run } = fixture();
  read.mockResolvedValueOnce({ ...proof, cursor: cursor - 1 });
  const result = await run();
  expect(result.proof).toBe(proof);
  expect(result.snapshot).toBe(snapshot);
  expect(read).toHaveBeenCalledTimes(2);
  expect(refresh).toHaveBeenCalledTimes(1);
});

test("persistent revision drift fails without an unbounded refresh loop", async () => {
  const { read, refresh, run } = fixture();
  read.mockResolvedValue({ ...proof, revision: revision + 1 });
  await expect(run()).rejects.toThrow("Evidence changed");
  expect(read).toHaveBeenCalledTimes(2);
  expect(refresh).toHaveBeenCalledTimes(1);
});

test("a foreign proof is never paired or retried as a version change", async () => {
  const { read, refresh, run } = fixture();
  read.mockResolvedValue({ ...proof, slot: slot + 1 });
  await expect(run()).rejects.toThrow("Unexpected proof");
  expect(refresh).not.toHaveBeenCalled();
});

test("leaving the route during refresh prevents a second evidence read", async () => {
  const { read, refresh, controller, run } = fixture();
  read.mockResolvedValue({ ...proof, cursor: cursor + 1 });
  refresh.mockImplementation(async () => {
    controller.abort();
    return snapshot;
  });
  await expect(run()).rejects.toThrow();
  expect(read).toHaveBeenCalledTimes(1);
});
