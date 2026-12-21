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

type Dependencies = {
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
  | { draft: SetupDraft | null; checkout: boolean; account: Account | null }
  | { account: Account | null; checkout: boolean }
  | { draft: SetupDraft }
  | { passed: boolean }
  | { key: string; status: "passed" }
  | { key: string; status: "failed"; reason: CheckId };

const requestSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("load") }),
  z.strictObject({ action: z.literal("account") }),
  z.strictObject({ action: z.literal("save"), draft: draftSchema }),
  z.strictObject({
    action: z.literal("check"),
    id: z.enum(checkIds),
    draft: draftSchema,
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
  probes,
  load,
  save,
  now = Date.now,
}: Dependencies) {
  let generation = 0;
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
    if (isRecord(body) && body.action === "preflight") {
      generation++;
      authorization = null;
    }
    const parsed = requestSchema.safeParse(body);
    if (!parsed.success) invalid();
    const input = parsed.data;
    switch (input.action) {
      case "load": {
        const draft = load();
        const checkout = probes.checkout();
        const account = draft
          ? await guarded(() => probes.account(signal))
          : null;
        guard();
        return { draft, checkout, account };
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
