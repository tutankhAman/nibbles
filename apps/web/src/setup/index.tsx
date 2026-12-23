import { ProjectFields, ProjectReview, ProjectSummary } from "./projects";
import { useState, useEffect, useRef, type ReactNode } from "react";
import { History, ArrowLeft, CircleAlert } from "lucide-react";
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
  rerun?: string;
  onArchive?: () => void;
  onProjectStarted?: (id: string) => void;
  projectApi?: import("./project").ProjectApi;
  notice?: ReactNode;
  help?: CheckId;
  accountBusy?: boolean;
  checkoutBusy?: boolean;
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
    "Choose an account that can read your repository.",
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
  const [project, setProject] = useState<import("./project").Project>();
  const [presets, setPresets] = useState(false);
  const scoped =
    project && draft.selection?.id === project.id ? project : undefined;
  const picker = props.projectApi && !presets && step === "repository";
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
    if (next.step === "github") {
      setProject(undefined);
      setPresets(false);
      next = { ...next, selection: undefined };
    }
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
    if (presets && step === "repository") {
      setPresets(false);
      return;
    }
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
            <p>
              {picker
                ? "Paste a GitHub link or choose a JavaScript or TypeScript repository."
                : stepDetails[step][1]}
            </p>
          </div>
          {props.notice}
          {step === "github" && <Account state={props} advance={advance} />}
          {picker && props.projectApi ? (
            <ProjectFields
              state={props}
              api={props.projectApi}
              initial={project}
              initialUrl={draft.repository}
              initialFile={draft.selection?.file}
              onAgent={() => {
                setProject(undefined);
                setPresets(true);
                onChange({
                  ...draft,
                  selection: undefined,
                  repository: undefined,
                });
              }}
              onDiscovered={(name) =>
                onChange({ ...draft, repository: name, selection: undefined })
              }
              onContinue={(selected, file) => {
                setProject(selected);
                navigate({
                  ...draft,
                  step: "checks",
                  editing: false,

                  repository: selected.name,
                  selection: { id: selected.id, file },
                });
              }}
            />
          ) : (
            step === "repository" && (
              <Repository state={props} advance={advance} />
            )
          )}
          {scoped && step === "checks" && (
            <ProjectSummary
              project={scoped}
              file={draft.selection?.file ?? null}
              baseline={props.checks.baseline?.baseline}
            />
          )}
          {step === "checks" && <Checks state={props} advance={advance} />}
          {step === "review" && scoped && props.projectApi ? (
            <ProjectReview
              preset={draft.preset}
              onStarted={props.onProjectStarted}
              api={props.projectApi}
              project={scoped}
              file={draft.selection?.file ?? null}
              baseline={props.checks.baseline?.baseline}
            />
          ) : (
            step === "review" && (
              <Review
                state={props}
                edit={(target) =>
                  navigate({ ...draft, step: target, editing: true })
                }
              />
            )
          )}
          {props.onArchive && (step === "github" || step === "repository") && (
            <button
              type="button"
              className="setup-archive"
              onClick={props.onArchive}
            >
              <History size={17} />
              Review last archived result
            </button>
          )}
        </div>
      </main>
    </div>
  );
}
