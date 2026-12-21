import { z } from "zod";
import { forkBase } from "../../../contracts/src";
import { execute, type Execute, type Installation } from "../host";
import { forkRepository } from "../host/cache";
import { origin } from "../host/git";
import { identitySchema, headSchema, type Identity } from "./identity";
import { forkEnv } from "./transport";

const operation = z
  .strictObject({
    identity: identitySchema.refine((id) => id.base === forkBase),
    head: headSchema,
    parent: z.union([z.literal(forkBase), headSchema]),
  })
  .refine((op) => op.head !== op.parent);

// The caller verifies the complete commit and persists its intent before granting this capability.
export async function pushTestCommit(
  install: Installation,
  input: { identity: Identity; head: string; parent: string },
  { signal, exec = execute }: { signal?: AbortSignal; exec?: Execute },
) {
  const parsed = operation.safeParse(input);
  if (!parsed.success) throw Error("Invalid publication");
  const { identity, head, parent } = parsed.data;
  const repo = forkRepository(install);
  const ref = "refs/heads/" + identity.branch;
  const expected = parent === identity.base ? "" : parent;
  const argv = [
    "git",
    "--git-dir",
    repo.gitDir,
    "-c",
    "core.hooksPath=/dev/null",
    "-c",
    "http.followRedirects=false",
    "-c",
    "credential.helper=",
    "-c",
    "credential.https://github.com.helper=!gh auth git-credential",
    "push",
    "--porcelain",
    "--no-follow-tags",
    "--recurse-submodules=no",
    "--force-with-lease=" + ref + ":" + expected,
    origin,
    head + ":" + ref,
  ];
  const env = {
    ...forkEnv(),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_ALLOW_PROTOCOL: "https",
    GIT_NO_LAZY_FETCH: "1",
  };
  try {
    signal?.throwIfAborted();
    const result = await exec({
      argv,
      env,
      cwd: repo.root,
      signal,
      timeoutMs: 45000,
      maxBytes: 256 * 1024,
    });
    if (result.code === 0 && !signal?.aborted) return;
  } catch {
    // A process failure may arrive after the server accepted the commit.
  }
  throw Error("Push unconfirmed");
}
