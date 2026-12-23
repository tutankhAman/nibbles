import {
  GitBranch,
  GitFork,
  ArrowRight,
  Sun,
  Moon,
  Monitor,
  CircleCheck,
  ChevronsUpDown,
  Terminal,
  ChevronDown,
  KeyRound,
  ShieldCheck,
} from "lucide-react";
import type { StepProps } from "./index";
import { presetFor, modules } from "./model";

export const repository = "tutankhAman/date-fns";

export function Account({ state, advance }: StepProps) {
  const { account, accountBusy, connected, draft, onAccount } = state;
  const unavailable = !connected || !!accountBusy;

  return (
    <section className="setup-account">
      {account ? (
        <>
          <div className="setup-identity" aria-label="Detected GitHub account">
            <span aria-hidden="true">
              {account.login.slice(0, 1).toUpperCase()}
            </span>
            <div>
              <span>GitHub CLI</span>
              <strong>@{account.login}</strong>
            </div>
            {account.canList && (
              <span>
                <CircleCheck size={15} aria-hidden="true" /> Detected
              </span>
            )}
          </div>
          {!account.canList && (
            <div role="alert">
              <KeyRound size={18} aria-hidden="true" />
              This account can’t list repositories. Switch to an account with
              repository access.
            </div>
          )}
          <div className="setup-actions">
            <button
              type="button"
              className="setup-primary"
              disabled={unavailable || !account.canList}
              onClick={() => advance({ ...draft, login: account.login })}
            >
              Use this account <ArrowRight size={17} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="setup-secondary"
              disabled={unavailable}
              onClick={() => onAccount("switch")}
            >
              Switch account
            </button>
          </div>
        </>
      ) : (
        <div className="setup-actions">
          <button
            type="button"
            className="setup-primary"
            disabled={unavailable}
            onClick={() => onAccount("connect")}
          >
            <KeyRound size={17} aria-hidden="true" /> Connect GitHub
          </button>
        </div>
      )}
      <details className="setup-disclosure">
        <summary>
          <ShieldCheck size={16} aria-hidden="true" /> What can Nibbles access?
          <ChevronDown size={15} aria-hidden="true" />
        </summary>
        <p>
          Nibbles checks your GitHub CLI identity and repository access. The
          dashboard saves patches locally and never opens pull requests.
        </p>
      </details>
    </section>
  );
}

export function PresetFields({
  state,
  repositoryScope = false,
}: Pick<StepProps, "state"> & { repositoryScope?: boolean }) {
  const { draft, onChange } = state;
  const { requestLimit, tokenLimit } = presetFor(draft);
  const choices = [
    { value: "trial", label: "Trial", duration: "5 min", Icon: Sun },
    {
      value: "shift",
      label: "Night shift",
      duration: "Up to 6 hours",
      Icon: Moon,
    },
  ] as const;

  return (
    <>
      <fieldset className="setup-presets">
        <legend>Run preset</legend>
        <div className="setup-choice-grid">
          {choices.map(({ value, label, duration, Icon }) => {
            const checked = draft.preset === value;
            return (
              <label key={value} className="setup-preset">
                <span>
                  <Icon size={19} aria-hidden="true" />
                  <input
                    type="radio"
                    name="preset"
                    value={value}
                    checked={checked}
                    onChange={() => onChange({ ...draft, preset: value })}
                  />
                </span>
                <span>
                  <strong>{label}</strong>
                  <span>{duration}</span>
                </span>
              </label>
            );
          })}
        </div>
      </fieldset>
      {repositoryScope ? null : draft.preset === "trial" ? (
        <label className="setup-field">
          <span>Agent focus</span>
          <span className="setup-select">
            <select
              value={draft.module}
              onChange={(event) => {
                const module = modules.find(
                  (value) => value === event.currentTarget.value,
                );
                if (module !== undefined) onChange({ ...draft, module });
              }}
            >
              {modules.map((module) => (
                <option key={module} value={module}>
                  {module}
                </option>
              ))}
            </select>
            <ChevronsUpDown size={16} aria-hidden="true" />
          </span>
        </label>
      ) : (
        <p className="setup-note">
          <Monitor size={16} aria-hidden="true" /> {modules.join(" and ")}
        </p>
      )}
      <div role="status" className="setup-limits">
        <div>
          <span>{requestLimit} requests</span>
          <span aria-hidden="true">·</span>
          <span>{tokenLimit.toLocaleString("en-US")} tokens</span>
        </div>
        <div>
          <ShieldCheck size={15} aria-hidden="true" />{" "}
          {repositoryScope ? "Local report only" : "Local patches only"}{" "}
          <span aria-hidden="true">·</span> UTC
        </div>
      </div>
    </>
  );
}

export function Repository({ state, advance }: StepProps) {
  const { checkout, draft, connected, checkoutBusy, onReconnect } = state;

  return (
    <section className="setup-repository">
      <div className="setup-field">
        <strong>Supported repository</strong>
        <div className="setup-repository-card">
          <GitFork size={20} aria-hidden="true" />
          <div>
            <strong>{repository}</strong>
            <span>
              <GitBranch size={14} aria-hidden="true" /> main ·{" "}
              {checkout ? "Local checkout ready" : "Setup required"}
            </span>
          </div>
          {checkout && <CircleCheck size={18} aria-hidden="true" />}
        </div>
        <p className="setup-note">
          These agent presets use the pinned date-fns checkout.
        </p>
        {!checkout && (
          <div className="setup-prepare" id="checkout-help">
            <strong>Prepare the checkout to enable Continue</strong>
            <p>
              Start Docker, then run this command from the Nibbles project
              folder. It downloads the pinned source and installs dependencies.
            </p>
            <code>bun run nibbles prepare</code>
            <button
              type="button"
              className="setup-secondary"
              disabled={!connected || checkoutBusy}
              onClick={onReconnect}
            >
              {checkoutBusy ? "Checking…" : "Recheck checkout"}
            </button>
          </div>
        )}
      </div>
      <details className="setup-disclosure">
        <summary>
          <Terminal size={16} aria-hidden="true" /> Test command{" "}
          <span>Vitest</span>
          <ChevronDown size={15} aria-hidden="true" />
        </summary>
        <code>vitest run --reporter=json --outputFile=report.json</code>
      </details>
      <PresetFields state={state} />
      <div className="setup-actions">
        <button
          type="button"
          className="setup-primary"
          disabled={!connected || !checkout || checkoutBusy}
          aria-describedby={!checkout ? "checkout-help" : undefined}
          onClick={() => advance(draft)}
        >
          Continue <ArrowRight size={17} aria-hidden="true" />
        </button>
      </div>
    </section>
  );
}
