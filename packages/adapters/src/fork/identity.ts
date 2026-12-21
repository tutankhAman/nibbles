import { z } from "zod";
import {
  type Base,
  baseSchema,
  fingerprint,
  hash,
  target,
} from "../../../contracts/src/identity";

export { headSchema } from "../../../contracts/src/identity";
export const branchSchema = z.string().regex(/^nibbles\/[a-f0-9]{64}$/);
const mutations = z
  .array(hash)
  .min(1)
  .max(32)
  .refine((values) => new Set(values).size === values.length);

export function publication(ids: string[], base: Base = target.baseSha) {
  return derive(mutations.parse(ids).sort(), baseSchema.parse(base));
}
function derive(mutationIds: string[], base: Base) {
  const source = { repoId: target.repoId, base, mutationIds };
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
    base: baseSchema,
    mutationIds: mutations,
    key: hash,
    branch: branchSchema,
    marker: z.string().max(100),
  })
  .refine(
    (identity) =>
      fingerprint(identity) ===
      fingerprint(derive(identity.mutationIds.toSorted(), identity.base)),
  );
export type Identity = z.infer<typeof identitySchema>;
