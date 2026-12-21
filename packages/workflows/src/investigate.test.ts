import { expect, test, mock } from "bun:test";
import type {
  AgentWorkflowCheckpoint,
  ModelProvider,
  ModelResponse,
} from "@future-agi/omega-core";
import { prepareProposal } from "../../adapters/src/engineer";
import { AccountedRejection } from "../../contracts/src/rejection";
import { digest, fingerprint, makeMutation } from "../../contracts/src";
import { investigate, type Tasks, type Ports, type Step } from "./investigate";
import { createMetaProvider } from "./meta";
import type { Observation } from "./proof";

const scope = {
  shiftId: crypto.randomUUID(),
  module: "isWithinInterval",
  timezone: "UTC",
};
const reportDigest = digest("report");
const pass: Observation = {
  outcome: "passed",
  passed: 3,
  failed: 0,
  skipped: 0,
  detail: "",
  reportDigest,
};
const survivor = makeMutation({
  module: scope.module,
  sourceDigest: digest("source"),
  operator: "EqualityOperator",
  start: { line: 1, column: 2 },
  end: { line: 1, column: 4 },
  replacement: "<",
  status: "Survived",
  reportId: "1",
});
const hidden = makeMutation({
  ...survivor,
  replacement: ">",
  reportId: "2",
  status: "Killed",
});
const title = "Includes the start";
const originalTest = "// private original\n";
const block = `it("${title}", () => expect(isWithinInterval(0, {start:0,end:1})).toBe(true));\n`;
const path = `pkgs/core/src/${scope.module}/test.ts`;
const diff = `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1,0 +2 @@\n+${block}`;
const sample = {
  failed: false,
  numRuns: 100,
  counterexample: null,
  reportDigest,
};
function setup(
  choice = "1",
  planner: ModelResponse = {
    content: "boundary",
    usage: { inputTokens: 0, reasoningTokens: 7 },
    raw: "private",
  },
) {
  const results = new Map<string, string>();
  const steps = new Map<string, Step>();
  const refs = new Map<string, string>();
  const rejected: unknown[] = [];
  const admissions: Step[] = [];
  const tasks: Tasks = {
    async perform(step, run) {
      admissions.push(step);
      const ref = refs.get(step.key);
      if (ref) {
        expect(step).toEqual(steps.get(step.key)!);
        return JSON.parse(results.get(ref)!);
      }
      const result = await run().catch((error: unknown) => {
        rejected.push(error);
        throw error;
      });
      const id = fingerprint(result);
      results.set(id, JSON.stringify(result));
      refs.set(step.key, id);
      steps.set(step.key, step);
      return result;
    },
    read(ref) {
      return JSON.parse(results.get(ref)!);
    },
  };
  const generate = mock<ModelProvider["generate"]>(async (req) =>
    req.agent.id === "planner" ? planner : { content: choice },
  );
  const provider: ModelProvider = {
    id: "fixture",
    supports: ["text"],
    generate,
  };
  const ports: Ports = {
    test: mock<Ports["test"]>(async (_, opts) => {
      if (opts?.mutation && (opts.testSource || opts.mutation.id === hidden.id))
        return { ...pass, outcome: "assertion", failed: 1 };
      return { ...pass, passed: opts?.testSource ? 4 : 3 };
    }),
    signals: async () => ({
      status: "unavailable",
      revision: null,
      coverage: null,
      issues: null,
      complexity: null,
      ncloc: null,
    }),
    scan: mock(async () => ({ mutations: [hidden, survivor], reportDigest })),
    generate: mock<Ports["generate"]>(async () => ({
      proposal: {
        title,
        args: [0, { start: 0, end: 1 }],
        result: "value",
        expected: true,
      },
      model: "gpt-6.3-astra",
      usage: {
        inputTokens: 1,
        outputTokens: 2,
        estimatedUsdMicros: null,
        coveredUsdMicros: null,
      },
    })),
    patch: mock<Ports["patch"]>(async () => ({
      originalTest,
      testSource: originalTest + block,
      patch: {
        version: 1,
        path,
        module: scope.module,
        title,
        diff,
        id: digest(diff),
        testId: digest(block),
        beforeDigest: digest(originalTest),
        afterDigest: digest(originalTest + block),
      },
    })),
    property: mock(async () => ({
      seed: 1729,
      original: sample,
      mutant: sample,
    })),
  };
  const run = (
    options?: Parameters<typeof investigate>[4],
    input: Parameters<typeof investigate>[0] = scope,
  ) => investigate(input, provider, ports, tasks, options);
  return { run, ports, steps, generate, results, refs, rejected, admissions };
}

