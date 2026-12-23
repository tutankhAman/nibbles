import { test, expect } from "bun:test";
import { kinds, type Profile, type Kind } from "../../setup/src/types";
import { generate, ProviderRejection } from "./index";
import { presets } from "./presets";

const request = {
  system: "system message",
  prompt: "user message",
  maxOutputTokens: 400,
  signal: new AbortController().signal,
};
const key = "stub-secret";
const chat = {
  choices: [{ finish_reason: "stop", message: { content: "answer" } }],
  usage: { prompt_tokens: 4, completion_tokens: 5, total_tokens: 9 },
};
const responses = {
  status: "completed",
  output: [
    { type: "reasoning" },
    { type: "message", content: [{ type: "output_text", text: "answer" }] },
  ],
  usage: { input_tokens: 4, output_tokens: 5, total_tokens: 9 },
};
const messages = {
  stop_reason: "end_turn",
  content: [
    { type: "thinking", thinking: "hidden" },
    { type: "text", text: "answer" },
  ],
  usage: {
    input_tokens: 1,
    cache_creation_input_tokens: 1,
    cache_read_input_tokens: 2,
    output_tokens: 5,
  },
};
const gemini = {
  candidates: [
    {
      finishReason: "STOP",
      content: {
        parts: [{ text: "hidden", thought: true }, { text: "answer" }],
      },
    },
  ],
  usageMetadata: {
    promptTokenCount: 4,
    candidatesTokenCount: 3,
    thoughtsTokenCount: 2,
    totalTokenCount: 9,
  },
};
const replies = { chat, responses, messages, gemini };
function fixture(kind: Kind): Profile {
  const preset = presets[kind];
  return {
    id: crypto.randomUUID(),
    kind,
    name: preset.name,
    model: "my-model",
    baseUrl: preset.baseUrl || "https://example.com/v1",
    auth: preset.auth,
    format: preset.format,
    hasKey: preset.auth !== "none",
    tested: true,
  };
}

for (const kind of kinds)
  test(
    kind + " sends one bounded request and normalizes text and usage",
    async () => {
      const profile = fixture(kind);
      const calls: {
        url: string;
        headers: Headers;
        body: Record<string, unknown>;
        redirect?: string;
      }[] = [];
      const result = await generate(
        profile,
        profile.hasKey ? key : undefined,
        request,
        async (url, init) => {
          calls.push({
            url,
            headers: new Headers(init.headers),
            body: JSON.parse(String(init.body)),
            redirect: init.redirect,
          });
          return Response.json(replies[profile.format]);
        },
      );
      expect(calls).toHaveLength(1);
      const { url, headers, body, redirect } = calls[0];
      expect(redirect).toBe("error");
      expect(url).toBe(
        profile.baseUrl +
          {
            chat: "/chat/completions",
            responses: "/responses",
            messages: "/v1/messages",
            gemini: "/v1beta/models/my-model:generateContent",
          }[profile.format],
      );
      expect(JSON.stringify(body)).toContain(request.prompt);
      expect(JSON.stringify(body)).toContain(request.system);
      expect(JSON.stringify(body) + url).not.toContain(key);
      if (kind === "gemini") expect(headers.get("x-goog-api-key")).toBe(key);
      else if (kind === "anthropic") {
        expect(headers.get("x-api-key")).toBe(key);
        expect(headers.get("anthropic-version")).toBe("2023-06-01");
      } else
        expect(headers.get("authorization")).toBe(
          kind === "ollama" ? null : "Bearer " + key,
        );
      if (kind === "openai") expect(body.store).toBe(false);
      expect(result).toEqual({
        content: "answer",
        usage: { inputTokens: 4, outputTokens: 5, totalTokens: 9 },
      });
    },
  );

test("custom gateway handles Messages at an explicit version path", async () => {
  const config = { ...fixture("custom"), format: "messages" as const };
  let address = "";
  await generate(config, key, request, async (url) => {
    address = url;
    return Response.json(messages);
  });
  expect(address).toBe("https://example.com/v1/messages");
});

test("preserve counts when the response leaks credentials, proposes tools or is truncated", async () => {
  for (const choice of [
    { finish_reason: "stop", message: { content: key } },
    { finish_reason: "length", message: { content: "partial" } },
    { finish_reason: "stop", message: { content: "answer", tool_calls: [{}] } },
    {
      finish_reason: "stop",
      message: { content: "answer", refusal: "declined" },
    },
  ]) {
    const promise = generate(fixture("meta"), key, request, async () =>
      Response.json({ ...chat, choices: [choice] }),
    );
    await expect(promise).rejects.toBeInstanceOf(ProviderRejection);
    await expect(promise).rejects.toMatchObject({ usage: { totalTokens: 9 } });
  }
});
test("preserve missing usage, reject impossible counts and redact errors", async () => {
  const run = (response: () => Promise<Response>) =>
    generate(fixture("openrouter"), key, request, response);
  expect(
    (await run(async () => Response.json({ choices: chat.choices }))).usage,
  ).toBeUndefined();
  for (const response of [
    async () =>
      Response.json({ ...chat, usage: { ...chat.usage, total_tokens: 1 } }),
    async () =>
      Response.json({ ...chat, usage: { ...chat.usage, prompt_tokens: -1 } }),
    async () => Response.json({ choices: [] }),
    async () => Response.json({ error: key }, { status: 401 }),
    async () => new Response(key.repeat(40000)),
    async () => {
      throw Error(key);
    },
  ])
    await expect(run(response)).rejects.toThrow("The provider request failed.");
});

test("cancellation covers stalled bodies, even with an unresponsive adapter", async () => {
  const c = new AbortController();
  const result = generate(
    fixture("groq"),
    key,
    { ...request, signal: c.signal },
    async () => new Response(new ReadableStream()),
  );
  c.abort();
  await expect(result).rejects.toThrow("The provider request failed.");
});
