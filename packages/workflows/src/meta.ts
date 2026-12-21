import {
  normalizeModelUsage,
  type ModelProvider,
  type ModelResponse,
} from "@future-agi/omega-core";
import { z } from "zod";
import { consistentTokens } from "../../contracts/src/tokens";
import { modelWindows } from "../../contracts/src/model-window";
import { AccountedRejection } from "../../contracts/src/rejection";
import { chatCompletionsModel } from "@future-agi/omega-core/framework";

const baseUrl = "https://api.meta.ai/v1";
export const model = "muse-ember-1.1";
export const investigationTokens = 1536;
export type Transport = (url: string, init: RequestInit) => Promise<Response>;

export function metaTokens(usage: ModelResponse["usage"]) {
  const totals: Record<string, number> = {};
  for (const key of [
    "inputTokens",
    "outputTokens",
    "reasoningTokens",
    "totalTokens",
  ] as const) {
    const n = usage?.[key];
    if (n == null) continue;
    if (!Number.isSafeInteger(n) || n < 0) throw Error("Invalid usage");
    totals[key] = n;
  }
  return totals;
}

export function metaRejection(usage: ModelResponse["usage"]) {
  try {
    return new AccountedRejection("meta", metaTokens(usage));
  } catch {
    return Error("Meta request failed");
  }
}

// Validate chat-completions counts before SDK normalization discards malformed values.
const tokenCount = z.int().nonnegative().optional();
const chatUsage = z
  .object({
    prompt_tokens: tokenCount,
    completion_tokens: tokenCount,
    total_tokens: tokenCount,
    completion_tokens_details: z
      .object({ reasoning_tokens: tokenCount })
      .nullish(),
    input_tokens: z.never().optional(),
    output_tokens: z.never().optional(),
    inputTokens: z.never().optional(),
    outputTokens: z.never().optional(),
    totalTokens: z.never().optional(),
  })
  .refine((u) => {
    const inputTokens = u.prompt_tokens,
      outputTokens = u.completion_tokens,
      totalTokens = u.total_tokens,
      reasoningTokens = u.completion_tokens_details?.reasoning_tokens;
    if (
      !consistentTokens({
        inputTokens,
        outputTokens,
        reasoningTokens,
        totalTokens,
      })
    )
      return false;
    if (
      reasoningTokens === undefined ||
      (outputTokens !== undefined && reasoningTokens <= outputTokens)
    )
      return true;
    // The SDK treats reasoning as separate only when the provider explicitly totals all three parts.
    return (
      outputTokens !== undefined &&
      inputTokens !== undefined &&
      totalTokens === inputTokens + outputTokens + reasoningTokens
    );
  })
  .nullish();

async function boundedReply(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Missing response");
  const bytes = new Uint8Array(65536);
  let size = 0;
  try {
    if (response.status !== 200 || response.redirected)
      throw new Error("Request rejected");
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value.byteLength > bytes.length - size)
        throw new Error("Response too large");
      bytes.set(value, size);
      size += value.byteLength;
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
  const body = bytes.slice(0, size);
  const { choices, usage: raw } = JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(body),
  );
  // Only validated chat-completions fields may reach either SDK normalization path.
  const usage = chatUsage.parse(raw);
  if (
    !Array.isArray(choices) ||
    choices.length !== 1 ||
    choices[0]?.finish_reason !== "stop" ||
    typeof choices[0].message?.content !== "string" ||
    choices[0].message.tool_calls?.length
  )
    throw metaRejection(normalizeModelUsage(usage));
  return Response.json({ choices, usage });
}

export function createMetaProvider(
  apiKey: string,
  transport: Transport = fetch,
  timeoutMs: number = modelWindows.meta.timeoutMs,
): ModelProvider {
  const key = apiKey.trim();
  if (!key) throw new Error("Missing model credential");
  let remaining = 2;
  const send = async (input: RequestInfo | URL, init?: RequestInit) => {
    if (
      String(input) !== `${baseUrl}/chat/completions` ||
      init?.method !== "POST" ||
      remaining-- <= 0
    )
      throw new Error("Request denied");
    const deadline = AbortSignal.timeout(
      Math.min(timeoutMs, modelWindows.meta.timeoutMs),
    );
    const signal = init.signal
      ? AbortSignal.any([init.signal, deadline])
      : deadline;
    signal.throwIfAborted();
    const aborted = new Promise<never>((_, reject) =>
      signal.addEventListener(
        "abort",
        () => reject(new Error("Request cancelled")),
        { once: true },
      ),
    );
    return Promise.race([
      transport(String(input), { ...init, redirect: "error", signal }).then(
        boundedReply,
      ),
      aborted,
    ]);
  };
  const provider = chatCompletionsModel({
    id: "meta",
    baseUrl,
    model,
    apiKey: key,
    reasoningEffort: "minimal",
    retry: false,
    fetch: Object.assign(send, { preconnect: fetch.preconnect }),
  });
  return {
    id: provider.id,
    supports: ["text"],
    async generate(request) {
      try {
        const { content, usage, decline, truncation } = await provider.generate(
          {
            ...request,
            maxOutputTokens: Math.min(
              request.maxOutputTokens ?? 256,
              investigationTokens,
            ),
          },
        );
        if (
          decline ||
          truncation ||
          typeof content !== "string" ||
          content.includes(key)
        )
          throw metaRejection(usage);
        return { content, usage };
      } catch (error) {
        if (error instanceof AccountedRejection) throw error;
      }
      // A transport error may include credentials in its message or cause.
      throw new Error("Meta request failed");
    },
  };
}
