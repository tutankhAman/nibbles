import type { SetupProps } from "../setup";
import { CheckList } from "../setup/readiness";
import { PresetFields } from "../setup/selection";
type SettingsProps = {
  configuration?: React.ReactNode;
  state: SetupProps;
  saving: "idle" | "saving" | "saved" | "failed";
  onLogout: () => void;
  onSetup: () => void;
  onConfigure: () => void;
  onRecheck: () => void;
};

export function Settings({
  configuration,
  state,
  saving,
  onLogout,
  onSetup,
  onConfigure,
  onRecheck,
}: SettingsProps) {
  const login = state.account?.login;
  const saveStatus = {
    idle: "",
    saving: "Saving defaults…",
    saved: "Defaults saved.",
    failed: "Could not save defaults.",
  }[saving];

  return (
    <div className="connect-settings">
      <header className="connect-settings-header">
        <h1>Settings</h1>
        <button type="button" onClick={onLogout}>
          Sign out
        </button>
      </header>
      {configuration}
      <div className="connect-settings-grid">
        <section aria-labelledby="connect-identity">
          <h2 id="connect-identity">GitHub identity</h2>
          {state.notice}
          <p>
            {login ? `Signed in as @${login}` : "No GitHub account detected"}
          </p>
          {state.account && !state.account.canList && (
            <p role="alert">This account cannot list repositories.</p>
          )}
          <p>
            Run <code>{login ? "gh auth switch" : "gh auth login"}</code> in
            your terminal, then check your account.
          </p>
          <div className="connect-settings-actions">
            <button type="button" onClick={() => state.onAccount("connect")}>
              Check account
            </button>
            <button
              type="button"
              disabled={saving === "failed" || saving === "saving"}
              onClick={onSetup}
            >
              Open setup
            </button>
          </div>
        </section>
        <section aria-labelledby="connect-defaults">
          <div className="connect-settings-card">
            <h2 id="connect-defaults">Run defaults</h2>
            {state.draft.repository && (
              <p>{state.draft.repository} · Whole repository by default</p>
            )}
            <PresetFields
              state={state}
              repositoryScope={!!configuration || !!state.draft.repository}
            />
            <p>Local results only · UTC · No pull requests</p>
            <p>
              Changes apply to future runs. A short queue can finish well before
              its time limit.
            </p>
            <div className="connect-settings-actions">
              <p role="status">{saveStatus}</p>
              {saving === "failed" && (
                <button
                  type="button"
                  onClick={() => state.onSave(state.draft, "dashboard")}
                >
                  Retry save
                </button>
              )}
            </div>
            <button
              type="button"
              className="connect-primary"
              disabled={saving === "failed" || saving === "saving"}
              onClick={onConfigure}
            >
              Configure run
            </button>
          </div>
        </section>
      </div>
      {!configuration && (
        <section aria-labelledby="connect-providers">
          <div className="connect-settings-header">
            <h2 id="connect-providers">Provider checks</h2>
            <button type="button" onClick={onRecheck}>
              Recheck providers
            </button>
          </div>
          <CheckList state={state} providersOnly={!!state.draft.repository} />
        </section>
      )}
    </div>
  );
}
