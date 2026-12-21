import { useEffect, useRef, type ReactNode } from "react";
import { ArrowLeft, CircleAlert } from "lucide-react";
import { SetupProgress, steps } from "./progress";
import { Horizon } from "./horizon";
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

const stepDetails = {
  github: [
    "Choose a GitHub account",
    "Use the account that has access to your fork.",
  ],
  repository: [
    "Configure your run",
    "Choose what to test and how long to run.",
  ],
  checks: [
    "Check your setup",
    "We’ll check your tools and run the original test suite.",
  ],
  review: ["Review your run", "Check the scope and limits before you start."],
} as const;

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
      <aside className="setup-sidebar">
        <Brand />
        <SetupProgress
          step={step}
          onReturn={(target) =>
            navigate({ ...draft, step: target, editing: false })
          }
        />
        <Horizon />
      </aside>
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
        <div className="setup-form" key={step}>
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
              {stepDetails[step][0]}
            </h1>
            <p>{stepDetails[step][1]}</p>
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
