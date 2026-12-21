import { useState } from "react";
import { modules } from "./model";
import type { StepProps } from "./index";

export const repository = "tutankhAman/date-fns";

export function Account({ state, advance }: StepProps) {
  const { account, connected, draft, onAccount } = state;
  if (!account) {
    return (
      <button
        type="button"
        className="setup-primary"
        disabled={!connected}
        onClick={() => onAccount("connect")}
      >
        Connect GitHub
      </button>
    );
  }
  return (
    <section className="setup-account" aria-label="Detected GitHub account">
      <p>
        Signed in as <strong>@{account.login}</strong>
      </p>
      {!account.canList && (
        <p role="alert">
          This account cannot list repositories. Choose another account.
        </p>
      )}
      <div className="setup-actions">
        <button
          type="button"
          className="setup-primary"
          disabled={!connected || !account.canList || state.accountBusy}
          onClick={() => advance({ ...draft, login: account.login })}
        >
          Use this account
        </button>
        <button
          type="button"
          className="setup-secondary"
          disabled={!connected}
          onClick={() => onAccount("switch")}
        >
          Switch account
        </button>
      </div>
    </section>
  );
}

export function Repository({ state, advance }: StepProps) {
  const { draft, connected, checkout } = state;
  const [search, setSearch] = useState("");
  const matches = repository
    .toLowerCase()
    .includes(search.trim().toLowerCase());
  return (
    <section className="setup-repository" aria-label="Repository and scope">
      <label className="setup-field">
        Find a repository
        <input
          type="search"
          placeholder="Owner or repository name"
          autoComplete="off"
          value={search}
          onChange={(event) => setSearch(event.currentTarget.value)}
        />
      </label>
      <div className="setup-repository-result" aria-live="polite">
        {!matches ? (
          <p>No matching repository. Only {repository} is supported.</p>
        ) : (
          <>
            <strong>{repository}</strong>
            <p>
              Personal fork · Base branch <code>main</code>
            </p>
            {!checkout && (
              <p>
                The local checkout is unavailable. Restore the checkout to
                continue.
              </p>
            )}
          </>
        )}
      </div>
      <div className="setup-command">
        <strong>Test command</strong>
        <code>
          vitest run --reporter=json <span>--outputFile=report.json</span>
        </code>
        <p>The isolated runner supports only this command.</p>
      </div>
      <PresetFields state={state} />
      <p className="setup-note">UTC · Local results only · No pull requests</p>
      <button
        type="button"
        className="setup-primary"
        disabled={!connected || !checkout || !matches}
        onClick={() => advance(draft)}
      >
        Continue
      </button>
    </section>
  );
}

export function PresetFields({ state }: Pick<StepProps, "state">) {
  const { draft, onChange } = state;
  const trial = draft.preset === "trial";
  return (
    <>
      {" "}
      <fieldset className="setup-presets">
        <legend>Run preset</legend>
        <label className="setup-preset">
          <input
            type="radio"
            name="setup-preset"
            value="trial"
            checked={trial}
            onChange={() => onChange({ ...draft, preset: "trial" })}
          />
          Trial · 5 min
        </label>
        <label className="setup-preset">
          <input
            type="radio"
            name="setup-preset"
            value="shift"
            checked={!trial}
            onChange={() => onChange({ ...draft, preset: "shift" })}
          />
          Night shift · up to 6 hours
        </label>
      </fieldset>
      {trial ? (
        <label className="setup-field">
          Trial module
          <select
            value={draft.module}
            onChange={(event) => {
              const selected = modules.find(
                (name) => name === event.currentTarget.value,
              );
              if (selected) onChange({ ...draft, module: selected });
            }}
          >
            {modules.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <p>Modules · {modules.join(" and ")}</p>
      )}
    </>
  );
}
