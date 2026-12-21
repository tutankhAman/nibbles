import { Check, Circle, CircleAlert, LoaderCircle } from "lucide-react";
import type { SetupProps, StepProps } from "./index";
import {
  canLaunch,
  checkIds,
  checkKey,
  checksReady,
  checkStatus,
  presetFor,
  required,
  type CheckId,
  type SetupStep,
} from "./model";
import { repository } from "./selection";

const checkNames: Record<CheckId, string> = {
  runner: "Local runner",
  omega: "Omega model",
  tirion: "Tirion",
  baseline: "Baseline tests",
  github: "GitHub PR permission",
  sonar: "SonarQube project",
};

const statusIcons = {
  pending: Circle,
  running: LoaderCircle,
  failed: CircleAlert,
  passed: Check,
};

function CheckRow({ state, id }: { state: SetupProps; id: CheckId }) {
  const status = checkStatus(state, id);
  const Icon = statusIcons[status];
  const name = checkNames[id];
  const run = (action: "run" | "fix" | "retry") =>
    state.onCheck(id, checkKey(id, state.draft), action);
  return (
    <li className={`setup-check setup-check-${status}`}>
      <Icon size={18} aria-hidden="true" />
      <div className="setup-check-detail">
        <strong>{name}</strong>
        {!required(id, state.draft) && (
          <span className="setup-optional">Optional</span>
        )}
        <span className="setup-check-status">{status}</span>
      </div>
      {status === "pending" && (
        <button
          type="button"
          aria-label={`Run ${name}`}
          disabled={!state.connected}
          onClick={() => run("run")}
        >
          Run
        </button>
      )}
      {status === "failed" && (
        <div className="setup-check-actions">
          <button
            type="button"
            aria-label={`Fix ${name}`}
            disabled={!state.connected}
            onClick={() => run("fix")}
          >
            Fix
          </button>
          <button
            type="button"
            aria-label={`Retry ${name}`}
            disabled={!state.connected}
            onClick={() => run("retry")}
          >
            Retry
          </button>
        </div>
      )}
    </li>
  );
}

export function Checks({ state, advance }: StepProps) {
  const ready = checksReady(state);
  const needed = checkIds.filter((id) => required(id, state.draft));
  const remaining = needed.filter((id) => checkStatus(state, id) !== "passed");
  return (
    <section className="setup-checks" aria-label="Setup checks">
      <ul className="setup-check-list">
        {checkIds.map((id) => (
          <CheckRow key={id} id={id} state={state} />
        ))}
      </ul>
      <div className="setup-progress" aria-live="polite">
        <p>
          {needed.length - remaining.length} of {needed.length} required checks
          passed
        </p>
        {!ready && (
          <p>
            Still required · {remaining.map((id) => checkNames[id]).join(", ")}
          </p>
        )}
      </div>
      <button
        type="button"
        className="setup-primary"
        disabled={!ready || !state.connected}
        onClick={() => advance(state.draft)}
      >
        Continue
      </button>
    </section>
  );
}

export function Review({
  state,
  edit,
}: {
  state: SetupProps;
  edit: (step: SetupStep) => void;
}) {
  const { draft, onSave, onLaunch } = state;
  const preset = presetFor(draft);
  const trial = preset.mode === "trial";
  const duration = trial
    ? `${preset.durationSec / 60} minutes`
    : `${preset.durationSec / 3600} hours`;
  const rows = [
    ["Account", `@${draft.login}`, "github"],
    ["Repository", `${repository} · main · Local results only`, "repository"],
    [
      "Scope and limits",
      `${trial ? "Trial" : "Night shift"} · Up to ${duration} · ${preset.modules.join(", ")} · ${preset.timezones.join(", ")} · ${preset.requestLimit} requests + ${preset.tokenLimit.toLocaleString("en-US")} tokens`,
      "repository",
    ],
    ["Checks", "All required checks passed", "checks"],
  ] as const;
  return (
    <section className="setup-review" aria-label="Run summary">
      <dl className="setup-summary">
        {rows.map(([label, value, target]) => (
          <div className="setup-summary-row" key={label}>
            <dt>{label}</dt>
            <dd>
              <span>{value}</span>
              <button
                type="button"
                className="setup-edit"
                aria-label={`Edit ${label.toLowerCase()}`}
                onClick={() => edit(target)}
              >
                Edit
              </button>
            </dd>
          </div>
        ))}
      </dl>
      <p className="setup-note">
        Keep this machine awake. Work ends when the scope or a limit is reached.
        No remote writes or pull requests.
      </p>
      <div className="setup-actions">
        <button
          type="button"
          className="setup-primary"
          disabled={!canLaunch(state)}
          onClick={() => {
            if (canLaunch(state)) onLaunch(draft);
          }}
        >
          {trial ? "Run 5-minute trial" : "Start night shift"}
        </button>
        <button
          type="button"
          className="setup-secondary"
          onClick={() => onSave(draft, "dashboard")}
        >
          Save and go to dashboard
        </button>
      </div>
    </section>
  );
}
