import { expect, test } from "bun:test";
import { presetFor, initialDraft } from "../setup/model";
import { launchKey, type LaunchReadiness } from "../launch/model";
import { authorization } from "./authorize";
import type { ConnectApi } from "./api";

const trial = presetFor(initialDraft);
const edited = { ...trial, requestLimit: 2 };
const passed = { key: launchKey(trial), status: "passed" } as const;
const receipt = { kind: "accepted", shiftId: "one" } as const;
type Requests = Pick<ConnectApi, "preflight" | "start">;
function rig(change: Partial<Requests> = {}) {
  let now = 1000;
  const starts: string[] = [];
  const states: (LaunchReadiness | null)[] = [];
  const gate = authorization(
    {
      preflight: async (settings) => ({ ...passed, key: launchKey(settings) }),
      start: async (_, key) => {
        starts.push(key);
        return receipt;
      },
      ...change,
    },
    (state) => states.push(state),
    () => now,
  );
  return {
    gate,
    starts,
    states,
    time: (value: number) => {
      now = value;
    },
  };
}

test("approval expires at exactly two minutes and requires the checked local scope", async () => {
  const { gate, starts, time, states } = rig();
  await expect(gate.start(trial)).rejects.toThrow();
  await gate.check(trial);
  expect(states.at(-1)).toEqual(passed);
  await expect(gate.start(edited)).rejects.toThrow();
  expect(starts).toEqual([]);
  await gate.check(trial);
  time(121000);
  await expect(gate.start(trial)).rejects.toThrow();
  expect(states.at(-1)).toBeNull();
  await gate.check(trial);
  expect(await gate.start(trial)).toEqual(receipt);
  expect(starts).toHaveLength(1);
  gate.dispose();
});
test("no stale approval after a change, failed request, mismatch or unmount", async () => {
  const deferred = Promise.withResolvers<LaunchReadiness>();
  const signals: AbortSignal[] = [];
  const { gate, states } = rig({
    preflight: async (_, s) => {
      signals.push(s);
      return deferred.promise;
    },
  });
  const pending = gate.check(trial);
  gate.reset();
  expect(signals[0].aborted).toBeTrue();
  deferred.resolve(passed);
  await pending;
  expect(states.at(-1)).toBeNull();
  await gate.check(edited);
  expect(states.at(-1)?.status).toBe("failed");
  const later = gate.check(trial);
  gate.dispose();
  const count = states.length;
  await later;
  expect(signals.at(-1)?.aborted).toBeTrue();
  expect(states).toHaveLength(count);
  await expect(gate.start(trial)).rejects.toThrow();
});
test("a lost response reuses the same UUID, a new scope gets its own", async () => {
  const keys: string[] = [];
  const { gate } = rig({
    start: async (_, key) => {
      keys.push(key);
      if (keys.length === 1) throw Error("lost");
      return receipt;
    },
  });
  await gate.check(trial);
  await expect(gate.start(trial)).rejects.toThrow();
  await gate.check(trial);
  expect(await gate.start(trial)).toEqual(receipt);
  expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/);
  expect(keys[1]).toBe(keys[0]);
  await gate.check(edited);
  await gate.start(edited);
  expect(keys[2]).not.toBe(keys[0]);
  gate.dispose();
});

test("a stale receipt never navigates, and repeated submits send one request", async () => {
  const pending = Promise.withResolvers<typeof receipt>();
  const calls: AbortSignal[] = [];
  const { gate } = rig({
    start: async (_, __, signal) => {
      calls.push(signal);
      return pending.promise;
    },
  });
  await gate.check(trial);
  const first = gate.start(trial);
  await expect(gate.start(trial)).rejects.toThrow();
  expect(calls).toHaveLength(1);
  gate.dispose();
  expect(calls[0].aborted).toBeTrue();
  pending.resolve(receipt);
  await expect(first).rejects.toThrow();
});
test("only supported UTC local settings are checked and safe failure reasons survive", async () => {
  let count = 0;
  const { gate, states } = rig({
    preflight: async () => {
      count++;
      return { ...passed, status: "failed", reason: "baseline" };
    },
  });
  for (const settings of [
    { ...trial, output: "draft" as const },
    { ...trial, timezones: ["Europe/London"] },
    { ...trial, regionalModules: trial.modules },
  ]) {
    await gate.check(settings);
    await expect(gate.start(settings)).rejects.toThrow();
  }
  expect(count).toBe(0);
  await gate.check(trial);
  expect(states.at(-1)).toEqual({
    ...passed,
    status: "failed",
    reason: "baseline",
  });
  gate.dispose();
});
