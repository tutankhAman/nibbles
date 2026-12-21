import { z } from "zod";
import { forkBase, target } from "../../../contracts/src";
import type { ForkApi, Reader } from "./transport";

export const owner = z.object({
  login: z.literal(target.owner),
  id: z.literal(132681496),
});
const repository = z.object({
  id: z.literal(target.repoId),
  owner,
  name: z.literal(target.repo),
  fork: z.literal(true),
  parent: z.object({ full_name: z.literal("date-fns/date-fns") }),
  default_branch: z.literal(target.branch),
  private: z.literal(false),
  archived: z.literal(false),
  disabled: z.literal(false),
  permissions: z.object({ push: z.literal(true) }),
});
const branch = z.object({
  name: z.literal(target.branch),
  protected: z.literal(true),
  commit: z.object({ sha: z.literal(forkBase) }),
});
const disabled = z.object({ enabled: z.literal(false) });
const protection = z.object({
  enforce_admins: z.object({ enabled: z.literal(true) }),
  allow_force_pushes: disabled,
  allow_deletions: disabled,
  required_status_checks: z.object({
    strict: z.literal(true),
    checks: z
      .array(z.object({ context: z.string(), app_id: z.int() }))
      .length(2)
      .refine(
        (checks) =>
          checks.some((c) => c.context === "tests" && c.app_id === 15368) &&
          checks.some(
            (c) =>
              c.context === "SonarCloud Code Analysis" && c.app_id === 12526,
          ),
      ),
  }),
});

function unavailable(): never {
  throw Error("Fork access unavailable");
}

export class ForkBaseError extends Error {
  constructor() {
    super("Fork base changed or unprotected");
  }
}

export async function checkBase(read: Reader) {
  const result = await read("branches/main").catch(unavailable);
  if (!branch.safeParse(result).success) throw new ForkBaseError();
}
export async function checkFork({
  viewer,
  github,
}: Pick<ForkApi, "viewer" | "github">) {
  const [user, repo] = await Promise.all([viewer(), github("")]).catch(
    unavailable,
  );
  if (!owner.safeParse(user).success || !repository.safeParse(repo).success)
    throw Error("Fork identity or permissions changed");
  await checkBase(github);
  const rules = await github("branches/main/protection").catch(unavailable);
  if (!protection.safeParse(rules).success)
    throw Error("Fork protection changed");
}