test("cancellation during replay stops before the next test", async () => {
  const { run, ports, steps } = setup();
  const controller = new AbortController();
  const execute = ports.test;
  ports.test = async (name, options) => {
    if (options?.mutation) controller.abort();
    return execute(name, options);
  };
  await expect(run({ signal: controller.signal })).rejects.toThrow();
  expect(execute).toHaveBeenCalledTimes(2);
  expect(steps.has("proof")).toBeFalse();
});

test("ranks before selection and prefers a related hidden edit over an exposed survivor", async () => {
  const { run, ports } = setup();
  const other = makeMutation({
    ...survivor,
    operator: "StringLiteral",
    replacement: "true",
    reportId: "3",
  });
  ports.scan = async () => ({
    mutations: [other, hidden, survivor],
    reportDigest,
  });
  const study = await run();
  expect(study?.finding?.mutation.id).toBe(survivor.id);
  expect(study?.holdout?.mutationId).toBe(hidden.id);
});
test("Omega resumes after engineering and publishes linked local evidence once", async () => {
  const { run, ports, steps, generate, results, refs } = setup();
  const drain = new AbortController();
  let saved = "";
  function onCheckpoint(cp: AgentWorkflowCheckpoint) {
    saved = JSON.stringify(cp);
    if (cp.completedNodeIds.includes("engineer")) drain.abort();
  }
  expect(await run({ drain: drain.signal, onCheckpoint })).toBeNull();
  const study = await run({ checkpoint: JSON.parse(saved) });
  expect(study).toMatchObject({
    ...scope,
    focus: "boundary",
    baseline: pass,
    proposal: { model: "gpt-6.3-astra" },
    finding: { mutation: survivor, proof: { verdict: "verified" } },
    holdout: { mutationId: hidden.id, outcome: "already-detected" },
    property: { seed: 1729 },
  });
  expect(await run()).toEqual(study);
  expect(generate).toHaveBeenCalledTimes(2);
  expect(ports.generate).toHaveBeenCalledTimes(1);
  expect(ports.test).toHaveBeenCalledTimes(7);
  expect(ports.patch).toHaveBeenCalledTimes(1);
  expect(
    [...steps.values()].filter((s) => s.charge).map((s) => s.charge),
  ).toEqual(["meta", "meta", "tirion"]);
  expect(JSON.parse(results.get(refs.get("planner")!)!)).toEqual({
    content: "boundary",
    usage: { inputTokens: 0, reasoningTokens: 7 },
  });
  expect(JSON.stringify([...results.values()])).not.toContain("private");
});
test("no gap still publishes without generation or proof runs", async () => {
  const { run, ports, steps } = setup("NONE");
  const prepare = mock(async () => {
    throw Error("unexpected preflight");
  });
  ports.prepareGeneration = prepare;
  ports.scan = async () => ({ reportDigest, mutations: [hidden] });
  expect(await run()).toMatchObject({
    finding: null,
    proposal: null,
    holdout: null,
    property: null,
    mutations: [hidden],
  });
  expect(ports.test).toHaveBeenCalledTimes(1);
  expect(ports.generate).not.toHaveBeenCalled();
  expect(prepare).not.toHaveBeenCalled();
  expect(steps.get("engineer")?.charge).toBeUndefined();
});
test("failed baseline, missing required signals, invalid scope and cancellation block dispatch", async () => {
  const { run, ports, generate } = setup();
  for (const change of [
    { timezone: "bad/TZ" },
    { module: "../x" },
    { shiftId: "x" },
  ])
    await expect(run(undefined, { ...scope, ...change })).rejects.toThrow();
  await expect(run({ signal: AbortSignal.abort() })).rejects.toThrow();
  expect(ports.test).not.toHaveBeenCalled();
  await expect(
    run(undefined, { ...scope, requireSonar: true }),
  ).rejects.toThrow();
  expect(generate).not.toHaveBeenCalled();
  expect(ports.scan).not.toHaveBeenCalled();
  const bad = setup();
  bad.ports.test = async () => ({ ...pass, passed: 0 });
  await expect(bad.run()).rejects.toThrow();
  expect(bad.steps.has("signals")).toBeFalse();
});
test("unsafe responses never commit", async () => {
  for (const response of [
    { content: "boundary private" },
    {
      content: "boundary",
      toolCalls: [{ id: "1", name: "scan", arguments: {} }],
    },
  ]) {
    const { run, steps } = setup("1", response);
    await expect(run()).rejects.toThrow();
    expect(steps.has("planner")).toBeFalse();
  }
  const invalid = setup("2");
  await expect(invalid.run()).rejects.toThrow();
  expect(invalid.steps.has("investigator")).toBeFalse();
});
test("rejects substituted scan before generation", async () => {
  const { run, ports, refs, results } = setup();
  const scan = ports.scan;
  ports.scan = async (name) => ({
    ...(await scan(name)),
    mutations: [{ ...survivor, id: hidden.id }],
  });
  await expect(run()).rejects.toThrow();
  ports.scan = scan;
  const drain = new AbortController();
  let saved = "";
  await run({
    drain: drain.signal,
    onCheckpoint(cp) {
      saved = JSON.stringify(cp);
      if (cp.completedNodeIds.includes("scan")) drain.abort();
    },
  });
  const ref = refs.get("scan")!;
  results.set(ref, results.get(ref)!.replace("boundary", "calendar"));
  await expect(run({ checkpoint: JSON.parse(saved) })).rejects.toThrow();
  expect(ports.generate).not.toHaveBeenCalled();
});
test("rejected proof retains proposal but skips supplements", async () => {
  const { run, ports } = setup();
  ports.test = async (_, opts) => ({
    ...pass,
    passed: opts?.testSource ? 4 : 3,
  });
  const study = await run();
  expect(study?.finding?.proof.verdict).toBe("rejected");
  expect(study?.proposal?.proposal.title).toBe(title);
  expect(study?.holdout).toBeNull();
  expect(ports.property).not.toHaveBeenCalled();
});

