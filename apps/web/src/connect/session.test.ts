import { expect, test } from "bun:test";
import {
  checkIds,
  initialDraft,
  activeStep,
  checkKey,
  type CheckId,
  type SetupDraft,
} from "../setup/model";
import { setupSession, type SessionView } from "./session";
import type { ConnectApi } from "./api";

const account = { login: "fox", canList: true };
const checkout = true;
const draft: SetupDraft = { ...initialDraft, step: "review", login: "fox" };
const loaded = { account, checkout, draft };
const ok = { passed: true };
type Api = Pick<ConnectApi, "load" | "account" | "save" | "check">;

function fixture(
  overrides: Partial<Api> = {},
  mode: "launch" | "settings" | "setup" = "setup",
) {
  const views: SessionView[] = [];
  const calls: CheckId[] = [];
  const session = setupSession(
    {
      load: async () => loaded,
      account: async () => loaded,
      save: async (draft) => ({ draft }),
      check: async (id) => {
        calls.push(id);
        return ok;
      },
      ...overrides,
    },
    mode,
    (view) => views.push(view),
  );
  return { session, calls, views, view: () => views.at(-1)! };
}

test("restoring a review automatically rechecks current inputs. Opening the sheet alone skips setup checks", async () => {
  const { session, calls, view } = fixture();
  await session.load();
  await Promise.resolve();
  expect(calls).toEqual([...checkIds]);
  expect(activeStep(view())).toBe("review");
  session.dispose();
  const modal = fixture({}, "launch");
  await modal.session.load();
  expect(modal.calls).toEqual([]);
  expect(modal.view().draft).toEqual(draft);
  modal.session.dispose();
});
test("stale checks, duplicate run requests and rejected reads do not pass", async () => {
  const pending = Promise.withResolvers<{ passed: boolean }>();
  const signals: AbortSignal[] = [];
  const { session, view } = fixture({
    check: async (id, input, signal) => {
      if (id !== "baseline") return ok;
      signals.push(signal);
      if (input.module === draft.module) return pending.promise;
      throw Error("untrusted error");
    },
  });
  await session.load();
  session.check("baseline", checkKey("baseline", draft), "run");
  expect(signals).toHaveLength(1);
  const edit = { ...draft, module: "differenceInDays" } as const;
  session.change(edit);
  expect(signals[0].aborted).toBeTrue();
  pending.resolve(ok);
  await Promise.resolve();
  await Promise.resolve();
  expect(activeStep(view())).toBe("checks");
  expect(view().checks.baseline?.status).toBe("failed");
  expect(JSON.stringify(view())).not.toContain("untrusted");
  session.check("baseline", checkKey("baseline", edit), "fix");
  expect(view().help).toBe("baseline");
  session.check("baseline", checkKey("baseline", edit), "retry");
  expect(signals).toHaveLength(3);
  session.dispose();
});
test("a failure never marks a newer draft saved and retry persists the edited scope", async () => {
  const saves: SetupDraft[] = [];
  const first = Promise.withResolvers<{ draft: SetupDraft }>();
  const { session, view } = fixture({
    save: async (d) => {
      saves.push(d);
      if (saves.length === 1) return first.promise;
      if (saves.length === 2) throw Error("failure");
      return { draft: d };
    },
  });
  await session.load();
  const edit = { ...draft, step: "repository" } as const;
  const next = { ...edit, preset: "shift" } as const;
  session.change(edit);
  session.change(next);
  const waiting = session.save(next);
  await Promise.resolve();
  expect(saves).toEqual([edit]);
  first.resolve({ draft: edit });
  expect(await waiting).toBeFalse();
  expect(view().saving).toBe("failed");
  expect(view().draft).toEqual(next);
  expect(await session.save(next)).toBeTrue();
  expect(view().saving).toBe("saved");
  expect(saves).toEqual([edit, next, next]);
  session.dispose();
});
test("unmounted loads abort and account refresh keeps a new login unconfirmed", async () => {
  const pending = Promise.withResolvers<typeof loaded>();
  let discarded = false;
  const first = fixture({
    load: async (signal) => {
      signal.addEventListener("abort", () => {
        discarded = true;
      });
      return pending.promise;
    },
  });
  const load = first.session.load();
  first.session.dispose();
  const count = first.views.length;
  pending.resolve(loaded);
  await load;
  expect(discarded).toBeTrue();
  expect(first.views).toHaveLength(count);
  const { session, view } = fixture({
    account: async () => ({
      checkout,
      account: { login: "new", canList: true },
    }),
  });
  await session.load();
  await session.refresh();
  expect(view().draft.login).toBe("fox");
  expect(activeStep(view())).toBe("github");
  session.dispose();
});

