import { z } from "zod";
import { fingerprint, hash, target } from "../../../contracts/src/identity";

export const headSchema = z
  .string()
  .regex(/^[a-f0-9]{40}$/)
  .refine((s) => s !== target.baseSha && s !== "0".repeat(40));
export const branchSchema = z.string().regex(/^nibbles\/[a-f0-9]{64}$/);
const mutations = z
  .array(hash)
  .min(1)
  .max(32)
  .refine((values) => new Set(values).size === values.length);

export function publication(ids: string[]) {
  return derive(mutations.parse(ids).sort());
}
function derive(mutationIds: string[]) {
  const source = { repoId: target.repoId, base: target.baseSha, mutationIds };
  const key = fingerprint(source);
  return {
    ...source,
    key,
    branch: "nibbles/" + key,
    marker: "<!-- nibbles:" + key + " -->",
  };
}

export const identitySchema = z
  .strictObject({
    repoId: z.literal(target.repoId),
    base: z.literal(target.baseSha),
    mutationIds: mutations,
    key: hash,
    branch: branchSchema,
    marker: z.string().max(100),
  })
  .refine(
    (identity) =>
      fingerprint(identity) ===
      fingerprint(derive(identity.mutationIds.toSorted())),
  );
export type Identity = z.infer<typeof identitySchema>;
