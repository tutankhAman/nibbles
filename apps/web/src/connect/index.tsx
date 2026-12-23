import { useEffect, useRef, useState } from "react";
import { Setup, type SetupProps, activeStep } from "../setup";
import { setupSession, type SessionView } from "./session";
import { GuidedSetup, Configuration } from "./guided";
import { Settings } from "./settings";
import { ConfirmLaunch } from "./modal";
import type { ConnectProps } from "./api";
import "../setup/setup.css";
import "../launch/launch.css";
import "./connect.css";

export type { ConnectProps, ConnectApi } from "./api";

type Session = ReturnType<typeof setupSession>;
type Screen = { session: Session; view: SessionView };

function Feedback({
  mode,
  retry,
  onClose,
}: {
  mode: ConnectProps["mode"];
  retry?: () => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    const trigger = document.activeElement;
    element.showModal();
    return () => {
      element.close();
      if (trigger instanceof HTMLElement && trigger.isConnected)
        trigger.focus();
    };
  }, []);
  const body = (
    <>
      {retry ? (
        <>
          <p role="alert">
            Couldn’t read setup. Check the dashboard connection and try again.
          </p>
          <button type="button" onClick={retry}>
            Retry
          </button>
        </>
      ) : (
        <p role="status">Loading your saved settings…</p>
      )}
      <button type="button" onClick={onClose}>
        Close
      </button>
    </>
  );
  return mode === "launch" ? (
    <dialog
      aria-label="Configure run"
      ref={dialog}
      className="connect-feedback"
      onCancel={onClose}
    >
      {body}
    </dialog>
  ) : (
    <section aria-label="Setup status" className="connect-feedback">
      {body}
    </section>
  );
}

function Page({
  onProjectStarted,
  defaultPreset,
  onArchive,
  rerun,
  startAtGitHub,
  mode,
  api,
  onClose,
  onStarted,
  onLogout,
  onSetup,
  onConfigure,
}: ConnectProps) {
  const [screen, setScreen] = useState<Screen>();
  const [confirm, setConfirm] = useState(false);
  const [switching, setSwitching] = useState(false);
  useEffect(() => {
    const session = setupSession(
      api,
      mode,
      (view) => setScreen({ session, view }),
      startAtGitHub,
      defaultPreset,
      rerun,
    );
    queueMicrotask(() => void session.load());
    return session.dispose;
  }, [mode, api, startAtGitHub, defaultPreset, rerun]);

  if (!screen || screen.view.phase !== "ready")
    return (
      <Feedback
        mode={mode}
        retry={screen?.view.phase === "error" ? screen.session.load : undefined}
        onClose={onClose}
      />
    );
  const { session, view } = screen;
  const { draft, refreshing, saving } = view;
  if (mode === "launch")
    return (
      <ConfirmLaunch
        api={api}
        draft={draft}
        onClose={onClose}
        onStarted={onStarted}
      />
    );

  function refresh() {
    setSwitching(false);
    void session.refresh();
  }
  const accountStep =
    mode === "setup" &&
    (!view.onboarding || draft.step === "github") &&
    activeStep(view) === "github";
  const repositoryStep = mode === "setup" && activeStep(view) === "repository";
  const notice = (
    <div className="connect-notice" aria-live="polite">
      {mode === "setup" && saving === "saving" && <p>Saving progress…</p>}
      {mode === "setup" && saving === "failed" && (
        <>
          <p role="alert">
            Couldn’t save your changes. Check the dashboard connection.
          </p>
          <button type="button" onClick={() => void session.save(draft)}>
            Retry save
          </button>
        </>
      )}
      {refreshing === "running" && !repositoryStep && (
        <p>Reading your GitHub account…</p>
      )}
      {refreshing === "failed" && (
        <p role="alert">
          Couldn’t refresh setup. Check the dashboard connection and retry.
        </p>
      )}
      {accountStep && (switching || !view.account) && (
        <p>
          Run <code>{switching ? "gh auth switch" : "gh auth login"}</code> in
          your terminal. Then check your account here.
        </p>
      )}
      {mode === "setup" &&
        (switching ||
          (refreshing === "failed" && (!repositoryStep || view.checkout))) && (
          <button
            type="button"
            disabled={refreshing === "running"}
            onClick={refresh}
          >
            {accountStep ? "Check account" : "Check checkout"}
          </button>
        )}
    </div>
  );

  const state: SetupProps = {
    onProjectStarted,
    projectApi: api.project,
    onArchive,
    rerun,
    ...view,
    notice,
    checkoutBusy: refreshing === "running",
    accountBusy: switching || refreshing !== "idle",
    onCheck: session.check,
    onChange: (next) => {
      setSwitching(false);
      session.change(next);
    },
    onReconnect: refresh,
    onAccount: (action) => {
      if (action === "switch") setSwitching(true);
      else refresh();
    },
    onSave: async (next) => {
      if ((await session.save(next)) && mode === "setup") onClose();
    },
    onLaunch: async (next) => {
      if (await session.save(next)) setConfirm(true);
    },
  };
  const guided =
    view.onboarding && api.onboarding
      ? { initial: view.onboarding, api: api.onboarding }
      : undefined;
  if (mode === "settings")
    return (
      <Settings
        configuration={guided ? <Configuration {...guided} /> : undefined}
        state={state}
        saving={saving}
        onLogout={onLogout}
        onSetup={onSetup}
        onConfigure={onConfigure}
        onRecheck={session.recheck}
      />
    );
  return (
    <>
      {guided && api.project ? (
        <GuidedSetup
          {...guided}
          state={state}
          onLegacy={() =>
            session.change({
              ...draft,
              step: "github",
              selection: undefined,
              repository: undefined,
            })
          }
        />
      ) : (
        <Setup {...state} />
      )}
      {confirm && (
        <ConfirmLaunch
          api={api}
          draft={draft}
          onClose={() => setConfirm(false)}
          onStarted={onStarted}
        />
      )}
    </>
  );
}

export function Connect(props: ConnectProps) {
  return <Page key={props.mode} {...props} />;
}
