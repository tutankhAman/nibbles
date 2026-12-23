import { useEffectEvent, useEffect, useRef, useState } from "react";
import {
  githubName,
  suggested,
  type Project,
  type ProjectApi,
  type ProjectRequest,
  type TrialResult,
} from "./project";

import { Circle, Check, CircleAlert, LoaderCircle } from "lucide-react";
import { PresetFields } from "./selection";
import type { SetupProps } from "./index";
import {
  setupStages,
  projectLimits,
  type ProjectPreset,
  type Stage,
} from "./project";

function Checklist({
  stages,
  stage,
  failed,
  complete,
}: {
  stages: readonly Stage[];
  stage: Stage;
  failed: boolean;
  complete?: boolean;
}) {
  const current = complete ? stages.length : stages.indexOf(stage);
  return (
    <ul className="setup-check-list" aria-live="polite">
      {stages.map((name, i) => {
        const status =
          i < current
            ? "passed"
            : i > current
              ? "pending"
              : failed
                ? "failed"
                : "running";
        const Icon = {
          passed: Check,
          running: LoaderCircle,
          pending: Circle,
          failed: CircleAlert,
        }[status];
        return (
          <li key={name} className={"setup-check setup-check-" + status}>
            <Icon size={18} aria-hidden="true" />
            <div className="setup-check-detail">
              <strong>{name}</strong>
              <span className="setup-check-status">{status}</span>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

type Scope = { project: Project; file: string | null; baseline?: TrialResult };
export function ProjectSummary({ project, file, baseline }: Scope) {
  return (
    <div className="project-summary">
      <strong>
        {project.name} · {project.sha.slice(0, 8)}
      </strong>
      <div>
        {project.language} · {project.framework} · {project.manager}
      </div>
      <div>
        {file ?? "Whole repository"} · {file ? 1 : project.tests.length} test
        files · {project.sources} source files
      </div>
      {baseline && (
        <div role="status">
          {baseline.suites} of {file ? 1 : project.tests.length} test files ran
          · {baseline.passed} passed · {baseline.failed} failed ·{" "}
          {baseline.skipped} skipped
        </div>
      )}
    </div>
  );
}
function useProjectRequest(
  api: ProjectApi,
  initial?: Project,
  initialUrl?: string,
  initialFile?: string | null,
) {
  const [stage, setStage] = useState<Stage>("Repository access");
  const [url, setUrl] = useState(
    initial?.localPath ?? initial?.name ?? initialUrl ?? "",
  );
  const [repos, setRepos] = useState<string[]>([]);
  const [project, setProject] = useState<Project | undefined>(initial);
  const [file, setFile] = useState(initialFile ?? "");

  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  function reset(value: string) {
    setUrl(value);
    setProject(undefined);

    setFile("");
    setError("");
  }
  async function request(input: ProjectRequest) {
    pending.current?.abort();
    const job = new AbortController();
    pending.current = job;
    setError("");
    if (input.action === "discover") {
      reset(input.url);

      setStage("Repository access");
    }

    setBusy(
      input.action === "discover"
        ? "Checking out the repository and finding tests…"
        : "Loading repositories…",
    );
    const token = crypto.randomUUID();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function poll() {
      if (pending.current !== job || job.signal.aborted) return;
      try {
        const update = await api(
          { action: "progress", job: token },
          job.signal,
        );
        if (
          pending.current === job &&
          !job.signal.aborted &&
          "stage" in update &&
          update.stage
        )
          setStage(update.stage);
      } catch {
        /* The original request reports any terminal error. */
      }
      if (pending.current === job && !job.signal.aborted)
        timer = setTimeout(poll, 350);
    }
    if (input.action === "discover") {
      input = { ...input, job: token };
      timer = setTimeout(poll, 250);
    }
    try {
      const data = await api(input, job.signal);
      if (job.signal.aborted) return;
      if ("error" in data) {
        if (data.stage) setStage(data.stage);
        setError(data.error);
      } else if ("repositories" in data) {
        setRepos(data.repositories);
        if (!data.repositories.length)
          setError("No repositories found. Paste a GitHub link to continue.");
      } else if ("project" in data) {
        if (data.project.localPath) setUrl(data.project.localPath);
        setProject(data.project);
      }
    } catch {
      if (!job.signal.aborted)
        setError("Couldn’t reach the dashboard. Reconnect and retry.");
    } finally {
      clearTimeout(timer);
      if (pending.current === job) {
        pending.current = null;
        setBusy("");
      }
    }
  }
  const inspect = (url: string) => void request({ action: "discover", url });

  function cancel() {
    pending.current?.abort();
    setBusy("");
  }
  return {
    stage,
    url,
    repos,
    project,
    file,
    setFile,
    error,
    busy,
    reset,
    request,
    inspect,
    cancel,
  };
}
export function ProjectFields({
  state,
  api,
  initial,
  initialUrl,
  initialFile,
  onAgent,
  onDiscovered,
  onContinue,
}: {
  state: SetupProps;
  api: ProjectApi;
  initial?: Project;
  initialUrl?: string;
  initialFile?: string | null;
  onAgent: () => void;
  onDiscovered: (name: string) => void;
  onContinue: (p: Project, file: string | null) => void;
}) {
  const {
    stage,
    url,
    repos,
    project,
    file,
    setFile,
    error,
    busy,
    reset,
    request,
    inspect,
    cancel,
  } = useProjectRequest(api, initial, initialUrl, initialFile);
  const invalidUrl =
    !!error &&
    stage === "Repository access" &&
    !githubName(url) &&
    error.startsWith("Paste a GitHub");
  const rerun = state.rerun;
  const discoverAgain = useEffectEvent(inspect);
  useEffect(() => {
    if (
      rerun &&
      !initial &&
      (initialUrl === rerun || (!initialUrl && rerun.startsWith("local-run:")))
    )
      discoverAgain(
        rerun.startsWith("local-run:") || rerun.startsWith("/")
          ? rerun
          : "https://github.com/" + rerun,
      );
  }, [rerun, initial, initialUrl]);
  useEffect(() => {
    const reference = project?.localPath ?? project?.name;
    if (reference && reference !== initialUrl) onDiscovered(reference);
  }, [project, initialUrl, onDiscovered]);
  return (
    <section className="project-picker">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          inspect(url);
        }}
      >
        <label className="setup-field">
          {state.onboarding
            ? "Repository URL or local path"
            : "GitHub repository"}
          <input
            aria-invalid={invalidUrl || undefined}
            aria-describedby={invalidUrl ? "repository-error" : undefined}
            value={url}
            placeholder={
              state.onboarding
                ? "owner/repository or /path/to/repository"
                : "https://github.com/owner/repository"
            }
            disabled={!!busy}
            onChange={(e) => reset(e.target.value)}
            onPaste={(e) => {
              const value = e.clipboardData.getData("text").trim();
              if (value) {
                e.preventDefault();
                inspect(value);
              }
            }}
          />
        </label>
        <div className="project-buttons">
          <button
            className="setup-secondary"
            type="button"
            disabled={!!busy}
            onClick={() => request({ action: "repositories" })}
          >
            My repositories
          </button>
          <button
            className="setup-secondary"
            type="button"
            disabled={!!busy}
            onClick={() => inspect(suggested)}
          >
            Suggested · date-fns
          </button>
        </div>
        {repos.length > 0 && (
          <label className="setup-field">
            Recently updated
            <select
              disabled={!!busy}
              value=""
              onChange={(e) => inspect(e.target.value)}
            >
              <option value="" disabled>
                Choose a repository
              </option>
              {repos.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </label>
        )}
        {!busy && !project && (
          <button
            type="submit"
            className="setup-primary"
            disabled={!url.trim()}
          >
            Set up repository
          </button>
        )}
      </form>
      {busy && (
        <>
          <div role="status">{busy}</div>
          {busy.startsWith("Checking") && (
            <Checklist stages={setupStages} stage={stage} failed={false} />
          )}
          <button className="setup-secondary" onClick={cancel}>
            Cancel
          </button>
        </>
      )}
      {error && (
        <div id="repository-error" role="alert">
          {error}
        </div>
      )}
      {project && (
        <>
          <ProjectSummary project={project} file={file || null} />
          <button
            type="button"
            className="setup-back"
            disabled={!!busy}
            onClick={() => inspect(url)}
          >
            Refresh checkout
          </button>
          <label className="setup-field">
            Test scope
            <select
              value={file}
              disabled={!!busy}
              onChange={(e) => {
                setFile(e.target.value);
              }}
            >
              <option value="">
                Whole repository · {project.tests.length} test files
              </option>
              {project.tests.map((path) => (
                <option key={path}>{path}</option>
              ))}
            </select>
          </label>

          <PresetFields state={state} repositoryScope />
          <p className="setup-note">
            Continue runs all six checks, including the selected tests in
            Docker.{" "}
            {project.localPath
              ? "Uses the latest local commit and installs public dependencies with npm."
              : project.name.toLowerCase() === suggested.toLowerCase()
                ? "Uses the pinned date-fns checkout."
                : "Uses the default branch and installs public dependencies with npm."}{" "}
            No model requests or repository changes.
          </p>
          <button
            className="setup-primary"
            disabled={!!busy}
            onClick={() => onContinue(project, file || null)}
          >
            Continue
          </button>
        </>
      )}
      {!busy &&
        (!project ||
          project.name.toLowerCase() === suggested.toLowerCase()) && (
          <button className="setup-back" onClick={onAgent}>
            Advanced date-fns agent presets
          </button>
        )}
    </section>
  );
}

export function ProjectReview({
  api,
  project,
  file,
  baseline,
  preset,
  onStarted,
  providerSummary,
}: Scope & {
  providerSummary?: React.ReactNode;
  api: ProjectApi;
  preset: ProjectPreset;
  onStarted?: (id: string) => void;
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const limits = projectLimits[preset];
  async function launch() {
    if (busy || !onStarted) return;
    setBusy(true);
    setError("");
    try {
      const response = await api(
        { action: "launch", id: project.id, file, preset },
        new AbortController().signal,
      );
      if ("started" in response) {
        onStarted(response.started);
        return;
      }
      setError(
        "error" in response ? response.error : "Launch could not be confirmed.",
      );
    } catch {
      setError("Could not confirm launch. Check Shifts before retrying.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="project-picker" aria-label="Run summary">
      <ProjectSummary project={project} file={file} baseline={baseline} />
      <div className="project-summary">
        <strong>
          {preset === "trial" ? "5-minute trial" : "6-hour night shift"}
        </strong>
        <span>
          {!providerSummary && "Muse Ember 1.1 and Tirion · "}Up to{" "}
          {limits.requests} requests · {limits.tokens.toLocaleString("en-US")}{" "}
          tokens
        </span>
        <span>Local report · UTC · No commits or pull requests</span>
      </div>
      {providerSummary ?? (
        <p className="setup-note">
          Omega sends repository and mutation metadata to Muse Ember 1.1. For
          eligible survivors, Tirion receives the relevant source and test files
          to propose a regression case. nibbles checks it on both copies in
          Docker. Start only if you can share these files with both providers.
          Model usage may incur charges.
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      <button
        className="setup-primary"
        disabled={busy || !onStarted || !baseline?.clean}
        onClick={launch}
      >
        {busy
          ? "Starting…"
          : preset === "trial"
            ? "Start 5-minute trial"
            : "Start 6-hour night shift"}
      </button>
    </section>
  );
}
