import { createHash } from "node:crypto";
import { z } from "zod";

export function digest(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

// Identity is over UTF-16 code units. Locale collation would change existing pins.
export function compareCanonical(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function canonical(value: unknown, ancestors: Set<object>): string {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    Number.isFinite(value)
  )
    return JSON.stringify(value);
  if (typeof value !== "object" || ancestors.has(value))
    throw new TypeError("Expected acyclic JSON");
  ancestors.add(value);
  const result = encodeContainer(value, ancestors);
  ancestors.delete(value);
  return result;
}

function encodeContainer(value: object, ancestors: Set<object>): string {
  const array = Array.isArray(value);
  const proto = Object.getPrototypeOf(value);
  if (!array && proto !== Object.prototype && proto !== null)
    throw new TypeError("Expected plain JSON object");
  const keys = Object.keys(value);
  if (Reflect.ownKeys(value).length !== keys.length + Number(array))
    throw new TypeError("Non-JSON property");
  if (
    array &&
    (keys.length !== value.length || keys.some((key, i) => key !== String(i)))
  )
    throw new TypeError("Expected dense JSON array");
  if (!array) keys.sort(compareCanonical);
  const entries = keys.map((key) => {
    const property = Object.getOwnPropertyDescriptor(value, key);
    if (!property || !("value" in property))
      throw new TypeError("Expected JSON data property");
    const item = canonical(property.value, ancestors);
    return array ? item : `${JSON.stringify(key)}:${item}`;
  });
  return array ? `[${entries.join(",")}]` : `{${entries.join(",")}}`;
}

export function canonicalJson(value: unknown): string {
  return canonical(value, new Set());
}

export function fingerprint(value: unknown): string {
  return digest(canonicalJson(value));
}

export const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const moduleName = z
  .string()
  .regex(/^[a-z][A-Za-z0-9]{0,79}$/)
  .refine((name) => !(name in Object.prototype), "Inherited module name");
export const target = Object.freeze({
  owner: "tutankhAman",
  repo: "date-fns",
  repoId: 1505279071,
  branch: "main",
  baseSha: "a9739fb3e5384a810e90d7376446f6d84ecc5029",
  sonarProject: "tutankhAman_date-fns",
} as const);

// Studies and mutation IDs use the original source. Plans also pin the CI-only fork update.
export const forkBase = "bc035107682cc34165ac243c7851834c92256c8c";
export const baseSchema = z.literal([target.baseSha, forkBase]);
export type Base = z.infer<typeof baseSchema>;

export const headSchema = z
  .string()
  .regex(/^[a-f0-9]{40}$/)
  .refine(
    (s) => s !== target.baseSha && s !== forkBase && s !== "0".repeat(40),
  );

export const targetSchema = z.strictObject({
  owner: z.literal(target.owner),
  repo: z.literal(target.repo),
  repoId: z.literal(target.repoId),
  branch: z.literal(target.branch),
  baseSha: z.literal(target.baseSha),
  sonarProject: z.literal(target.sonarProject),
});
export type Target = z.infer<typeof targetSchema>;
