import { Check } from "lucide-react";
import type { SetupStep } from "./model";
import "./progress.css";

export const steps = ["github", "repository", "checks", "review"] as const;

const details = {
  github: { label: "GitHub", caption: "Connect your account" },
  repository: { label: "Repository", caption: "Choose what to test" },
  checks: { label: "Checks", caption: "Verify the local setup" },
  review: { label: "Review", caption: "Review scope and limits" },
} as const;

type SetupProgressProps = {
  step: SetupStep;
  onReturn: (id: "github" | "repository" | "checks") => void;
};

export function SetupProgress({ step, onReturn }: SetupProgressProps) {
  return (
    <ProgressRail
      items={steps.map((id) => details[id])}
      current={steps.indexOf(step)}
      onReturn={(index) => {
        const id = steps[index];
        if (id !== "review") onReturn(id);
      }}
    />
  );
}
export function ProgressRail({
  items,
  current,
  onReturn,
}: {
  items: readonly { label: string; caption: string }[];
  current: number;
  onReturn: (index: number) => void;
}) {
  return (
    <nav className="setup-rail" aria-label="Setup steps">
      <div className="setup-rail-heading">
        <span>Workspace setup</span>
        <span className="setup-rail-count">
          Step {current + 1} of {items.length}
        </span>
      </div>
      <div
        className="setup-rail-track"
        role="progressbar"
        aria-label="Setup progress"
        aria-valuemin={1}
        aria-valuemax={items.length}
        aria-valuenow={current + 1}
        aria-valuetext={
          items[current].label + " · " + (current + 1) + " of " + items.length
        }
      >
        {items.map(({ label }, index) => (
          <span
            key={label}
            className="setup-rail-segment"
            data-filled={index <= current}
          />
        ))}
      </div>
      <ol className="setup-steps">
        {items.map(({ label, caption }, index) => {
          const complete = index < current;
          const active = index === current;

          const content = (
            <>
              <span className="setup-step-number" aria-hidden="true">
                {complete ? <Check size={17} strokeWidth={2.5} /> : index + 1}
              </span>
              <span className="setup-step-copy">
                <span className="setup-step-label">{label}</span>
                <span className="setup-step-caption">{caption}</span>
              </span>
            </>
          );

          return (
            <li
              key={label}
              className="setup-step"
              aria-current={active ? "step" : undefined}
              data-state={
                complete ? "complete" : active ? "active" : "upcoming"
              }
            >
              {complete ? (
                <button
                  type="button"
                  className="setup-step-content"
                  aria-label={`Return to ${label}`}
                  onClick={() => onReturn(index)}
                >
                  {content}
                </button>
              ) : (
                <div className="setup-step-content">{content}</div>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
