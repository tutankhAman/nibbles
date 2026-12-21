import { useEffect, useRef, type ReactNode } from "react";
import { ArrowLeft, Check, CircleAlert } from "lucide-react";
import { Brand } from "../shell";
import { Account, Repository } from "./selection";
import { Checks, Review } from "./readiness";
import {
  activeStep,
  checkKey,
  pendingChecks,
  type CheckId,
  type SetupDraft,
  type SetupState,
  type SetupStep,
} from "./model";

export * from "./model";

export type SetupProps = SetupState & {
  notice?: ReactNode;
  help?: CheckId;
  accountBusy?: boolean;
  onChange: (draft: SetupDraft) => void;
  onSave: (draft: SetupDraft, destination: "exit" | "dashboard") => void;
  onAccount: (action: "connect" | "switch") => void;
  onCheck: (id: CheckId, key: string, action: "run" | "fix" | "retry") => void;
  onReconnect: () => void;
  onLaunch: (draft: SetupDraft) => void;
};

const steps = ["github", "repository", "checks", "review"] as const;
const stepDetails = {
  github: [
    "GitHub",
    "Choose your account",
    "Choose a GitHub account",
    "Use an account that can list your repositories.",
  ],
  repository: [
    "Repository",
    "Set scope and limits",
    "Configure your run",
    "Choose a preset for the supported personal fork.",
  ],
  checks: [
    "Checks",
    "Verify the local setup",
    "Check your setup",
    "Pass all required checks before reviewing your run.",
  ],
  review: [
    "Review",
    "Confirm your run",
    "Review your run",
    "Confirm the scope, limits and permissions before starting.",
  ],
} as const;

function Navigation({ step }: { step: SetupStep }) {
  const current = steps.indexOf(step);
  return (
    <aside className="setup-sidebar">
      <Brand />
      <nav aria-label="Setup steps">
        <ol className="setup-steps">
          {steps.map((id, index) => (
            <li
              key={id}
              className="setup-step"
              aria-current={id === step ? "step" : undefined}
            >
              <span className="setup-step-number">
                {index < current ? (
                  <Check size={16} aria-hidden="true" />
                ) : (
                  index + 1
                )}
              </span>
              <div>
                <strong>{stepDetails[id][0]}</strong>
                <p>{stepDetails[id][1]}</p>
              </div>
            </li>
          ))}
        </ol>
      </nav>
    </aside>
  );
}

export type StepProps = {
  state: SetupProps;
  advance: (draft: SetupDraft) => void;
};

export function Setup(props: SetupProps) {
  const { draft, connected, onChange, onCheck, onSave, onReconnect } = props;
  const step = activeStep(props);
  const heading = useRef<HTMLHeadingElement>(null);
  const editingAccount =
    step === "github" &&
    draft.editing &&
    props.account?.canList &&
    props.account.login === draft.login;
  const previous: SetupStep | undefined = editingAccount
    ? "review"
    : steps[steps.indexOf(step) - 1];

  useEffect(() => {
    heading.current?.focus();
  }, [step]);

  function navigate(next: SetupDraft) {
    const target = activeStep({ ...props, draft: next });
    const nextDraft = {
      ...next,
      step: target,
      editing: target !== "review" && next.editing,
    };
    onChange(nextDraft);
    const nextState = { ...props, draft: nextDraft };
    for (const id of pendingChecks(nextState)) {
      onCheck(id, checkKey(id, nextDraft), "run");
    }
  }

  function advance(next: SetupDraft) {
    const target =
      next.editing || step === "checks"
        ? "review"
        : step === "github"
          ? "repository"
          : "checks";
    navigate({ ...next, step: target });
  }

  function back() {
    if (previous) navigate({ ...draft, step: previous });
  }

  return (
    <div className="setup">
      <Navigation step={step} />
      <main className="setup-main">
        <header className="setup-topbar">
          <button
            type="button"
            className="setup-exit"
            onClick={() => onSave(draft, "exit")}
          >
            Save and exit
          </button>
        </header>
        <div className="setup-form">
          {!connected && (
            <div className="setup-offline" role="status">
              <CircleAlert size={18} aria-hidden="true" />
              <span>You are offline. Reconnect to continue.</span>
              <button type="button" onClick={onReconnect}>
                Reconnect
              </button>
            </div>
          )}
          {previous && (
            <button type="button" className="setup-back" onClick={back}>
              <ArrowLeft size={16} aria-hidden="true" /> Back
            </button>
          )}
          <div className="setup-heading">
            <h1 ref={heading} tabIndex={-1}>
              {stepDetails[step][2]}
            </h1>
            <p>{stepDetails[step][3]}</p>
          </div>
          {props.notice}
          {step === "github" && <Account state={props} advance={advance} />}
          {step === "repository" && (
            <Repository state={props} advance={advance} />
          )}
          {step === "checks" && <Checks state={props} advance={advance} />}
          {step === "review" && (
            <Review
              state={props}
              edit={(target) =>
                navigate({ ...draft, step: target, editing: true })
              }
            />
          )}
        </div>
      </main>
    </div>
  );
}
