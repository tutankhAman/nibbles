import { providerReady } from "../../../packages/setup/src/ready";
import type {
  SetupInfo,
  SetupCommand,
} from "../../../packages/setup/src/types";
import { z } from "zod";
import {
  checkIds,
  presetFor,
  type CheckId,
  type SetupDraft,
} from "../src/setup/model";
import { problem, launchKey } from "../src/launch/model";
import {
  planSchema,
  trialPlan,
  type Plan,
} from "../../../packages/contracts/src";
import { RunnerError } from "../../runner/src/rpc";
import { draftSchema } from "./draft";

type Account = { login: string; canList: boolean };

import type { ProjectApi, ProjectResponse } from "../src/setup/project";
type Dependencies = {
  project?: ProjectApi;
  profiles?: {
    read: () => SetupInfo;
    execute: (
      command: SetupCommand,
      signal: AbortSignal,
      active: () => boolean,
    ) => Promise<SetupInfo>;
    ready: (
      revision: string,
      signal: AbortSignal,
    ) => Promise<boolean | "unsupported" | "unavailable"> | boolean;
  };
  probes: {
    checkout: () => boolean;
    account: (signal: AbortSignal) => Promise<Account | null>;
    check: (
      id: CheckId,
      names: string[],
      login: string | null,
      signal: AbortSignal,
    ) => Promise<boolean>;
  };
  load: () => SetupDraft | null;
  save: (draft: SetupDraft) => SetupDraft;
  now?: () => number;
};

export type SetupReply =
  | SetupInfo
  | ProjectResponse
  | {
      draft: SetupDraft | null;
      checkout: boolean;
      account: Account | null;
      onboarding?: SetupInfo;
    }
  | { account: Account | null; checkout: boolean }
  | { draft: SetupDraft }
  | {
      passed: boolean;
      baseline?: import("../src/setup/project").TrialResult;
      reason?: string;
    }
  | { key: string; status: "passed" }
  | { key: string; status: "failed"; reason: CheckId };

const requestSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("progress"),
    job: z.uuid(),
  }),
  z.strictObject({
    action: z.literal("discover"),
    job: z.uuid().optional(),
    url: z.string().min(1).max(500),
  }),
  z.strictObject({
    action: z.literal("runs"),
  }),
  z.strictObject({
    action: z.literal("failures"),
    id: z.uuid(),
    index: z.int().nonnegative(),
  }),
  z.strictObject({ action: z.literal("run"), id: z.uuid() }),
  z.strictObject({ action: z.literal("stop"), id: z.uuid() }),
  z.strictObject({
    action: z.literal("launch"),
    preset: z.enum(["trial", "shift"]),
    job: z.uuid().optional(),
    id: z.uuid(),
    file: z.string().min(1).max(1024).nullable(),
  }),
  z.strictObject({ action: z.literal("repositories") }),
  z.strictObject({ action: z.literal("load") }),
  z.strictObject({ action: z.literal("account") }),
  z.strictObject({ action: z.literal("save"), draft: draftSchema }),
  z.strictObject({
    action: z.literal("check"),
    id: z.enum(checkIds),
    draft: draftSchema.extend({
      selection: z
        .strictObject({
          id: z.uuid(),
          revision: z.uuid().optional(),
          file: z.string().min(1).max(1024).nullable(),
        })
        .optional(),
    }),
  }),
  z.strictObject({ action: z.literal("preflight"), settings: z.unknown() }),
]);

function invalid(): never {
  throw new RunnerError("invalid");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null)
  );
}

function browserPlan(settings: unknown): Plan {
  if (!isRecord(settings) || "version" in settings || "target" in settings)
    invalid();
  const result = planSchema.safeParse({
    ...settings,
    version: 1,
    target: trialPlan("isWithinInterval").target,
  });
  if (!result.success) invalid();
  const plan = result.data;
  if (problem(plan) !== null || plan.regionalModules !== undefined) invalid();
  if (plan.timezones.length !== 1 || plan.timezones[0] !== "UTC") invalid();
  return plan;
}

function requiredChecks(plan: Plan): CheckId[] {
  const ids: CheckId[] = ["runner", "omega", "tirion", "baseline"];
  if (plan.mode === "shift") ids.push("sonar");
  return ids;
}