test("rejects a partial property result before committing a verified study", async () => {
  const { run, ports, steps } = setup();
  ports.property = async () => ({
    seed: 1729,
    original: { ...sample, numRuns: 1 },
    mutant: sample,
  });
  await expect(run()).rejects.toThrow();
  expect(steps.has("publish")).toBeFalse();
});

test("investigation leaves generation room for reasoning on both Meta calls", async () => {
  const { run, generate } = setup();
  const caps: number[] = [];
  const provider = createMetaProvider("fixture", async (url, init) => {
    const call = await new Request(url, init).json();
    caps.push(call.max_tokens);
    return Response.json({
      choices: [
        {
          message: {
            role: "assistant",
            content: caps.length === 1 ? "boundary" : "1",
          },
          finish_reason: "stop",
        },
      ],
    });
  });
  generate.mockImplementation(provider.generate);
  await run();
  expect(caps).toEqual([1536, 1536]);
});

const receipt = {
  prompt_tokens: 79,
  completion_tokens: 256,
  completion_tokens_details: { reasoning_tokens: 256 },
  total_tokens: 335,
  private: "private",
};
function reply(content: unknown, fields: object = {}, finish_reason = "stop") {
  return { message: { role: "assistant", content, ...fields }, finish_reason };
}
function rejectedMeta(
  choice: object,
  usage: unknown,
  second = false,
  status = 200,
) {
  const ctx = setup();
  const send = mock(async () =>
    Response.json({ choices: [choice], usage }, { status }),
  );
  if (second)
    send.mockResolvedValueOnce(Response.json({ choices: [reply("calendar")] }));
  ctx.generate.mockImplementation(createMetaProvider("fixture", send).generate);
  return { ...ctx, send };
}

test.each([
  ["truncated", reply("", {}, "length")],
  ["malformed", reply({ text: "private" })],
  ["tool", reply("calendar", { tool_calls: [{ raw: "private" }] })],
  ["refusal", reply("calendar", { refusal: "private" })],
  ["credential", reply("fixture")],
  ["focus", reply("private")],
  ["selection", reply("private")],
] as const)(
  "preserve a completed Meta receipt on %s rejection without committing its output",
  async (at, choice) => {
    const second = at === "selection";
    const { run, ports, refs, rejected, send } = rejectedMeta(
      choice,
      receipt,
      second,
    );
    await expect(run()).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(second ? 2 : 1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]).toBeInstanceOf(AccountedRejection);
    expect(rejected[0]).toMatchObject({
      provider: "meta",
      message: "Meta request failed",
      usage: {
        inputTokens: 79,
        outputTokens: 0,
        reasoningTokens: 256,
        totalTokens: 335,
      },
    });
    expect(JSON.stringify(rejected)).not.toMatch(/fixture|private/);
    expect(refs.has(second ? "investigator" : "planner")).toBeFalse();
    expect(ports.generate).not.toHaveBeenCalled();
  },
);

