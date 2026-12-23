import { useEffect, useEffectEvent, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  CircleAlert,
  History,
  LoaderCircle,
  RotateCw,
} from "lucide-react";
import type {
  Onboarding,
  SetupInfo,
} from "../../../../packages/setup/src/types";
import { Brand } from "../shell";
import { Setup, type SetupProps } from "../setup";
import { ProgressRail } from "../setup/progress";
import {
  ProjectFields,
  ProjectSummary,
  ProjectReview,
} from "../setup/projects";
import type { Project } from "../setup/project";
import { Checks } from "../setup/readiness";
import { Providers, ProviderSummary } from "./providers";
import { providerReady } from "../../../../packages/setup/src/ready";
import { useOnboarding, type SetupControl } from "./onboarding";
import "./guided.css";

const steps = [
  {
    label: "Environment",
    caption: "Check local tools",
    heading: "Check your environment",
    hint: "Check what’s installed before your first run. You can explore reports without connecting a provider.",
  },
  {
    label: "AI provider",
    caption: "Choose your model",
    heading: "Configure your AI provider",
    hint: "One model can plan, investigate and write regression tests. You can assign different models later.",
  },
  {
    label: "Repository",
    caption: "Choose what to test",
    heading: "Configure your run",
    hint: "Paste a GitHub link or enter the absolute path to a local JavaScript or TypeScript repository.",
  },
  {
    label: "Verification",
    caption: "Run the six checks",
    heading: "Check your setup",
    hint: "Verify your agents and run the original tests in Docker before making a model request.",
  },
  {
    label: "First run",
    caption: "Review scope and limits",
    heading: "Review your run",
    hint: "Keep this machine awake while the shift runs. You can follow its progress in the dashboard.",
  },
];
const pending = {
  doctor: "Checking your environment…",
  prepare: "Downloading the test image from Docker…",
  startRunner: "Starting the local runner…",
  test: "Testing model connection…",
  save: "Saving provider…",
  remove: "Removing provider…",
  use: "Changing default provider…",
  assign: "Updating agent assignments…",
  advance: "Saving progress…",
  read: "Loading setup…",
};
function Feedback({ control }: { control: SetupControl }) {
  return (
    <>
      {control.busy && (
        <p className="provider-status" role="status">
          <LoaderCircle size={16} aria-hidden="true" />
          {pending[control.busy]}
        </p>
      )}
      {control.error && (
        <p className="provider-error" role="alert">
          {control.error}
        </p>
      )}
    </>
  );
}
function RunnerNotice() {
  return (
    <p className="setup-note">
      Starting the local runner can resume unfinished shifts and paid model
      requests. New runs start only after review.
    </p>
  );
}
function Environment({ control }: { control: SetupControl }) {
  const { info, run, busy } = control;
  const check = useEffectEvent(() => void run({ command: "doctor" }));
  useEffect(() => {
    check();
  }, []);
  const rows = info.diagnostics;
  return (
    <div className="provider-stack">
      {rows && (
        <div className="provider-card">
          <strong>
            {rows.filter((d) => d.ok).length} of {rows.length} ready
          </strong>
          <ul className="environment-list">
            {rows.map((row) => (
              <li key={row.name} data-ok={row.ok}>
                {row.ok ? (
                  <CheckCircle2 size={17} aria-label="Ready" />
                ) : (
                  <CircleAlert size={17} aria-label="Needs attention" />
                )}
                <div>
                  <div className="provider-row">
                    <strong>{row.name}</strong>
                    <span>{row.detail}</span>
                  </div>
                  {row.fix && <p className="setup-note">{row.fix}</p>}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="setup-actions">
        <button
          type="button"
          disabled={!!busy}
          className="setup-secondary"
          onClick={() => void run({ command: "doctor" })}
        >
          <RotateCw size={15} /> Run checks again
        </button>
        <button
          type="button"
          disabled={!!busy}
          className="setup-secondary"
          onClick={() => void run({ command: "prepare" })}
        >
          Download Docker image
        </button>
      </div>
    </div>
  );
}
type Controls = { initial: SetupInfo; api: Onboarding };
export function Configuration({ initial, api }: Controls) {
  const control = useOnboarding(initial, api);
  return (
    <div className="connect-settings-grid">
      <section>
        <h2>AI providers</h2>
        <Providers control={control} />
        <Feedback control={control} />
      </section>
      <section>
        <h2>Environment</h2>
        <Environment control={control} />
        <RunnerNotice />
        <button
          disabled={!providerReady(control.info) || !!control.busy}
          onClick={() => void control.run({ command: "startRunner" })}
        >
          Start local runner
        </button>
      </section>
    </div>
  );
}

function initialStep(info: SetupInfo, rerun?: string) {
  if (rerun) return providerReady(info) ? 3 : 2;
  if (info.step === 1) return 1;
  if (info.step === 2 || !providerReady(info)) return 2;
  return 3;
}

export function GuidedSetup({
  initial,
  api,
  state,
  onLegacy,
}: Controls & { state: SetupProps; onLegacy: () => void }) {
  const control = useOnboarding(initial, api);
  const { info, busy, run } = control;
  const { draft, onChange, onSave, onArchive, projectApi, rerun } = state;
  const [step, setStep] = useState(() => initialStep(initial, rerun));
  const [project, setProject] = useState<Project>();
  const [file, setFile] = useState<string | null>(null);
  const [legacy, setLegacy] = useState(false);
  const ref = useRef<HTMLHeadingElement>(null);
  const current = steps[step - 1]!;
  useEffect(() => {
    ref.current?.focus();
  }, [step]);
  if (legacy)
    return <Setup {...state} projectApi={undefined} onboarding={undefined} />;
  async function go(next: number, selected = project, scope = file) {
    if (busy) return;
    const repository =
      selected?.localPath ?? selected?.name ?? draft.repository;
    if (
      !(await run({
        command: "advance",
        step: next,
        ...(repository ? { repository } : {}),
      }))
    )
      return;
    if (next <= 3) {
      // Returning to setup invalidates the old verification and any in-flight checks.
      onChange({ ...draft, step: "repository", selection: undefined });
    } else if (selected) {
      onChange({
        ...draft,
        repository,
        step: next === 4 ? "checks" : "review",
        selection: { id: selected.id, file: scope, revision: info.revision },
        login: state.account?.login ?? null,
      });
    }
    setStep(next);
  }
  async function exit(destination: "dashboard" | "exit") {
    const saved = await run({
      command: "advance",
      step: destination === "dashboard" ? 6 : step,
      ...(draft.repository ? { repository: draft.repository } : {}),
    });
    if (saved) onSave(draft, destination);
  }
  async function start() {
    if (!runner?.ok && !(await run({ command: "startRunner" }))) return;
    await go(3);
  }
  const ready = providerReady(info);
  const runner = info.diagnostics?.find((row) => row.name === "Runner");
  const verifiedState = { ...state, onboarding: info };
  const restore = initial.step === 4 || initial.step === 5;
  return (
    <div className="setup guided-setup">
      <aside className="setup-sidebar">
        <Brand />
        <ProgressRail
          items={steps}
          current={step - 1}
          onReturn={(index) => void go(index + 1)}
        />
      </aside>
      <main className="setup-main">
        <header className="setup-topbar">
          <button
            type="button"
            className="setup-exit"
            disabled={!!busy}
            onClick={() => void exit("exit")}
          >
            Save and exit
          </button>
        </header>
        <div className="setup-form" key={step}>
          {step > 1 && (
            <button
              type="button"
              disabled={!!busy}
              className="setup-back"
              onClick={() => void go(step - 1)}
            >
              <ArrowLeft size={16} /> Back
            </button>
          )}
          <div className="setup-heading">
            <h1 ref={ref} tabIndex={-1}>
              {current.heading}
            </h1>
            <p>{current.hint}</p>
          </div>
          <div className="provider-stack">
            {state.notice}
            {step === 1 && (
              <>
                <Environment control={control} />
                <div className="setup-actions">
                  <button
                    disabled={!!busy}
                    className="setup-primary"
                    onClick={() => void go(2)}
                  >
                    Continue <ArrowRight size={17} />
                  </button>
                  <button
                    disabled={!!busy}
                    onClick={() => void exit("dashboard")}
                  >
                    Explore dashboard
                  </button>
                </div>
              </>
            )}
            {step === 2 && (
              <Providers control={control}>
                {ready && !runner?.ok && <RunnerNotice />}
                <button
                  className="setup-primary"
                  disabled={!ready || !!busy}
                  onClick={() => void start()}
                >
                  {runner?.ok ? "Continue" : "Start runner and continue"}
                  <ArrowRight size={17} />
                </button>
              </Providers>
            )}
            {step === 3 && projectApi && (
              <>
                {restore && !project && draft.repository && (
                  <p className="setup-note">
                    Your repository was saved. Set it up again to verify a fresh
                    checkout before launching.
                  </p>
                )}
                <div className="provider-row provider-account">
                  <span>
                    {state.account
                      ? "GitHub · @" + state.account.login
                      : "GitHub is optional for local runs. Use gh auth login for private repositories."}
                  </span>
                  <button
                    disabled={state.accountBusy}
                    onClick={() => state.onAccount("connect")}
                  >
                    Check account
                  </button>
                </div>
                <ProjectFields
                  state={verifiedState}
                  api={projectApi}
                  initial={project}
                  initialUrl={draft.repository}
                  initialFile={file}
                  onDiscovered={(repository) => {
                    if (project) {
                      setProject(undefined);
                      setFile(null);
                    }
                    onChange({ ...draft, repository, selection: undefined });
                  }}
                  onAgent={() => {
                    onLegacy();
                    setLegacy(true);
                  }}
                  onContinue={(selected, scope) => {
                    setProject(selected);
                    setFile(scope);
                    void go(4, selected, scope);
                  }}
                />
              </>
            )}
            {step === 4 && project && (
              <>
                <ProjectSummary
                  project={project}
                  file={file}
                  baseline={state.checks.baseline?.baseline}
                />
                <Checks state={verifiedState} advance={() => void go(5)} />
                {state.checks.runner?.status === "failed" && (
                  <>
                    <RunnerNotice />
                    <button
                      disabled={!!busy}
                      className="setup-secondary"
                      onClick={async () => {
                        if (await run({ command: "startRunner" }))
                          state.onCheck(
                            "runner",
                            state.checks.runner!.key,
                            "retry",
                          );
                      }}
                    >
                      Start runner and retry
                    </button>
                  </>
                )}
              </>
            )}
            {step === 5 && project && projectApi && (
              <>
                <ProjectReview
                  project={project}
                  file={file}
                  baseline={state.checks.baseline?.baseline}
                  preset={draft.preset}
                  api={projectApi}
                  providerSummary={
                    info.profiles.length ? (
                      <ProviderSummary info={info} />
                    ) : undefined
                  }
                  onStarted={async (id) => {
                    await run({
                      command: "advance",
                      step: 6,
                      repository: project.localPath ?? project.name,
                    });
                    state.onProjectStarted?.(id);
                  }}
                />
                <button
                  className="setup-secondary"
                  disabled={!!busy}
                  onClick={() => void exit("dashboard")}
                >
                  Go to dashboard
                </button>
              </>
            )}
            <Feedback control={control} />
          </div>
          {onArchive && step < 4 && (
            <button type="button" className="setup-archive" onClick={onArchive}>
              <History size={17} /> Review last archived result
            </button>
          )}
        </div>
      </main>
    </div>
  );
}
