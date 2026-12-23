import { randomUUID } from "node:crypto";
import { lstatSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  guard,
  location,
  persist,
  privateDirectory,
  privateFile,
  readPrivate,
  syncDirectory,
} from "../../../packages/storage/src/owner";
import { modules, type SetupDraft } from "../src/setup/model";

export const loginSchema = z
  .string()
  .max(39)
  .regex(/^[A-Za-z0-9-]+$/)
  .refine(
    (login) =>
      !login.startsWith("-") && !login.endsWith("-") && !login.includes("--"),
  );

export const draftSchema = z.strictObject({
  repository: z
    .string()
    .max(500)
    .regex(/^(?:[a-z0-9-]+\/[a-z0-9._-]+|\/[^\p{Cc}\p{Cf}]+)$/iu)
    .optional(),
  step: z.enum(["github", "repository", "checks", "review"]),
  login: loginSchema.nullable(),
  preset: z.enum(["trial", "shift"]),
  module: z.enum(modules),
  editing: z.boolean(),
});

function draftPath(path: string) {
  const home = location(path);
  privateDirectory(home);
  return { home, file: join(home, "dashboard-draft.json") };
}

export function loadDraft(path: string): SetupDraft | null {
  return guard("Invalid dashboard draft", () => {
    const { file } = draftPath(path);
    if (!lstatSync(file, { throwIfNoEntry: false })) return null;
    return draftSchema.parse(JSON.parse(readPrivate(file, 1024)));
  });
}

export function saveDraft(path: string, input: unknown): SetupDraft {
  return guard("Cannot save dashboard draft", () => {
    const draft = draftSchema.parse(input);
    const { home, file } = draftPath(path);
    const stage = join(home, ".draft-" + randomUUID());
    persist(stage, JSON.stringify(draft));
    try {
      if (lstatSync(file, { throwIfNoEntry: false })) privateFile(file);
      renameSync(stage, file);
    } catch (error) {
      rmSync(stage);
      throw error;
    }
    syncDirectory(home);
    return draft;
  });
}
