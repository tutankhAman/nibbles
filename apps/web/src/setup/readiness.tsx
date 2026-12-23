import {
  ArrowRight,
  Check,
  Circle,
  CircleAlert,
  LoaderCircle,
  Pencil,
  ShieldCheck,
} from "lucide-react";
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
  omega: "Omega workflow",
  tirion: "Tirion",
  baseline: "Baseline tests",
  github: "GitHub PR permission",
  sonar: "SonarQube project",
};

const guidance: Record<CheckId, string> = {
  runner:
    "Start the local runner with bun run nibbles runner in your configured terminal.",
  omega:
    "Check the runner’s Omega configuration and restart it when idle. This check sends no model prompt.",
  tirion:
    "Run tirion auth status chatgpt in your terminal and check the configured build model.",
  baseline:
    "Check Docker, the prepared checkout and the pinned main revision. Retry the full Vitest baseline in UTC.",
  github:
    "Use gh auth switch in your terminal. Confirm push access to the personal fork, then retry.",
  sonar:
    "Check that SonarQube analyzed the current main revision for both functions.",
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
  const configured = !!state.onboarding?.profiles.length;
  const name = id === "tirion" && configured ? "AI provider" : checkNames[id];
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
        {id === "omega" && (
          <p className="setup-note">
            Offline agent handoff and checkpoint check. No paid request.
          </p>
        )}
        {id === "tirion" && (
          <p className="setup-note">
            {configured
              ? "Checks that the runner can access each agent’s saved model."
              : "CLI sign-in and model settings. Test generation starts only for eligible survivors."}
          </p>
        )}
        {state.checks[id]?.reason && (
          <p className="setup-note">{state.checks[id]?.reason}</p>
        )}
        {state.help === id && status === "failed" && (
          <p className="setup-note" role="status">
            {id === "tirion" && configured
              ? "Step 2 tests the connection from the dashboard. This check runs in the background runner and sends no model request."
              : state.draft.selection && id === "baseline"
                ? "Check Docker, public npm dependencies and the selected tests. Return to Repository to refresh an expired checkout."
                : state.draft.selection && id === "github"
                  ? "Check GitHub CLI access and write permissions for this repository."
                  : state.draft.selection && id === "sonar"
                    ? "Check the public SonarCloud project and analysis for this commit."
                    : guidance[id]}
          </p>
        )}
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

export function CheckList({
  state,
  providersOnly = false,
}: Pick<StepProps, "state"> & { providersOnly?: boolean }) {
  return (
    <>
      <ul className="setup-check-list">
        {checkIds
          .filter(
            (id) =>
              !providersOnly ||
              id === "runner" ||
              id === "omega" ||
              id === "tirion",
          )
          .map((id) => (
            <CheckRow key={id} id={id} state={state} />
          ))}
      </ul>
      <p className="setup-note">
        These checks use no model requests.{" "}
        {providersOnly
          ? "Open setup to check the repository, permissions and test suite."
          : state.draft.selection
            ? "The selected tests run in Docker in UTC."
            : "The full Vitest suite runs in Docker in UTC."}
      </p>
    </>
  );
}

export function Checks({ state, advance }: StepProps) {
  const ready = checksReady(state);
  const needed = checkIds.filter((id) => required(id, state.draft));
  const remaining = needed.filter((id) => checkStatus(state, id) !== "passed");
  return (
    <section className="setup-checks" aria-label="Setup checks">
      <div className="setup-progress" aria-live="polite">
        <p>
          {needed.length - remaining.length} of {needed.length} required checks
          passed
        </p>
        <progress
          aria-label="Required checks"
          value={needed.length - remaining.length}
          max={needed.length}
        />
      </div>
      <CheckList state={state} />
      <button
        type="button"
        className="setup-primary"
        disabled={!ready || !state.connected}
        onClick={() => advance(state.draft)}
      >
        Continue <ArrowRight aria-hidden="true" size={17} />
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
                <Pencil aria-hidden="true" size={14} /> Edit
              </button>
            </dd>
          </div>
        ))}
      </dl>
      <div className="setup-assurance">
        <ShieldCheck aria-hidden="true" size={19} />
        <p>
          Keep this machine awake. The run stops when the scope or a limit is
          reached. No remote writes or pull requests.
        </p>
      </div>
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
