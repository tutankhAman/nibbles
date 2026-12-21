import { useEffect, useRef, useState } from "react";
import { Clock3, MoonStar, X } from "lucide-react";
import { initialDraft, modules, presetFor } from "../setup/model";
import { repository } from "../setup/selection";
import {
  launchKey,
  launchStatus,
  problem,
  startAndClose,
  withScope,
  type LaunchProps,
  type LaunchSettings,
} from "./model";

export type { LaunchSettings, LaunchReadiness, LaunchProps } from "./model";
export { launchKey } from "./model";

function failure(reason: unknown) {
  switch (reason) {
    case "runner":
      return "Check the local runner and try again.";
    case "omega":
      return "Check Omega and try again.";
    case "tirion":
      return "Check Tirion and try again.";
    case "baseline":
      return "Check the repository baseline and try again.";
    case "github":
      return "Check GitHub access and try again.";
    case "sonar":
      return "Check SonarQube and try again.";
    default:
      return "The settings check failed. Try again.";
  }
}

function numeric(value: number) {
  return Number.isFinite(value) ? value : "";
}

function seconds(minutes: number) {
  const value = minutes * 60;
  const rounded = Math.round(value);
  return Math.abs(value - rounded) < 1e-9 ? rounded : value;
}

function duration(value: number) {
  const hours = Math.floor(value / 3600);
  const minutes = Math.floor((value % 3600) / 60);
  const seconds = value % 60;
  return [
    hours && `${hours} hr`,
    minutes && `${minutes} min`,
    seconds && `${seconds} sec`,
  ]
    .filter(Boolean)
    .join(" ");
}