test("uncertain Meta errors never fabricate a receipt", async () => {
  for (const [usage, status] of [
    [{ prompt_tokens: 23 }, 200],
    [{ prompt_tokens: 8, completion_tokens: -1 }, 200],
    [{ total_tokens: "335" }, 200],
    [
      {
        prompt_tokens: 100,
        inputTokens: 120,
        completion_tokens: 20,
        total_tokens: 120,
      },
      200,
    ],
    [receipt, 202],
    [receipt, 429],
  ] as const) {
    const { run, send, rejected } = rejectedMeta(
      reply(JSON.stringify(receipt)),
      usage,
      false,
      status,
    );
    await expect(run()).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]).not.toBeInstanceOf(AccountedRejection);
  }
});

test("a provider total or a complete breakdown supports a rejected receipt", async () => {
  for (const [usage, expected] of [
    [{ total_tokens: 90 }, { totalTokens: 90 }],
    [
      {
        prompt_tokens: 100,
        completion_tokens: 20,
        completion_tokens_details: { reasoning_tokens: 21 },
        total_tokens: 141,
      },
      {
        inputTokens: 100,
        outputTokens: 20,
        reasoningTokens: 21,
        totalTokens: 141,
      },
    ],
    [
      { prompt_tokens: 8, completion_tokens: 0 },
      { inputTokens: 8, outputTokens: 0 },
    ],
  ] as const) {
    const { run, rejected } = rejectedMeta(reply("", {}, "length"), usage);
    await expect(run()).rejects.toThrow();
    expect(rejected[0]).toBeInstanceOf(AccountedRejection);
    expect(rejected[0]).toMatchObject({ usage: expected });
  }
});

test("a credential-like test comment cannot admit a charged engineering step", async () => {
  const { run, ports, admissions } = setup();
  const exec = mock(async () => {
    throw Error("unexpected dispatch");
  });
  const prepare: NonNullable<Ports["prepareGeneration"]> = async (mutation) =>
    prepareProposal(
      {
        module: mutation.module,
        mutation,
        source: "source",
        timezone: "UTC",
        tests:
          'import { it, expect } from "vitest";\nimport { isWithinInterval } from "./index.ts";\n// token: private\n',
      },
      { exec },
    );
  ports.prepareGeneration = prepare;
  ports.generate = async (mutation) => (await prepare(mutation))();
  await expect(run()).rejects.toThrow();
  expect(admissions.filter((step) => step.charge === "tirion")).toBeEmpty();
  expect(admissions.some((step) => step.key === "scan")).toBeTrue();
  expect(exec).not.toHaveBeenCalled();
});

test("cancellation at the end of generation preparation prevents admission", async () => {
  const { run, ports, admissions } = setup();
  const controller = new AbortController();
  const send = mock(async () => {
    throw Error("unexpected dispatch");
  });
  ports.prepareGeneration = async () => {
    controller.abort();
    return send;
  };
  await expect(run({ signal: controller.signal })).rejects.toThrow();
  expect(admissions.some((step) => step.charge === "tirion")).toBeFalse();
  expect(send).not.toHaveBeenCalled();
});

test("a lagging checkpoint reuses the original engineering step without redispatch", async () => {
  const { run, ports, steps, refs } = setup();
  const first = await run();
  expect(steps.get("engineer")).toEqual({
    key: "engineer",
    role: "engineer",
    charge: "tirion",
    summary: "Propose regression test",
    input: { scanRef: refs.get("scan"), mutationId: survivor.id },
  });
  const send = mock(async () => {
    throw Error("unexpected dispatch");
  });
  const prepare = mock(async () => send);
  ports.prepareGeneration = prepare;
  expect(await run()).toEqual(first);
  expect(prepare).toHaveBeenCalledTimes(1);
  expect(send).not.toHaveBeenCalled();
});
