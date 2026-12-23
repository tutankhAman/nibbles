import { z } from "zod";
import type { Profile } from "../../setup/src/types";
import { consistentTokens } from "../../contracts/src/tokens";

export type Request = {
  system: string;
  prompt: string;
  maxOutputTokens: number;
  signal: AbortSignal;
};
type Usage = {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
};
type Transport = (
  url: string,
  init: RequestInit & { proxy: false },
) => Promise<Response>;

export class ProviderRejection extends Error {
  constructor(readonly usage: Usage) {
    super("The provider billed a request but returned no usable text.");
  }
}
function payload(p: Profile, request: Request): [string, object] {
  const { system, prompt, maxOutputTokens } = request;
  const { model } = p;
  switch (p.format) {
    case "gemini":
      return [
        "/v1beta/models/" +
          encodeURIComponent(model.replace(/^models\//, "")) +
          ":generateContent",
        {
          systemInstruction: { parts: [{ text: system }] },
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: { maxOutputTokens },
        },
      ];
    case "messages":
      return [
        p.baseUrl.endsWith("/v1") ? "/messages" : "/v1/messages",
        {
          model,
          max_tokens: maxOutputTokens,
          system,
          messages: [{ role: "user", content: prompt }],
        },
      ];
    case "responses":
      return [
        "/responses",
        {
          model,
          store: false,
          instructions: system,
          input: prompt,
          max_output_tokens: maxOutputTokens,
        },
      ];
    case "chat":
      return [
        "/chat/completions",
        {
          model,
          max_tokens: maxOutputTokens,
          messages: [
            { role: "system", content: system },
            { role: "user", content: prompt },
          ],
          ...(p.kind === "meta" ? { reasoning_effort: "minimal" } : {}),
        },
      ];
  }
}

const count = z.int().nonnegative();
const usageFields = z.record(z.string(), z.unknown());
function receipt(format: Profile["format"], raw: unknown): Usage | undefined {
  if (raw == null) return;
  const values = usageFields.parse(raw);
  const read = (name: string) => count.optional().parse(values[name]);
  let inputTokens, outputTokens, totalTokens;
  if (format === "gemini") {
    inputTokens = read("promptTokenCount");
    const output = read("candidatesTokenCount");
    outputTokens =
      output === undefined
        ? undefined
        : output + (read("thoughtsTokenCount") ?? 0);
    totalTokens = read("totalTokenCount");
  } else if (format === "chat") {
    inputTokens = read("prompt_tokens");
    outputTokens = read("completion_tokens");
    totalTokens = read("total_tokens");
  } else {
    inputTokens = read("input_tokens");
    if (format === "messages" && inputTokens !== undefined)
      inputTokens +=
        (read("cache_creation_input_tokens") ?? 0) +
        (read("cache_read_input_tokens") ?? 0);
    outputTokens = read("output_tokens");
    totalTokens = read("total_tokens");
  }
  if (!consistentTokens({ inputTokens, outputTokens, totalTokens }))
    throw Error();
  if (
    totalTokens === undefined &&
    inputTokens !== undefined &&
    outputTokens !== undefined
  )
    totalTokens = inputTokens + outputTokens;
  return { inputTokens, outputTokens, totalTokens };
}

const chat = z.object({
  choices: z.tuple([
    z.object({
      finish_reason: z.literal("stop"),
      message: z.object({
        content: z.string(),
        tool_calls: z.array(z.never()).nullish(),
        refusal: z.null().optional(),
        function_call: z.null().optional(),
      }),
    }),
  ]),
});
const anthropic = z.object({
  stop_reason: z.literal("end_turn"),
  content: z.array(
    z.discriminatedUnion("type", [
      z.object({ type: z.literal("text"), text: z.string() }),
      z.object({ type: z.literal(["thinking", "redacted_thinking"]) }),
    ]),
  ),
});
const gemini = z.object({
  candidates: z.tuple([
    z.object({
      finishReason: z.literal("STOP"),
      content: z.object({
        parts: z.array(
          z.object({ text: z.string(), thought: z.boolean().optional() }),
        ),
      }),
    }),
  ]),
});
const responses = z.object({
  status: z.literal("completed"),
  output: z.array(
    z.discriminatedUnion("type", [
      z.object({
        type: z.literal("message"),
        content: z.array(
          z.object({ type: z.literal("output_text"), text: z.string() }),
        ),
      }),
      z.object({ type: z.literal("reasoning") }),
    ]),
  ),
});

function extract(format: Profile["format"], body: unknown): string {
  switch (format) {
    case "chat":
      return chat.parse(body).choices[0].message.content;
    case "gemini":
      return gemini
        .parse(body)
        .candidates[0].content.parts.filter((p) => !p.thought)
        .map((p) => p.text)
        .join("");
    case "messages":
      return anthropic
        .parse(body)
        .content.map((x) => (x.type === "text" ? x.text : ""))
        .join("");
    case "responses":
      return responses
        .parse(body)
        .output.flatMap((o) =>
          o.type === "message" ? o.content.map((c) => c.text) : [],
        )
        .join("");
  }
}

async function readReply(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) throw Error();
  try {
    if (response.status !== 200 || response.redirected) throw Error();
    const buffer = new Uint8Array(262144);
    let offset = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value.byteLength > buffer.length - offset) throw Error();
      buffer.set(value, offset);
      offset += value.byteLength;
    }
    return usageFields.parse(
      JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(
          buffer.subarray(0, offset),
        ),
      ),
    );
  } finally {
    void reader.cancel().catch(() => {});
  }
}

export async function generate(
  p: Profile,
  key: string | undefined,
  request: Request,
  send: Transport = fetch,
) {
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(60_000)]);
  const cancelled = Promise.withResolvers<never>();
  const rejectAbort = () => cancelled.reject(Error());
  try {
    signal.throwIfAborted();
    signal.addEventListener("abort", rejectAbort, { once: true });
    const [suffix, body] = payload(p, request);
    const headers: Record<string, string> = {
      "content-type": "application/json",
    };
    if (p.format === "messages") headers["anthropic-version"] = "2023-06-01";
    if (p.auth !== "none") {
      if (!key) throw Error();
      if (p.auth === "bearer") headers.authorization = "Bearer " + key;
      else headers[p.auth === "google" ? "x-goog-api-key" : "x-api-key"] = key;
    }
    const data = await Promise.race([
      cancelled.promise,
      send(p.baseUrl + suffix, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        redirect: "error",
        credentials: "omit",
        proxy: false,
        signal,
      }).then(readReply),
    ]);
    const usage = receipt(
      p.format,
      p.format === "gemini" ? data.usageMetadata : data.usage,
    );
    try {
      const content = extract(p.format, data);
      if (!content.trim() || (key && content.includes(key))) throw Error();
      return { content, usage };
    } catch {
      if (usage?.totalTokens !== undefined) throw new ProviderRejection(usage);
      throw Error();
    }
  } catch (error) {
    if (error instanceof ProviderRejection) throw error;
  } finally {
    signal.removeEventListener("abort", rejectAbort);
  }
  // HTTP failures can contain credentials or prompt fragments. Never preserve the cause.
  throw Error("The provider request failed.");
}