export function LaunchSheet({
  settings: s,
  readiness,
  onChange,
  onCheck,
  onClose,
  onStart,
  startIssue,
  draftEnabled = false,
  now,
}: LaunchProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const submit = useRef<HTMLButtonElement>(null);
  const locked = useRef(false);
  const [starting, setStarting] = useState(false);
  const [startFailed, setStartFailed] = useState(false);
  const [clock, setClock] = useState(Date.now);

  useEffect(() => {
    if (now !== undefined || starting) return;
    const timer = window.setInterval(() => setClock(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [now, starting]);

  useEffect(() => {
    const element = dialog.current!;
    const previous = document.activeElement;
    element.showModal();
    heading.current?.focus();
    return () => {
      element.close();
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, []);

  const trial = s.mode === "trial";
  const allowDraft = s.mode === "shift" && draftEnabled === true;
  const draft = s.output === "draft";
  const status = launchStatus(s, readiness, draftEnabled);
  const issue = status === "invalid" ? problem(s, draftEnabled) : null;
  const checking = status === "running";
  const failed = status === "failed";
  const finish = new Date((now ?? clock) + s.durationSec * 1000);
  const validDuration =
    Number.isInteger(s.durationSec) &&
    s.durationSec >= 1 &&
    s.durationSec <= (trial ? 300 : 86400);
  const error =
    issue ??
    (startFailed
      ? startIssue === "conflict"
        ? "Another shift is active. Close this window to review it before starting again."
        : "Start unconfirmed. Check shift history before retrying."
      : failed
        ? failure(readiness?.reason)
        : null);

  function update(settings: LaunchSettings) {
    if (locked.current) return;
    setStartFailed(false);
    onChange(settings);
  }

  function change(patch: Partial<LaunchSettings>) {
    update({ ...s, ...patch });
  }

  function selectPreset(preset: "trial" | "shift") {
    if (locked.current || preset === s.mode) return;
    const module =
      modules.find((name) => s.regionalModules?.includes(name)) ??
      modules.find((name) => name === s.modules[0]) ??
      initialDraft.module;
    update(presetFor({ ...initialDraft, preset, module }));
  }

  function close() {
    if (locked.current || !dialog.current?.open) return;
    dialog.current.close();
    onClose();
  }

  function check() {
    if (locked.current || issue || checking) return;
    setStartFailed(false);
    onCheck(s, launchKey(s));
  }

  async function start() {
    const sheet = dialog.current;
    if (locked.current || !sheet?.open || status !== "passed") return;
    locked.current = true;
    setStarting(true);
    setStartFailed(false);
    const accepted = await startAndClose(
      { settings: s, onStart, onClose },
      sheet,
    );
    if (!accepted) {
      locked.current = false;
      setStarting(false);
      setStartFailed(true);
    }
  }

  function limit(
    label: string,
    field: "requestLimit" | "tokenLimit" | "prLimit",
    max: number,
  ) {
    return (
      <label className="launch-field">
        {label}
        <input
          type="number"
          min={1}
          max={max}
          step={1}
          value={numeric(s[field])}
          onChange={(event) =>
            change({ [field]: event.currentTarget.valueAsNumber })
          }
        />
      </label>
    );
  }

  return (
    <dialog
      ref={dialog}
      className="launch-sheet"
      aria-labelledby="launch-title"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <form
        className="launch-form"
        noValidate
        onKeyDown={(event) => {
          if (event.key === "Enter" && event.target instanceof HTMLInputElement)
            event.preventDefault();
        }}
        onSubmit={(event) => {
          event.preventDefault();
          if ((event.nativeEvent as SubmitEvent).submitter === submit.current)
            void start();
        }}
      >
        <header className="launch-header">
          <div>
            <h2 id="launch-title" ref={heading} tabIndex={-1}>
              {trial ? "Configure trial" : "Configure night shift"}
            </h2>
            <p>{repository} · main</p>
          </div>
          <button
            type="button"
            className="launch-close"
            aria-label="Close"
            disabled={starting}
            onClick={close}
          >
            <X aria-hidden="true" size={18} />
          </button>
        </header>

        <fieldset className="launch-body" disabled={starting}>
          <fieldset className="launch-presets">
            <legend>Preset</legend>
            {(["trial", "shift"] as const).map((mode) => (
              <label key={mode}>
                <input
                  type="radio"
                  name="launch-preset"
                  value={mode}
                  checked={s.mode === mode}
                  onChange={() => selectPreset(mode)}
                />
                {mode === "trial" ? (
                  <Clock3 aria-hidden="true" size={16} />
                ) : (
                  <MoonStar aria-hidden="true" size={16} />
                )}
                {mode === "trial" ? "Trial" : "Night shift"}
              </label>
            ))}
          </fieldset>

          <label className="launch-field">
            Scope
            <select
              value={
                s.modules.length === 2 &&
                modules.every((name) => s.modules.includes(name))
                  ? "both"
                  : s.modules.length === 1
                    ? s.modules[0]
                    : ""
              }
              onChange={(event) => {
                const value = event.currentTarget.value;
                const selected =
                  value === "both"
                    ? [...modules]
                    : modules.filter((name) => name === value);
                update(withScope(s, selected));
              }}
            >
              <option value="" disabled>
                Choose scope
              </option>
              {modules.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
              {!trial && <option value="both">Both functions</option>}
            </select>
          </label>
          <p className="launch-scope" aria-live="polite">
            {s.modules.length > 1 && <>{s.modules.join(" · ")} · </>}
            {s.timezones.length === 1
              ? s.timezones[0]
              : `${s.timezones.length} time zones`}
            {s.regionalModules && (
              <> · Regional functions {s.regionalModules.join(", ")}</>
            )}
          </p>

          <div className="launch-limits">
            <label className="launch-field">
              Duration in minutes
              <input
                type="number"
                min={1 / 60}
                max={trial ? 5 : 1440}
                step="any"
                value={numeric(s.durationSec / 60)}
                onChange={(event) =>
                  change({
                    durationSec: seconds(event.currentTarget.valueAsNumber),
                  })
                }
              />
            </label>
            {limit("Model requests", "requestLimit", trial ? 3 : 10000)}
          </div>

          <fieldset className="launch-output">
            <legend>Output</legend>
            {allowDraft ? (
              <>
                <label>
                  <input
                    type="radio"
                    name="launch-output"
                    checked={s.output === "local"}
                    onChange={() => change({ output: "local", prLimit: 0 })}
                  />
                  Local patches
                </label>
                <label>
                  <input
                    type="radio"
                    name="launch-output"
                    checked={draft}
                    onChange={() => change({ output: "draft", prLimit: 1 })}
                  />
                  Draft pull requests
                </label>
                {draft && (
                  <>
                    {limit("Draft limit", "prLimit", 5)}
                    <p>You decide when to merge.</p>
                  </>
                )}
              </>
            ) : draft ? (
              <button
                type="button"
                onClick={() => change({ output: "local", prLimit: 0 })}
              >
                Use local patches
              </button>
            ) : (
              <span>Local patches</span>
            )}
          </fieldset>

          <details className="launch-advanced">
            <summary>Advanced</summary>
            {limit("Token limit", "tokenLimit", 1_000_000_000)}
            {s.timezones.length > 1 && (
              <p>Time zones · {s.timezones.join(", ")}</p>
            )}
          </details>

          <section className="launch-budget" aria-label="Run budget">
            {!issue && (
              <p>
                Up to {duration(s.durationSec)} ·{" "}
                {s.requestLimit.toLocaleString("en-US")} model{" "}
                {s.requestLimit === 1 ? "request" : "requests"}
                {" · "}
                {s.tokenLimit.toLocaleString("en-US")}{" "}
                {s.tokenLimit === 1 ? "token" : "tokens"}
              </p>
            )}
            {validDuration && Number.isFinite(finish.getTime()) && (
              <p>
                Expected finish{" "}
                <time dateTime={finish.toISOString()}>
                  {finish.toLocaleString(undefined, {
                    year: "numeric",
                    month: "short",
                    day: "numeric",
                    hour: "numeric",
                    minute: "2-digit",
                    second: "2-digit",
                    timeZoneName: "short",
                  })}
                </time>
              </p>
            )}
            <p>
              Sleep interrupts the local runner on this machine. Work can finish
              early when the queue ends or a limit is reached.
            </p>
          </section>
        </fieldset>

        <footer className="launch-footer">
          <p className="launch-status" role="status" aria-live="polite">
            {starting
              ? "Starting the run"
              : checking
                ? "Checking settings, including the Docker baseline."
                : status === "passed"
                  ? "Settings verified for two minutes."
                  : status === "pending"
                    ? "Check these settings before starting."
                    : ""}
          </p>
          {error && (
            <p className="launch-error" role="alert">
              {error}
            </p>
          )}
          <div className="launch-actions">
            <button
              type="button"
              disabled={starting || checking || !!issue}
              onClick={check}
            >
              {checking
                ? "Checking"
                : failed
                  ? "Retry check"
                  : "Check settings"}
            </button>
            <button
              ref={submit}
              type="submit"
              disabled={starting || status !== "passed"}
            >
              {trial
                ? s.durationSec === 300
                  ? "Run 5-minute trial"
                  : "Run trial"
                : "Start night shift"}
            </button>
          </div>
        </footer>
      </form>
    </dialog>
  );
}
