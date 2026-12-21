import { expect, mock, test } from "bun:test";
import { preflight } from "./preflight";

function setup() {
  return {
    hasCredential: true,
    permitted: true,
    baseline: mock(async () => true),
    dispatch: mock(async () => ({ handoffId: 42 })),
  };
}

test("a failed baseline stops the Omega handoff before any model call", async () => {
  const gate = setup();
  gate.baseline.mockResolvedValue(false);
  const result = await preflight(gate);
  expect(gate.dispatch).toHaveBeenCalledTimes(0);
  expect(result).toEqual({ ok: false, reason: "baseline_failed" });
});

for (const [flag, reason] of [
  ["hasCredential", "missing_credential"],
  ["permitted", "permission_denied"],
] as const) {
  test(`${reason} stops before baseline and dispatch`, async () => {
    const gate = setup();
    gate[flag] = false;
    expect(await preflight(gate)).toEqual({ ok: false, reason });
    expect(gate.baseline).toHaveBeenCalledTimes(0);
    expect(gate.dispatch).toHaveBeenCalledTimes(0);
  });
}

test("baseline errors stay private and block dispatch", async () => {
  const gate = setup();
  gate.baseline.mockRejectedValue(new Error("private trace"));
  expect(await preflight(gate)).toEqual({
    ok: false,
    reason: "baseline_failed",
  });
  expect(gate.dispatch).toHaveBeenCalledTimes(0);
});

test("a passing baseline returns the typed dispatch value", async () => {
  const gate = setup();
  const result = await preflight(gate);
  expect(result).toEqual({ ok: true, value: { handoffId: 42 } });
  expect(gate.baseline).toHaveBeenCalledBefore(gate.dispatch);
});

test("retry checks the baseline again and dispatches only once", async () => {
  const gate = setup();
  gate.baseline.mockResolvedValueOnce(false);
  expect((await preflight(gate)).ok).toBe(false);
  expect((await preflight(gate)).ok).toBe(true);
  expect(gate.baseline).toHaveBeenCalledTimes(2);
  expect(gate.dispatch).toHaveBeenCalledTimes(1);
});
