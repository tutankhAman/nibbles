import {
  initialDraft,
  checkKey,
  checkIds,
  checkStatus,
  pendingChecks,
  type SetupDraft,
  type SetupState,
  type CheckId,
} from "../setup/model";
import { serial } from "./queue";
import type { ConnectApi } from "./api";

type Api = Pick<ConnectApi, "load" | "account" | "check" | "save">;
export type SessionView = SetupState & {
  phase: "loading" | "ready" | "error";
  saving: "idle" | "saving" | "saved" | "failed";
  refreshing: "idle" | "running" | "failed";
  help?: CheckId;
};
export function setupSession(
  api: Api,
  mode: "setup" | "settings" | "launch",
  publish: (view: SessionView) => void,
  startAtGitHub = false,
  defaultPreset?: SetupDraft["preset"],
  rerun?: string,
) {
  let view: SessionView = {
    draft: initialDraft,
    account: null,
    checkout: false,
    connected: false,
    checks: {},
    phase: "loading",
    saving: "idle",
    refreshing: "idle",
  };
  let disposed = false,
    revision = 0;
  let loading: AbortController | undefined,
    refreshing: AbortController | undefined;
  const lifetime = new AbortController();
  const running = new Map<CheckId, AbortController>();
  let pending: { draft: SetupDraft; promise: Promise<boolean> } | undefined;

  function update(patch: Partial<SessionView>) {
    if (disposed) return;
    view = { ...view, ...patch };
    publish(view);
  }

  async function check(
    id: CheckId,
    key: string,
    action: "run" | "fix" | "retry",
  ) {
    if (disposed || mode === "launch" || key !== checkKey(id, view.draft))
      return;
    if (action === "fix") return update({ help: id });
    if (action === "run" && checkStatus(view, id) === "running") return;
    running.get(id)?.abort();
    const controller = new AbortController();
    running.set(id, controller);
    const draft =
      id === "github" && mode === "settings"
        ? { ...view.draft, login: view.account?.login ?? null }
        : view.draft;
    update({
      help: undefined,
      checks: { ...view.checks, [id]: { key, status: "running" } },
    });
    let passed = false,
      baseline,
      reason;
    try {
      ({ passed, baseline, reason } = await api.check(
        id,
        draft,
        controller.signal,
      ));
    } catch {
      if (controller.signal.aborted) return;
    }
    if (
      disposed ||
      running.get(id) !== controller ||
      key !== checkKey(id, view.draft)
    )
      return;
    running.delete(id);
    update({
      checks: {
        ...view.checks,
        [id]: { key, baseline, reason, status: passed ? "passed" : "failed" },
      },
    });
  }

  function apply(draft: SetupDraft, patch: Partial<SessionView> = {}) {
    const checks = { ...view.checks };
    for (const id of checkIds) {
      if (checks[id]?.key === checkKey(id, draft)) continue;
      running.get(id)?.abort();
      running.delete(id);
      delete checks[id];
    }
    update({ ...patch, draft, checks, help: undefined });
    if (disposed || mode === "launch") return;
    const ids =
      mode === "settings"
        ? view.onboarding
          ? []
          : settingsChecks(draft)
        : pendingChecks(view);
    for (const id of ids) {
      if (!view.checks[id]) void check(id, checkKey(id, draft), "run");
    }
  }

  async function load() {
    if (disposed) return;
    loading?.abort();
    refreshing?.abort();
    const controller = new AbortController();
    loading = controller;
    const version = ++revision;
    pending = undefined;
    update({ phase: "loading", refreshing: "idle", saving: "idle" });
    try {
      const { account, checkout, draft, onboarding } = await api.load(
        controller.signal,
      );
      if (controller.signal.aborted || version !== revision) return;
      const seed: SetupDraft = rerun
        ? {
            ...initialDraft,
            preset: "shift",
            repository: rerun,
            login: draft?.login ?? null,
            step: "repository",
          }
        : defaultPreset
          ? { ...initialDraft, preset: defaultPreset }
          : initialDraft;
      if (onboarding && mode !== "launch") {
        const current = rerun ? seed : (draft ?? seed);
        // Checkouts are scoped to the dashboard session. Rediscover them
        // instead of restoring a previous verification or launch approval.
        update({
          draft: {
            ...current,
            step: "repository",
            editing: false,
            login: account?.login ?? null,
            repository: rerun?.startsWith("local-run:")
              ? undefined
              : (rerun ?? onboarding.repository ?? current.repository),
            preset: defaultPreset ?? current.preset,
          },
          checkout,
          account,
          connected: true,
          phase: "ready",
          onboarding,
        });
        if (!account && !draft) await refresh();
        return;
      }
      if (mode !== "launch" && !draft && !account) {
        update({
          draft: seed,
          checkout,
          account,
          connected: true,
          phase: "ready",
        });
        await refresh();
        if (view.refreshing === "failed") apply(view.draft);
        return;
      }
      apply(
        rerun
          ? seed
          : startAtGitHub
            ? {
                ...(draft ?? initialDraft),
                preset: defaultPreset ?? draft?.preset ?? "trial",
                step: "github",
                editing: false,
              }
            : (draft ?? initialDraft),
        {
          account,
          checkout,
          connected: true,
          phase: "ready",
        },
      );
    } catch {
      if (!controller.signal.aborted && version === revision)
        update({ phase: "error" });
    }
  }

  async function refresh() {
    if (disposed) return;
    refreshing?.abort();
    const controller = new AbortController();
    refreshing = controller;
    update({ refreshing: "running" });
    try {
      const { account, checkout } = await api.account(controller.signal);
      if (!controller.signal.aborted) {
        running.get("github")?.abort();
        running.delete("github");
        const { github, ...checks } = view.checks;
        update({
          account,
          checkout,
          checks,
          connected: true,
          refreshing: "idle",
        });
        apply(view.draft);
      }
    } catch {
      if (!controller.signal.aborted) update({ refreshing: "failed" });
    }
  }

  const enqueue = serial(
    async ({
      draft,
      version,
    }: {
      draft: SetupDraft;
      version: number;
    }): Promise<boolean> => {
      if (disposed) return false;
      try {
        // Checkouts are ephemeral. Re-discover the selected repository on resume.
        const { selection, ...stored } = draft;
        await api.save(
          selection
            ? {
                ...stored,
                step: draft.step === "github" ? "github" : "repository",
                editing: false,
              }
            : stored,
          lifetime.signal,
        );
        if (disposed || version !== revision) return false;
        update({ saving: "saved" });
        return true;
      } catch {
        if (version === revision) update({ saving: "failed" });
        return false;
      } finally {
        if (version === revision) pending = undefined;
      }
    },
  );

  function save(draft: SetupDraft): Promise<boolean> {
    if (disposed) return Promise.resolve(false);
    if (pending?.draft === draft) return pending.promise;
    const promise = enqueue({ draft, version: ++revision });
    pending = { draft, promise };
    update({ saving: "saving" });
    return promise;
  }

  function change(draft: SetupDraft) {
    if (disposed) return;
    apply(draft);
    void save(draft);
  }

  function dispose() {
    disposed = true;
    loading?.abort();
    refreshing?.abort();
    lifetime.abort();
    for (const controller of running.values()) controller.abort();
    running.clear();
    pending = undefined;
  }

  function settingsChecks(draft: SetupDraft) {
    return draft.repository
      ? checkIds.filter(
          (id) => id === "runner" || id === "omega" || id === "tirion",
        )
      : checkIds;
  }
  function recheck() {
    if (disposed || mode !== "settings") return;
    for (const id of settingsChecks(view.draft)) {
      if (checkStatus(view, id) !== "running")
        void check(id, checkKey(id, view.draft), "retry");
    }
  }
  return { load, refresh, change, save, check, recheck, dispose };
}
