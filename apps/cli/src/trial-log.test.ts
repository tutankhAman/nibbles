import { expect, mock, test } from "bun:test";
import { fingerprint } from "../../../packages/contracts/src";
import { TrialLog } from "./trial-log";

const id = "738522eb-bf99-487b-964b-9369181e788d";
const planner = {
  key: "planner",
  summary: "Select a test boundary",
  role: "planner",
  input: { promptDigest: fingerprint("input") },
  charge: "meta",
} as const;

test("the trial records only typed work and immutable result references", async () => {
  const onEvent = mock(() => {});
  const log = new TrialLog(id, onEvent);
  const result = {
    content: "boundary",
    usage: { inputTokens: 125, outputTokens: 9 },
  };
  const ref = fingerprint(result);
  const work = mock(async () => ({ ...result }));
  const received = await log.perform(planner, work);
  received.content = "substitute";
  expect(log.read(ref)).toEqual(result);
  expect(await log.perform(planner, work)).toEqual(result);
  expect(work).toHaveBeenCalledTimes(1);
  expect(log.events.map((e) => [e.seq, e.outcome, e.shiftId])).toEqual([
    [1, "started", id],
    [2, "succeeded", id],
  ]);
  expect(log.events[0].inputDigest).toBe(fingerprint(planner.input));
  expect(log.events[1].resultRef).toBe(ref);
  expect(log.events[1].usage).toEqual(result.usage);
  expect(JSON.stringify(log.events)).not.toContain("content");
  expect(onEvent).toHaveBeenCalledTimes(2);
  expect(() => log.read("unknown")).toThrow();
  await expect(
    log.perform({ ...planner, input: { a: 1 } }, work),
  ).rejects.toThrow();
});

test("a failed charge remains reserved, with no duplicate or fourth dispatch", async () => {
  const log = new TrialLog(id);
  const fail = mock(async () => {
    throw new Error("private");
  });
  const attempt = log.perform(planner, fail);
  await expect(log.perform(planner, fail)).rejects.toThrow();
  await expect(attempt).rejects.toThrow();
  await expect(log.perform(planner, fail)).rejects.toThrow();
  expect(fail).toHaveBeenCalledTimes(1);
  expect(log.events.at(-1)?.outcome).toBe("failed");
  expect(JSON.stringify(log.events)).not.toContain("private");
  const run = mock(async () => ({ ok: true }));
  await log.perform(
    { ...planner, key: "investigator", role: "investigator" },
    run,
  );
  await expect(
    log.perform({ ...planner, key: "extra" }, run),
  ).rejects.toThrow();
  const proposal = {
    proposal: {
      usage: {
        inputTokens: 100,
        outputTokens: 81,
        estimatedUsdMicros: 300,
        coveredUsdMicros: 300,
      },
      payload: "private",
    },
  };
  const engineer = {
    ...planner,
    key: "engineer",
    charge: "tirion",
    role: "engineer",
  } as const;
  await log.perform(engineer, async () => proposal);
  expect(log.events.at(-1)?.usage).toEqual(proposal.proposal.usage);
  expect(JSON.stringify(log.events)).not.toContain("private");
  await expect(
    log.perform({ ...engineer, key: "retry" }, run),
  ).rejects.toThrow();
  expect(run).toHaveBeenCalledTimes(1);
});

test("unmetered steps still have a bounded, ordered log", async () => {
  const log = new TrialLog(id);
  const step = {
    key: "scan",
    role: "investigator",
    input: {},
    summary: "Scan",
  } as const;
  await log.perform(step, async () => ({ usage: { credential: "private" } }));
  expect(log.events.at(-1)?.usage).toBeUndefined();
  expect(JSON.stringify(log.events)).not.toContain("private");
  await expect(
    log.perform(
      { ...step, key: "bad", summary: "secret\nline" },
      async () => 0,
    ),
  ).rejects.toThrow();
});

test("a rejected fork check records no provider claim and preserves the trial allowance", async () => {
  const log = new TrialLog(id);
  const run = mock(async () => ({ content: "boundary" }));
  const guard = Promise.withResolvers<void>();
  const pending = log.perform(planner, run, () => guard.promise);
  await expect(log.perform(planner, run)).rejects.toThrow("Unresolved");
  expect(log.events).toBeEmpty();
  guard.reject(Error("private"));
  await expect(pending).rejects.toThrow("Fork base verification failed");
  expect(run).not.toHaveBeenCalled();
  expect(log.events).toHaveLength(1);
  expect(log.events[0]).toMatchObject({
    jobId: "preflight.planner",
    role: "verifier",
    outcome: "failed",
  });
  expect(JSON.stringify(log.events)).not.toContain("private");
  await log.perform(planner, run, async () => {});
  await log.perform(
    { ...planner, key: "investigator", role: "investigator" },
    run,
  );
  expect(run).toHaveBeenCalledTimes(2);
});