test("fresh setup reads the signed-in account but waits for a choice before saving or checking", async () => {
  const saves: SetupDraft[] = [];
  const { session, view, calls } = fixture({
    load: async () => ({ account: null, checkout: true, draft: null }),
    save: async (d) => {
      saves.push(d);
      return { draft: d };
    },
  });
  await session.load();
  expect(view().account).toEqual(account);
  expect(activeStep(view())).toBe("github");
  expect(view().draft.login).toBeNull();
  expect(saves).toEqual([]);
  expect(calls).toEqual([]);
  session.dispose();
});

test("a failed account lookup in fresh setup stays retryable after a failed initial load", async () => {
  let load = 0,
    refresh = 0;
  const { session, view, calls } = fixture({
    load: async () => {
      if (++load === 1) throw Error("never echo");
      return { account: null, checkout: true, draft: null };
    },
    account: async () => {
      if (++refresh === 1) throw Error("never echo");
      return loaded;
    },
  });
  await session.load();
  expect(view().phase).toBe("error");
  await session.load();
  expect(view().connected).toBeTrue();
  expect(view().draft).toEqual(initialDraft);
  expect(calls).toHaveLength(0);
  expect(view().refreshing).toBe("failed");
  expect(JSON.stringify(view())).not.toContain("never echo");
  await session.refresh();
  expect(view().account).toEqual(account);
  expect(view().refreshing).toBe("idle");
  session.dispose();
});
test("provider settings recheck idle probes, skip overlapping requests and ignore obsolete input", async () => {
  const { session, calls, view } = fixture({}, "settings");
  await session.load();
  await Promise.resolve();
  session.recheck();
  session.recheck();
  expect(calls).toHaveLength(checkIds.length * 2);
  session.check("baseline", "wrong", "run");
  expect(calls).toHaveLength(checkIds.length * 2);
  await Promise.resolve();
  expect(view().checks.tirion?.status).toBe("passed");
  session.dispose();
  session.recheck();
  session.change(initialDraft);
  expect(await session.save(draft)).toBeFalse();
  expect(calls).toHaveLength(checkIds.length * 2);
});
test("disposing while saving aborts the active save and drops queued writes and notifications", async () => {
  const pending = Promise.withResolvers<{ draft: SetupDraft }>();
  const signals: AbortSignal[] = [];
  const { session, views } = fixture({
    save: async (_, signal) => {
      signals.push(signal);
      return pending.promise;
    },
  });
  await session.load();
  const first = session.save(draft);
  const second = session.save(initialDraft);
  await Promise.resolve();
  const count = views.length;
  session.dispose();
  pending.resolve({ draft });
  expect(await first).toBeFalse();
  expect(await second).toBeFalse();
  expect(signals).toHaveLength(1);
  expect(signals[0].aborted).toBeTrue();
  expect(views).toHaveLength(count);
});
test("settings read the active GitHub login even before setup and check it without saving a choice", async () => {
  const logins: (string | null)[] = [];
  const { session, view } = fixture(
    {
      load: async () => ({ checkout: true, draft: null, account: null }),
      check: async (id, value) => {
        if (id === "github") logins.push(value.login);
        return ok;
      },
    },
    "settings",
  );
  await session.load();
  await Promise.resolve();
  expect(view().account).toEqual(account);
  expect(view().draft.login).toBeNull();
  expect(logins.at(-1)).toBe(account.login);
  session.dispose();
});
