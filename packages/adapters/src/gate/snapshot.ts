import { z } from "zod";
import { parseAppend, target } from "../../../contracts/src";
import { headSchema } from "../fork/identity";
import { positive, sha, type Expected } from "./models";

const ref = z.object({
  repo: z.object({ id: positive }),
  sha,
  ref: z.string(),
});
const linked = z.object({ number: positive, head: ref, base: ref });
const details = linked.extend({
  draft: z.boolean(),
  merged: z.boolean(),
  state: z.string(),
  body: z.string().nullable(),
  merge_commit_sha: sha.nullable(),
  changed_files: z.int().nonnegative(),
});

function matches({ number, head, base }: z.infer<typeof linked>, e: Expected) {
  return (
    number === e.pr &&
    head.repo.id === target.repoId &&
    base.repo.id === target.repoId &&
    head.ref === e.branch &&
    head.sha === e.head &&
    base.ref === target.branch &&
    base.sha === (e.base ?? target.baseSha)
  );
}
export const associations = z.array(linked);
export function association(rows: z.infer<typeof associations>, e: Expected) {
  return rows.length === 1 && matches(rows[0], e);
}

export function snapshot(raw: unknown, e: Expected) {
  const pr = details.parse(raw);
  if (
    !matches(pr, e) ||
    !pr.draft ||
    pr.merged ||
    pr.state !== "open" ||
    pr.changed_files !== 1
  )
    return;
  const markers = pr.body
    ?.split(/\r?\n/)
    .filter((line) => line.includes("<!-- nibbles:"));
  if (markers?.length === 1 && markers[0] === e.marker)
    return pr.merge_commit_sha;
}

const file = z.object({
  filename: z.string(),
  status: z.string(),
  additions: positive,
  deletions: z.int().nonnegative(),
  patch: z.string(),
});
export function addedLines(raw: unknown, { paths: [path] }: Expected) {
  const rows = z.array(file).parse(raw);
  const f = rows[0];
  if (
    rows.length !== 1 ||
    f.filename !== path ||
    f.status !== "modified" ||
    f.deletions
  )
    return;
  const diff = `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n${f.patch.trimEnd()}\n`;
  const hunk = parseAppend(diff, path);
  if (!hunk || hunk.block.split("\n").length - 1 !== f.additions) return;
  const first = hunk.newLine + hunk.context.length;
  return { first, last: first + f.additions - 1 };
}

export function mappedMerge(raw: unknown, merge: string, e: Expected) {
  const commit = z
    .object({ sha, parents: z.array(z.object({ sha })) })
    .parse(raw);
  return (
    commit.sha === merge &&
    merge !== e.head &&
    headSchema.safeParse(merge).success &&
    commit.parents.length === 2 &&
    commit.parents[0].sha === (e.base ?? target.baseSha) &&
    commit.parents[1].sha === e.head
  );
}
