import { expect, mock, test } from "bun:test";
import { runSmoke } from "./handoff";
import {
  createMetaProvider,
  type Transport,
} from "../../../packages/workflows/src/meta";
import { runBoundaryHandoff } from "../../../packages/workflows/src/handoff";

const key = "fixture";
const answer = "isWithinInterval(2025-01-01, [2025-01-01, 2025-01-02]) => true";
function reply(content: unknown, finish_reason = "stop") {
  return Response.json({
    choices: [{ message: { role: "assistant", content }, finish_reason }],
    private: key,
  });
}
const live = ["--live"];

test("real Omega sends two scoped requests and reports only checked data", async () => {
  const requests: Request[] = [];
  const transport: Transport = async (url, init) => {
    requests.push(new Request(url, init));
    return reply(requests.length === 1 ? "isWithinInterval" : answer);
  };
  const report = await runSmoke(live, key, transport);
  expect(report.result).toEqual({
    ok: true,
    value: { functionName: "isWithinInterval", suggestion: answer },
  });
  expect(report.bun).toBe(Bun.version);
  expect(report.stages).toEqual(["baseline", "planner", "investigator"]);
  expect(report.startedAt).toMatch(/Z$/);
  expect(report.finishedAt).toMatch(/Z$/);
  expect(JSON.stringify(report)).not.toContain(key);
  expect(requests).toHaveLength(2);
  for (const request of requests) {
    expect(request.url).toBe("https://api.meta.ai/v1/chat/completions");
    expect(request.method).toBe("POST");
    expect(request.redirect).toBe("error");
    expect(request.headers.get("authorization")).toBe(`Bearer ${key}`);
  }
  const [first, second] = await Promise.all(requests.map((r) => r.json()));
  expect(first.model).toBe("muse-ember-1.1");
  for (const call of [first, second]) {
    expect(call.reasoning_effort).toBe("minimal");
    expect(call.max_tokens).toBe(256);
  }
  expect(JSON.stringify(first.messages)).toContain("isAfter");
  expect(JSON.stringify(first.messages)).toContain("isWithinInterval");
  expect(second.messages.at(-1).content).toBe("isWithinInterval");
  expect(JSON.stringify(second.messages)).not.toContain("Pick a function");
});

test("no opt-in or no credential never dispatches", async () => {
  const send = mock(async () => reply("private"));
  for (const [args, credential, reason] of [
    [[], key, "permission_denied"],
    [live, " ", "missing_credential"],
    [["--live", "extra"], key, "permission_denied"],
  ] as const) {
    const report = await runSmoke(args, credential, send);
    expect(report.result).toEqual({ ok: false, reason });
    expect(report.stages).toEqual([]);
  }
  expect(send).not.toHaveBeenCalled();
});

for (const [name, response] of Object.entries({
  redirect: () => new Response(null, { status: 302 }),
  oversized: () => reply("isAfter" + " ".repeat(70000)),
  malformed: () => reply({ text: key }),
  refused: () =>
    Response.json({
      choices: [
        {
          message: { role: "assistant", content: "isAfter", refusal: "" },
          finish_reason: "stop",
        },
      ],
    }),
  truncated: () => reply("isAfter", "length"),
  error: () => new Response(key, { status: 429 }),
  thrown: () => {
    throw new Error(`Bearer ${key}`);
  },
})) {
  test(`${name} stops dispatch without retries or private detail`, async () => {
    const send = mock(async () => response());
    const report = await runSmoke(live, key, send);
    expect(report.result).toEqual({ ok: false, reason: "handoff_failed" });
    expect(JSON.stringify(report)).not.toContain(key);
    expect(report.stages).toEqual(["baseline"]);
    expect(send).toHaveBeenCalledTimes(1);
  });
}

test("a failed investigator records only completed stages and never echoes the key", async () => {
  const send = mock(async () =>
    reply(`isAfter(2026-12-21, 2026-12-21) => false ${key}`),
  ).mockResolvedValueOnce(reply("isAfter"));
  const report = await runSmoke(live, key, send);
  expect(report.result).toEqual({ ok: false, reason: "handoff_failed" });
  expect(report.stages).toEqual(["baseline", "planner"]);
  expect(JSON.stringify(report)).not.toContain(key);
  expect(send).toHaveBeenCalledTimes(2);
});

test("gateway rejects missing credentials and aborts an unresponsive transport", async () => {
  const send = mock(async () => new Promise<Response>(() => {}));
  expect(() => createMetaProvider(" ", send)).toThrow(
    "Missing model credential",
  );
  const provider = createMetaProvider(key, send, 20);
  await expect(
    runBoundaryHandoff({
      provider,
      hasCredential: true,
      permitted: true,
      baseline: async () => true,
    }),
  ).rejects.toThrow(/^Omega boundary handoff failed$/);
  expect(send).toHaveBeenCalledTimes(1);
}, 1000);

test("budget survives reuse; explicit retry uses fresh provider and baseline", async () => {
  const send = mock(async () =>
    reply("isAfter(2026-12-21, 2026-12-21) => false"),
  ).mockResolvedValueOnce(reply("isAfter"));
  const provider = createMetaProvider(key, send);
  expect(JSON.stringify(provider)).not.toContain(key);
  const gate = {
    provider,
    hasCredential: true,
    permitted: true,
    baseline: mock(async () => true),
  };
  expect((await runBoundaryHandoff(gate)).ok).toBe(true);
  await expect(runBoundaryHandoff(gate)).rejects.toThrow(
    /^Omega boundary handoff failed$/,
  );
  expect(send).toHaveBeenCalledTimes(2);
  send.mockResolvedValueOnce(reply("isAfter"));
  expect(
    (
      await runBoundaryHandoff({
        ...gate,
        provider: createMetaProvider(key, send),
      })
    ).ok,
  ).toBe(true);
  expect(gate.baseline).toHaveBeenCalledTimes(3);
  expect(send).toHaveBeenCalledTimes(4);
});
