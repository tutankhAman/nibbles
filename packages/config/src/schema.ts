import { z } from "zod";
import { kinds, roles, type Profile } from "../../setup/src/types";
import { presets } from "../../providers/src/presets";

const keyPattern =
  /(?:sk[-_]|gsk_|AIza|gh[pousr]_|github_pat_|eyJ)[A-Za-z0-9._-]{10,}|[a-f0-9]{40,}/i;
const safe = z
  .string()
  .trim()
  .min(1)
  .max(256)
  .refine((value) => !/[\p{Cc}\p{Cf}]/u.test(value) && !keyPattern.test(value));
const model = safe.refine(
  (value) => !/[\s?#\\]/.test(value) && ![".", ".."].includes(value),
);
const id = z.uuid();
const format = z.enum(["chat", "messages", "responses", "gemini"]);
const auth = z.enum(["bearer", "x-api-key", "none", "google"]);
const kind = z.enum(kinds);
const step = z.int().min(1).max(6);
const repository = z
  .string()
  .trim()
  .min(1)
  .max(4096)
  .refine(
    (value) =>
      !/[\p{Cc}\p{Cf}?#]/u.test(value) &&
      !keyPattern.test(value) &&
      !/:\/\/[^/]*@/.test(value),
  );
const overrides = z.partialRecord(z.enum(roles), id);

export const command = z.discriminatedUnion("command", [
  z.strictObject({ command: z.literal("read") }),
  z.strictObject({ command: z.literal(["test", "use", "remove"]), id }),
  z.strictObject({
    command: z.literal("advance"),
    step,
    repository: repository.optional(),
  }),
  z.strictObject({ command: z.literal("assign"), overrides }),
  z.strictObject({
    command: z.literal("save"),
    input: z.strictObject({
      id: id.optional(),
      kind,
      name: safe.optional(),
      model,
      baseUrl: z.string().trim().max(2048).optional(),
      format: format.optional(),
      auth: auth.optional(),
      key: z
        .string()
        .trim()
        .max(4096)
        .regex(/^[!-~]*$/)
        .optional(),
    }),
  }),
]);

export function endpoint(value: string) {
  if (/[\s?#\\%]/.test(value) || keyPattern.test(value)) return;
  const url = URL.parse(value);
  if (!url || url.username || url.password) return;
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) return;
  return url.href.replace(/\/+$/, "");
}

function matchesPreset(p: Profile) {
  const preset = presets[p.kind];
  if (p.kind === "custom") return p.format !== "gemini" && p.auth !== "google";
  return (
    p.baseUrl === preset.baseUrl &&
    p.format === preset.format &&
    (p.auth === preset.auth || (p.kind === "ollama" && p.auth === "bearer"))
  );
}

export const profile = z
  .strictObject({
    id,
    kind,
    name: safe,
    model,
    baseUrl: z
      .string()
      .max(2048)
      .refine((url) => endpoint(url) === url),
    format,
    auth,
    tested: z.boolean(),
    hasKey: z.boolean(),
    credential: z.union([id, z.literal(["none", "env"])]),
  })
  .refine(
    (p) =>
      matchesPreset(p) &&
      p.hasKey === (p.credential !== "none") &&
      p.hasKey === (p.auth !== "none"),
  );

export const state = z
  .strictObject({
    version: z.literal(1),
    revision: id,
    step,
    repository: repository.optional(),
    profiles: z.array(profile).max(100),
    defaultId: id.optional(),
    overrides,
  })
  .refine((s) => {
    const ids = new Set(s.profiles.map((p) => p.id));
    return (
      ids.size === s.profiles.length &&
      (s.defaultId ? ids.has(s.defaultId) : ids.size === 0) &&
      Object.values(s.overrides).every((value) => value && ids.has(value))
    );
  });
export type State = z.infer<typeof state>;
