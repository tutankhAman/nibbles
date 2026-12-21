import { expect, mock, test } from "bun:test";
import type { ModelRequest } from "@future-agi/omega-core";
import { runBoundaryHandoff } from "./handoff";

function setup() {
  const generate = mock(async (request: ModelRequest) => ({
    content:
      request.agent.id === "planner"
        ? "isAfter"
        : "isAfter(2026-12-21, 2026-12-21) => false",
  }));
  return {
    hasCredential: true,
    permitted: true,
    baseline: mock(async () => true),
    provider: { id: "fixture", supports: ["text"] as const, generate },
  };
}

test("Omega passes the planner's date-fns choice to the boundary investigator", async () => {
  const gate = setup();
  const result = await runBoundaryHandoff(gate);
  expect(result).toEqual({
    ok: true,
    value: {
      functionName: "isAfter",
      suggestion: "isAfter(2026-12-21, 2026-12-21) => false",
    },
  });
  const { generate } = gate.provider;
  expect(gate.baseline).toHaveBeenCalledBefore(generate);
  expect(generate.mock.calls.map(([request]) => request.agent.id)).toEqual([
    "planner",
    "investigator",
  ]);
  const [[planner], [investigator]] = generate.mock.calls;
  expect(JSON.stringify(planner.messages)).toContain("date-fns");
  expect(investigator.messages.at(-1)?.content).toBe("isAfter");
  expect(investigator.agent.instructions).toContain("boundary");
});

for (const reason of [
  "missing_credential",
  "permission_denied",
  "baseline_failed",
] as const) {
  test(`${reason} prevents both Omega calls`, async () => {
    const gate = setup();
    gate.hasCredential = reason !== "missing_credential";
    gate.permitted = reason !== "permission_denied";
    gate.baseline.mockResolvedValue(reason !== "baseline_failed");
    expect(await runBoundaryHandoff(gate)).toEqual({ ok: false, reason });
    expect(gate.provider.generate).toHaveBeenCalledTimes(0);
  });
}
