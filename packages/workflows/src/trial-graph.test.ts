import { expect, test } from "bun:test";
import type {
  AgentWorkflowCheckpoint,
  ModelProvider,
  ModelRequest,
  ModelResponse,
} from "@future-agi/omega-core";
import { runTrialGraph, type TrialHandlers } from "./trial-graph";

const input = "date-fns Sonar comparison priority";
const refs = ["a", "b", "c", "d"].map((c) => c.repeat(64));
function setup(
  planner: ModelResponse = { content: "comparison" },
  investigator: ModelResponse = { content: "2" },
) {
  const calls: unknown[] = [];
  const requests: ModelRequest[] = [];
  const checkpoints: AgentWorkflowCheckpoint[] = [];
  const provider: ModelProvider = {
    id: "fixture",
    supports: ["text"],
    async generate(request) {
      requests.push(request);
      calls.push(request.agent.id);
      return request.agent.id === "planner" ? planner : investigator;
    },
  };
  const handlers: TrialHandlers = {
    async scan(focus) {
      calls.push(focus);
      return { ref: refs[0], candidates: ["equal dates", "negative offset"] };
    },
    async engineer(index, ref) {
      calls.push([index, ref]);
      return refs[1];
    },
    async verify(ref) {
      calls.push(ref);
      return refs[2];
    },
    async publish(ref) {
      calls.push(ref);
      return refs[3];
    },
  };
  const run = (options?: Parameters<typeof runTrialGraph>[4]) =>
    runTrialGraph(input, "trial-session", provider, handlers, {
      onCheckpoint(cp) {
        checkpoints.push(structuredClone(cp));
      },
      ...options,
    });
  return { calls, requests, handlers, run, checkpoints };
}
const sequence = [
  "planner",
  "comparison",
  "investigator",
  [1, refs[0]],
  refs[1],
  refs[2],
];
test("Omega ranks, selects and chains verified local publication without offering tools", async () => {
  const { calls, requests, run } = setup();
  expect(await run()).toEqual({ status: "succeeded", ref: refs[3] });
  expect(calls).toEqual(sequence);
  expect(requests.map((r) => r.tools)).toEqual([[], []]);
  expect(requests[0].messages.at(-1)?.content).toBe(input);
  expect(JSON.stringify(requests[1].messages)).toMatch(
    /equal dates.*negative offset/s,
  );
  expect(JSON.stringify(requests[1])).not.toContain(refs[0]);
});
test("no survivors still records, verifies and publishes a local result", async () => {
  const { handlers, calls, run, requests } = setup(undefined, {
    content: "NONE",
  });
  handlers.scan = async () => ({ ref: refs[0], candidates: [] });
  expect(await run()).toEqual({ status: "succeeded", ref: refs[3] });
  expect(requests[1].messages.at(-1)?.content).toBe("[]");
  expect(calls).toEqual([
    "planner",
    "investigator",
    [null, refs[0]],
    refs[1],
    refs[2],
  ]);
});
const failure = /^Omega trial failed$/;
for (const candidates of [
  ["same", "same"],
  ["raw\nsource"],
  ["x".repeat(257)],
  Array.from({ length: 13 }, (_, i) => `candidate ${i}`),
]) {
  test(`rejects unsafe or non-distinct candidate list of size ${candidates.length} (${candidates[0].length} chars)`, async () => {
    const { handlers, run, calls } = setup();
    handlers.scan = async () => ({ ref: refs[0], candidates });
    await expect(run()).rejects.toThrow(failure);
    expect(calls).toEqual(["planner"]);
  });
}
test("the twelfth survivor maps to zero-based index eleven", async () => {
  const { handlers, run, calls } = setup(undefined, { content: "12" });
  handlers.scan = async () => ({
    ref: refs[0],
    candidates: Array.from({ length: 12 }, (_, i) => `candidate ${i}`),
  });
  expect(await run()).toEqual({ status: "succeeded", ref: refs[3] });
  expect(calls[2]).toEqual([11, refs[0]]);
});
for (const [name, response] of Object.entries<ModelResponse>({
  focus: { content: "comparison private" },
  declined: {
    content: "comparison",
    decline: { kind: "content_blocked", providerReason: "private" },
  },
  truncated: {
    content: "comparison",
    truncation: { kind: "max_tokens", providerReason: "private" },
  },
  tools: {
    content: "comparison",
    toolCalls: [{ id: "1", name: "scan", arguments: {} }],
  },
}))
  test(`rejects ${name} before scan`, async () => {
    const { run, calls, checkpoints } = setup(response);
    await expect(run()).rejects.toThrow(failure);
    expect(calls).toEqual(["planner"]);
    expect(JSON.stringify(checkpoints)).not.toContain("private");
  });
for (const content of ["NONE", "0", "3", "01", "1 private"])
  test(`rejects invalid selection ${content}`, async () => {
    const { run, calls, checkpoints } = setup(undefined, { content });
    await expect(run()).rejects.toThrow(failure);
    expect(calls).toEqual(sequence.slice(0, 3));
    expect(JSON.stringify(checkpoints)).not.toContain("private");
  });
test("tool exceptions stop dispatch without leaking diagnostics", async () => {
  const { handlers, run, calls, checkpoints } = setup();
  handlers.verify = async () => {
    calls.push("failed");
    throw new Error("private");
  };
  await expect(run()).rejects.toThrow(failure);
  expect(calls).toEqual([...sequence.slice(0, 4), "failed"]);
  expect(JSON.stringify(checkpoints)).not.toContain("private");
});
for (const stage of ["scan", "engineer", "verify", "publish"] as const)
  test(`rejects invalid ${stage} digest`, async () => {
    const { handlers, run, calls } = setup();
    if (stage === "scan")
      handlers.scan = async () => ({ ref: "A".repeat(64), candidates: [] });
    else handlers[stage] = async () => "bad";
    await expect(run()).rejects.toThrow(failure);
    expect(calls).toEqual(
      sequence.slice(0, { scan: 1, engineer: 3, verify: 4, publish: 5 }[stage]),
    );
  });
test("drain after scan, reject corrupt checkpoint, then resume once from serialized state", async () => {
  const { handlers, run, calls, checkpoints } = setup();
  const controller = new AbortController();
  const scan = handlers.scan;
  handlers.scan = async (focus) => {
    controller.abort();
    return scan(focus);
  };
  expect(await run({ drain: controller.signal })).toEqual({ status: "paused" });
  expect(calls).toEqual(sequence.slice(0, 2));
  const saved = JSON.stringify(checkpoints.at(-1));
  await expect(
    run({ checkpoint: JSON.parse(saved.replaceAll(refs[0], "bad")) }),
  ).rejects.toThrow(failure);
  expect(calls).toEqual(sequence.slice(0, 2));
  expect(await run({ checkpoint: JSON.parse(saved) })).toEqual({
    status: "succeeded",
    ref: refs[3],
  });
  expect(calls).toEqual(sequence);
});
