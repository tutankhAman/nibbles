import { z } from "zod";
import { headSchema } from "../../../adapters/src/fork/identity";
import { proposalSchema, renderTest } from "../../../adapters/src/engineer";
import {
  baseSchema,
  digest,
  moduleName,
  parseAppend,
  timeZone,
} from "../../../contracts/src";
import { hash } from "../../../contracts/src/identity";
import { check, checkFormat, maxTests, unified } from "./candidate";

export const sha = z.string().regex(/^[a-f0-9]{40}$/);
const proof = z.strictObject({
  mutationId: hash,
  studyDigest: hash,
  proofDigest: hash,
  patchId: hash,
  testId: hash,
  proposal: proposalSchema,
  baselinePassed: z.int().positive(),
  cleanPassed: z.int().positive(),
  reruns: z.literal(2),
  changed: z.strictObject({ detail: z.string().max(256), reportDigest: hash }),
  qualityDigest: hash,
});
export type Summary = z.infer<typeof proof>;

const record = z.strictObject({
  version: z.literal(1),
  base: baseSchema,
  parent: sha,
  head: headSchema,
  module: moduleName,
  timezone: timeZone,
  path: z.string(),
  diff: z.string().max(32767),
  titles: z.array(z.string()).min(1).max(maxTests),
  mutationIds: z.array(hash).min(1).max(maxTests),
  beforeDigest: hash,
  afterDigest: hash,
  proofs: z.array(proof).min(1).max(maxTests),
});
export type Change = z.infer<typeof record>;

export function safeDetail(module: string, detail: string) {
  if (detail === "Added assertion failed") return true;
  const frame = /^src\/(\w+)\/test\.ts:[1-9]\d*:[1-9]\d* · (.+)$/.exec(detail);
  if (!frame || frame[1] !== module) return false;
  if (frame[2] === "Added assertion failed") return true;
  const parts = /^expected (\S+) to be (\S+)$/.exec(frame[2]);
  const scalar = /^(?:true|false|[+-]?\d{1,16}(?:\.\d{1,12})?)$/;
  return Boolean(parts && scalar.test(parts[1]) && scalar.test(parts[2]));
}
function renderedBlock({ module, proofs, titles, mutationIds }: Change) {
  const prefix = `import { expect, it } from "vitest";\nimport { ${module} } from "./index.ts";\n`;
  return proofs
    .map((p, i) => {
      check(
        p.mutationId === mutationIds[i] &&
          (!i || p.mutationId > mutationIds[i - 1]),
      );
      check(
        p.baselinePassed === proofs[0].baselinePassed &&
          p.cleanPassed === p.baselinePassed + proofs.length,
      );
      check(safeDetail(module, p.changed.detail));
      const { title, testSource } = renderTest(module, prefix, p.proposal);
      const block = testSource.slice(prefix.length);
      check(title === titles[i] && digest(block) === p.testId);
      return block;
    })
    .join("");
}
export const changeSchema = record.refine((change) => {
  try {
    const {
      base,
      parent,
      head,
      path,
      module,
      diff,
      proofs,
      titles,
      mutationIds,
    } = change;
    check(
      (parent === base || headSchema.safeParse(parent).success) &&
        head !== parent &&
        change.beforeDigest !== change.afterDigest,
    );
    check(path === `pkgs/core/src/${module}/test.ts`);
    check(
      titles.length === proofs.length &&
        mutationIds.length === proofs.length &&
        new Set(titles).size === titles.length,
    );
    const addition = parseAppend(diff, path);
    check(
      addition &&
        addition.oldLine > 0 &&
        unified(path, addition.oldLine, addition.block) === diff,
    );
    checkFormat("", renderedBlock(change), addition.block);
    return true;
  } catch {
    return false;
  }
}, "Invalid publication evidence");
