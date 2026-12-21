import { z } from "zod";
import { baseSchema, target } from "../../../contracts/src";
import { owner } from "./access";
import {
  branchSchema,
  headSchema,
  identitySchema,
  type Identity,
} from "./identity";
import type { Reader } from "./transport";

const repo = z.object({ id: z.literal(target.repoId) });
const refsSchema = z
  .array(
    z.object({
      ref: z.string(),
      object: z.object({ type: z.literal("commit"), sha: headSchema }),
    }),
  )
  .max(1);
const pullsSchema = z
  .array(
    z.object({
      number: z.int().positive(),
      user: owner,
      state: z.enum(["open", "closed"]),
      draft: z.boolean(),
      merged_at: z.iso.datetime().nullable(),
      body: z.string().max(65536),
      head: z.object({ ref: branchSchema, sha: headSchema, repo }),
      base: z.object({
        ref: z.literal(target.branch),
        sha: baseSchema,
        repo,
      }),
    }),
  )
  .max(1);
export type Observation =
  | { state: "absent" | "conflict" }
  | { state: "branch"; head: string }
  | {
      state: "draft" | "human" | "merged" | "closed";
      head: string;
      pr: number;
    };

function interpret(id: Identity, refs: unknown, pulls: unknown): Observation {
  const branch = refsSchema.parse(refs)[0],
    pr = pullsSchema.parse(pulls)[0];
  if (branch && branch.ref !== "refs/heads/" + id.branch)
    return { state: "conflict" };
  if (!pr)
    return branch
      ? { state: "branch", head: branch.object.sha }
      : { state: "absent" };
  if (
    pr.base.sha !== id.base ||
    pr.head.ref !== id.branch ||
    pr.body.split("<!-- nibbles:").length !== 2 ||
    !pr.body.split(/\r?\n/).includes(id.marker)
  )
    return { state: "conflict" };
  const link = { head: pr.head.sha, pr: pr.number };
  if (pr.state === "closed")
    return { ...link, state: pr.merged_at ? "merged" : "closed" };
  if (pr.merged_at || branch?.object.sha !== link.head)
    return { state: "conflict" };
  return { ...link, state: pr.draft ? "draft" : "human" };
}

export async function observe(
  read: Reader,
  identity: Identity,
): Promise<Observation> {
  const parsed = identitySchema.safeParse(identity);
  if (!parsed.success) throw Error("Invalid publication");
  const id = parsed.data;
  const head = encodeURIComponent(target.owner + ":" + id.branch);
  const [refs, pulls] = await Promise.all([
    read("git/matching-refs/heads/" + id.branch),
    read("pulls?state=all&head=" + head + "&per_page=100"),
  ]).catch(() => {
    throw Error("Fork observation unavailable");
  });
  try {
    return interpret(id, refs, pulls);
  } catch {
    return { state: "conflict" };
  }
}
