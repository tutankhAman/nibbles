import { z } from "zod";
import { branchSchema, headSchema } from "../fork/identity";
import {
  baseSchema,
  canonicalJson,
  moduleName,
  target,
} from "../../../contracts/src";

export const positive = z.int().positive();
export const sha = z.string().regex(/^[a-f0-9]{40}$/);
export const path = z.string().refine((value) => {
  const name = value.split("/")[3];
  return (
    moduleName.safeParse(name).success &&
    value === `pkgs/core/src/${name}/test.ts`
  );
});
export const request = z
  .strictObject({
    pr: positive,
    branch: branchSchema,
    base: baseSchema.optional(),
    head: headSchema,
    marker: z.string(),
    paths: z.array(path).length(1),
  })
  .refine(
    (value) => value.marker === `<!-- ${value.branch.replace("/", ":")} -->`,
  );
export type Expected = z.infer<typeof request>;
export type Get = (suffix: string) => Promise<unknown>;
export const state = z.enum([
  "ready",
  "missing",
  "pending",
  "stale",
  "failed",
  "unavailable",
]);
export type State = z.infer<typeof state>;
export const fork = `https://github.com/${target.owner}/${target.repo}`;

export function parseExpected(raw: unknown) {
  try {
    canonicalJson(raw);
    return request.parse(raw);
  } catch {
    throw Error("Invalid gate request");
  }
}
