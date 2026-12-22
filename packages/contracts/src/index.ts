import { z } from "zod";
import {
  baseSchema,
  forkBase,
  hash,
  moduleName,
  target,
  targetSchema,
} from "./identity";
export {
  baseSchema,
  forkBase,
  type Base,
  canonicalJson,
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
const settings = z
  .strictObject({
    version: shift.version,
    target: z.strictObject({ ...targetSchema.shape, baseSha: baseSchema }),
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
export const shiftSchema = settings.safeExtend({
  target: targetSchema,
  shiftId: shift.shiftId,
});
export type Shift = z.infer<typeof shiftSchema>;

const zones = z
  .array(timeZone)
  .min(1)
  .max(64)
  .refine(
    (list) =>
      new Set(list.map((zone) => zone.toLowerCase())).size === list.length,
    "Repeated time zone",
  );
export const planSchema = settings
  .safeExtend({
    timezones: zones,
    regionalModules: settings.shape.modules.optional(),
    zoneModules: z.record(z.string(), settings.shape.modules).optional(),
    tokenLimit: z.int().min(1).max(1_000_000_000),
    onUncertainModel: z.literal("scan").optional(),
    onForkUnavailable: z.literal("scan").optional(),
  })
  .refine(
    (plan) =>
      (!plan.onUncertainModel && !plan.onForkUnavailable) ||
      (plan.mode === "shift" &&
        plan.output === "local" &&
        plan.target.baseSha === forkBase),
    "Only local shifts on the pinned fork may continue with scans",
  )
  .refine(
    (plan) =>
      plan.mode !== "trial" ||
      (plan.timezones.length === 1 && plan.requestLimit <= 3),
    "Trial may only run one scope and three model requests",
  )
  .refine(
    (plan) => plan.output !== "draft" || plan.prLimit > 0,
    "Draft output requires a publication allowance",
  )
  .refine(
    (plan) =>
      !plan.regionalModules ||
      plan.regionalModules.every((name) => plan.modules.includes(name)),
    "Regional modules must belong to the selected scope",
  )
  .refine(
    ({ zoneModules, mode, output, target, regionalModules, timezones }) => {
      if (!zoneModules) return true;
      if (
        mode !== "shift" ||
        output !== "local" ||
        target.baseSha !== forkBase ||
        !regionalModules
      )
        return false;
      const overrides = Object.entries(zoneModules);
      const allowed = new Set(regionalModules);
      const regions = new Set(timezones.slice(1));
      return (
        overrides.length > 0 &&
        overrides.every(
          ([zone, modules]) =>
            regions.has(zone) && modules.every((name) => allowed.has(name)),
        )
      );
    },
    "Each zone override must select regional modules in a later zone of a local shift",
  );
export type Plan = z.infer<typeof planSchema>;

export function trialPlan(module: string) {
  return planSchema.parse({
    version: 1,
    target: { ...target, baseSha: forkBase },
    modules: [module],
    timezones: ["UTC"],
    mode: "trial",
    output: "local",
    durationSec: 300,
    requestLimit: 3,
    prLimit: 0,
    tokenLimit: 256_000,
  });
}

function group(plan: Plan, zone: number) {
  if (zone === 0) return plan.modules;
  const key = plan.timezones[zone];
  if (plan.zoneModules && Object.hasOwn(plan.zoneModules, key))
    return plan.zoneModules[key];
  return plan.regionalModules ?? plan.modules;
}

export function workCount(plan: Plan) {
  return plan.timezones.reduce(
    (total, _, i) => total + group(plan, i).length,
    0,
  );
}

export function workAt(plan: Plan, slot: number, order?: readonly string[]) {
  if (!Number.isInteger(slot) || slot < 0) throw Error("Invalid scope index");
  let remaining = slot;
  for (const [index, timezone] of plan.timezones.entries()) {
    const names = group(plan, index);
    if (remaining >= names.length) {
      remaining -= names.length;
      continue;
    }
    if (!order) return { module: names[remaining], timezone };
    const allowed = new Set(names);
    for (const module of order) {
      if (!allowed.has(module)) continue;
      if (!remaining) return { module, timezone };
      remaining--;
    }
    break;
  }
  throw Error("Invalid scope index");
}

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
