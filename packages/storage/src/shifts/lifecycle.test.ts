import { expect, test } from "bun:test";
import { advance, initial, isFinal, type Lifecycle } from "./lifecycle";

test("restart preserves a pending request, including before preflight finishes", () => {
  const running = advance(initial, "prepared");
  for (const live of [initial, running, advance(running, "restart")]) {
    const pausing = advance(live, "pause");
    expect(pausing.state).toBe("pausing");
    const paused = advance(pausing, "restart");
    expect(paused).toEqual(advance(pausing, "boundary"));
    expect(paused).toMatchObject({ state: "paused", desired: "pause" });
    expect(advance(paused, "restart")).toEqual(paused);
    const recovered = advance(paused, "resume");
    expect(recovered.state).toBe("recovering");
    expect(advance(recovered, "prepared")).toEqual(running);
    for (const state of [live, pausing, paused]) {
      const ending = advance(state, "end");
      expect(ending).toEqual({
        state: "draining",
        desired: "end",
        reason: "user",
      });
      expect(advance(ending, "restart")).toEqual(ending);
      expect(advance(ending, "deadline")).toEqual(ending);
      expect(() => advance(ending, "prepared")).toThrow();
    }
  }
  expect(advance(initial, "restart")).toEqual(initial);
});

test("drain is monotonic and only all successful work can complete", () => {
  const running = advance(initial, "prepared");
  for (const reason of [
    "user",
    "deadline",
    "budget",
    "storage",
    "preflight",
    "scope",
    "worker",
    "clock",
  ] as const) {
    const draining = advance(running, reason);
    expect(draining).toMatchObject({ state: "draining", reason });
    const done = advance(draining, "finish", { accepted: 2, blocked: 0 });
    expect(done.state).toBe(reason === "scope" ? "completed" : "partial");
    expect(isFinal(done.state)).toBe(true);
    expect(advance(draining, "finish", { accepted: 1, blocked: 1 }).state).toBe(
      "partial",
    );
    expect(advance(draining, "finish", { accepted: 0, blocked: 2 }).state).toBe(
      "failed",
    );
    expect(advance(draining, "finish", { accepted: 0, blocked: 0 }).state).toBe(
      reason === "user" || reason === "deadline" ? "partial" : "failed",
    );
    expect(
      advance(draining, "finish", {
        accepted: 2,
        blocked: 0,
        cleanupFailed: true,
      }).state,
    ).toBe("failed");
    for (const event of [
      "end",
      "pause",
      "resume",
      "restart",
      "deadline",
      "finish",
    ] as const)
      expect(() => advance(done, event)).toThrow();
  }
});

test("rejects out-of-order transitions", () => {
  const running: Lifecycle = advance(initial, "prepared");
  for (const event of ["prepared", "resume", "boundary", "finish"] as const)
    expect(() => advance(running, event)).toThrow();
  expect(() => advance(advance(running, "pause"), "pause")).toThrow();
  expect(() => advance(advance(running, "pause"), "resume")).toThrow();
  expect(() => advance(advance(running, "end"), "finish")).toThrow();
});
