import { z } from "zod";
import { hash } from "./identity";
import { eventSchema, moduleName, roleSchema, timeZone } from "./index";

const counter = z.int().nonnegative();
export const usageSchema = z.strictObject({
  inputTokens: counter.optional(),
  outputTokens: counter.optional(),
  reasoningTokens: counter.optional(),
  totalTokens: counter.optional(),
  estimatedUsdMicros: counter.nullable().optional(),
  coveredUsdMicros: counter.nullable().optional(),
});
export const timeline = z.strictObject({
  ...eventSchema.shape,
  role: z.enum([...roleSchema.options, "controller"]),
  kind: z.enum([
    "state",
    "command",
    "step",
    "checkpoint",
    "scope",
    "heartbeat",
    "recovery",
    "interruption",
    "publication",
  ]),
  slot: counter,
  module: moduleName,
  timezone: timeZone,
  message: z
    .string()
    .min(1)
    .max(200)
    .regex(/^[A-Za-z0-9 .,:_()-]+$/)
    .refine(
      (s) =>
        !/(?:bearer|token|secret|credential|password|api.key|gh[pousr]_|github_pat_)/i.test(
          s,
        ),
    ),
  resultRef: hash.optional(),
  checkpoint: counter.optional(),
  usage: usageSchema.optional(),
  gapMs: counter.optional(),
  durationMs: counter.optional(),
  generation: counter.optional(),
});
export type TimelineEvent = z.infer<typeof timeline>;
