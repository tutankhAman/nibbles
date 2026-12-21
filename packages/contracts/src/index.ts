import { z } from "zod";
import { hash, moduleName, targetSchema } from "./identity";
export {
  compareCanonical,
  digest,
  fingerprint,
  moduleName,
  target,
  targetSchema,
  type Target,
} from "./identity";
export * from "./evidence";

export const timeZone = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_+/-]{0,63}$/)
  .refine((zone) => {
    try {
      const formatter = new Intl.DateTimeFormat("en", { timeZone: zone });
      return Boolean(formatter.resolvedOptions().timeZone);
    } catch {
      return false;
    }
  }, "Unknown time zone");

const shift = { version: z.literal(1), shiftId: z.uuid() };
export const shiftSchema = z
  .strictObject({
    ...shift,
    target: targetSchema,
    modules: z
      .array(moduleName)
      .min(1)
      .max(300)
      .refine(
        (names) => new Set(names).size === names.length,
        "Duplicate module",
      ),
    mode: z.enum(["trial", "shift"]),
    output: z.enum(["local", "draft"]),
    durationSec: z.int().min(1).max(86400),
    requestLimit: z.int().min(1).max(10000),
    prLimit: z.int().min(0).max(5),
  })
  .refine(
    (s) => s.output !== "local" || s.prLimit === 0,
    "Local shifts cannot open PRs",
  )
  .refine(
    (s) =>
      s.mode !== "trial" ||
      (s.modules.length === 1 && s.output === "local" && s.durationSec <= 300),
    "Trials require one local module and at most 300 seconds",
  );
export type Shift = z.infer<typeof shiftSchema>;

const job = {
  ...shift,
  jobId: z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/),
  inputDigest: hash,
};
export const roleSchema = z.enum([
  "planner",
  "investigator",
  "engineer",
  "verifier",
  "publisher",
]);
export type Role = z.infer<typeof roleSchema>;
export const handoffSchema = z.strictObject({
  ...job,
  role: roleSchema,
  attempt: z.int().min(1).max(3),
  outcome: z.enum([
    "started",
    "succeeded",
    "rejected",
    "inconclusive",
    "failed",
    "skipped",
  ]),
});
export type Handoff = z.infer<typeof handoffSchema>;
export const eventSchema = handoffSchema.extend({
  seq: z.int().positive(),
  at: z.iso.datetime(),
  message: z
    .string()
    .min(1)
    .max(400)
    .regex(/^[^\r\n\u2028\u2029]+$/),
});
export type ShiftEvent = z.infer<typeof eventSchema>;
export const operationSchema = z.strictObject({
  ...job,
  key: hash,
  kind: z.enum(["model", "publish"]),
  state: z.enum(["reserved", "committed", "uncertain"]),
});
export type Operation = z.infer<typeof operationSchema>;