export function setupService({
  project,
  profiles,
  probes,
  load,
  save,
  now = Date.now,
}: Dependencies) {
  let generation = 0;
  const passedChecks = new Set<CheckId>();
  const attempts = new Map<CheckId, symbol>();
  let scope = "",
    expires = 0;
  const scopeKey = (id: string, file: string | null, preset: string) =>
    JSON.stringify([id, file, preset, profiles?.read().revision]);
  let authorization: { key: string; at: number } | null = null;

  function plan(settings: unknown): Plan {
    const candidate = browserPlan(settings);
    if (!authorization) invalid();
    const age = now() - authorization.at;
    if (!Number.isFinite(age) || age < 0 || age >= 120_000) {
      authorization = null;
      invalid();
    }
    if (launchKey(candidate) !== authorization.key) invalid();
    return candidate;
  }

  async function request(
    body: unknown,
    signal: AbortSignal,
    active: () => boolean,
  ): Promise<SetupReply> {
    function guard(stamp?: number): void {
      if (
        signal.aborted ||
        !active() ||
        (stamp !== undefined && stamp !== generation)
      )
        invalid();
    }

    async function guarded<T>(
      work: () => Promise<T>,
      stamp?: number,
    ): Promise<T> {
      guard(stamp);
      const result = await work();
      guard(stamp);
      return result;
    }

    guard();
    if (isRecord(body) && body.action === "onboarding") {
      if (!profiles || typeof body.command !== "string") invalid();
      const { action: _, ...command } = body;
      // The shared service strictly validates each action before side effects.
      return guarded(() =>
        profiles.execute(command as SetupCommand, signal, active),
      );
    }
    if (isRecord(body) && body.action === "preflight") {
      generation++;
      authorization = null;
    }
    const parsed = requestSchema.safeParse(body);
    if (!parsed.success) invalid();
    const input = parsed.data;
    switch (input.action) {
      case "launch": {
        const authorized = () =>
          active() &&
          !signal.aborted &&
          scope === scopeKey(input.id, input.file, input.preset) &&
          now() < expires &&
          ["runner", "omega", "tirion", "baseline"].every((id) =>
            passedChecks.has(id as CheckId),
          );
        if (!project || !authorized())
          return {
            error: "Setup has changed or expired. Run the checks again.",
          };
        return guarded(() => project(input, signal, authorized));
      }
      case "failures":
      case "runs":
      case "run":
      case "stop":
      case "progress":
      case "discover":
      case "repositories":
        if (!project) invalid();
        return guarded(() => project(input, signal));
      case "load": {
        const draft = load();
        const checkout = probes.checkout();
        const account = draft
          ? await guarded(() => probes.account(signal))
          : null;
        guard();
        return {
          draft,
          checkout,
          account,
          ...(profiles ? { onboarding: profiles.read() } : {}),
        };
      }
      case "account": {
        const checkout = probes.checkout();
        const account = await guarded(() => probes.account(signal));
        guard();
        return { account, checkout };
      }
      case "save": {
        guard();
        return { draft: save(input.draft) };
      }
      case "check": {
        const { id, draft } = input;
        if (draft.selection) {
          if (!project) invalid();
          const selection = draft.selection;
          if (
            selection.revision &&
            profiles &&
            selection.revision !== profiles.read().revision
          )
            return {
              passed: false,
              reason:
                "Provider settings changed. Return to setup and review the selected models.",
            };
          const key = scopeKey(selection.id, selection.file, draft.preset);
          if (scope !== key || now() >= expires) {
            attempts.clear();
            scope = key;
            passedChecks.clear();
            expires = now() + 900000;
          }
          passedChecks.delete(id);
          const attempt = Symbol(id);
          attempts.set(id, attempt);
          const record = (passed: boolean) => {
            if (
              attempts.get(id) !== attempt ||
              scope !== key ||
              scopeKey(selection.id, selection.file, draft.preset) !== key ||
              now() >= expires
            )
              return { passed: false };
            if (passed) passedChecks.add(id);
            return { passed };
          };
          if (id === "tirion" && profiles) {
            const state = profiles.read();
            if (state.error || !state.legacy) {
              if (state.error || !providerReady(state))
                return {
                  ...record(false),
                  reason:
                    state.error ||
                    "Return to AI provider and test each assigned model.",
                };
              const readiness = await guarded(async () =>
                profiles.ready(state.revision, signal),
              );
              const result = record(readiness === true);
              if (result.passed) return result;
              const reason =
                readiness === "unsupported"
                  ? "Your provider passed its connection test. This runner doesn’t support provider checks. When idle, restart it with bun run nibbles runner, then retry."
                  : readiness === "unavailable"
                    ? "The runner didn’t respond. Check that it’s running, then retry."
                    : readiness === false
                      ? "The provider passed its test, but the runner isn’t ready. Check its access to the keychain or environment variable, then retry."
                      : "The check expired or settings changed. Retry verification.";
              return { ...result, reason };
            }
          }
          if (id === "runner" || id === "omega" || id === "tirion")
            return record(
              await guarded(() => probes.check(id, [], draft.login, signal)),
            );
          const response = await guarded(() =>
            project(
              id === "baseline"
                ? { action: "baseline", ...selection }
                : id === "github"
                  ? {
                      action: "permission",
                      id: selection.id,
                      login: draft.login,
                    }
                  : { action: "analysis", id: selection.id },
              signal,
            ),
          );
          if ("result" in response)
            return {
              ...record(response.result.clean),
              baseline: response.result,
            };
          if ("passed" in response) return response;
          return {
            passed: false,
            ...("error" in response ? { reason: response.error } : {}),
          };
        }
        const names = [...presetFor(draft).modules];
        const passed = await guarded(() =>
          probes.check(id, names, draft.login, signal),
        );
        guard();
        return { passed };
      }
      case "preflight": {
        const stamp = generation;
        const candidate = browserPlan(input.settings);
        const key = launchKey(candidate);
        for (const id of requiredChecks(candidate)) {
          const passed = await guarded(
            () => probes.check(id, [...candidate.modules], null, signal),
            stamp,
          );
          guard(stamp);
          if (!passed) return { key, status: "failed", reason: id };
        }
        const at = now();
        guard(stamp);
        if (!Number.isFinite(at)) invalid();
        authorization = { key, at };
        return { key, status: "passed" };
      }
    }
  }

  return { request, plan };
}
