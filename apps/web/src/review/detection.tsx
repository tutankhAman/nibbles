import { MoveRight } from "lucide-react";
import type { Report } from "../../../runner/src/report";
import type { ProjectRun } from "../setup/project";
import { count } from "./context";

type Detection = Pick<
  Report["summary"],
  "before" | "after" | "eligible" | "killed" | "detected"
>;

function percentage(value: number | null) {
  return value === null
    ? "—"
    : `${value.toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;
}

export function DetectionComparison({ summary }: { summary: Detection }) {
  const detection = [
    { label: "Before", value: summary.before, detected: summary.killed },
    {
      label: "After",
      value: summary.after,
      detected: summary.killed + summary.detected,
    },
  ] as const;

  return (
    <div className="ev-comparison">
      {detection.map((stage) => (
        <div className="ev-stage" key={stage.label}>
          {stage.label === "After" && (
            <MoveRight
              className="ev-comparison-arrow"
              size={24}
              aria-hidden="true"
            />
          )}
          <div className="ev-stage-content">
            <h3>{stage.label}</h3>
            <strong className="ev-percentage">{percentage(stage.value)}</strong>
            <span className="ev-detection-count">
              {stage.value === null
                ? "Not measured"
                : `${count(stage.detected)} of ${count(summary.eligible)}`}
            </span>
            {stage.value !== null && (
              <meter
                className="ev-detection-meter"
                aria-label={`${stage.label} detection`}
                min={0}
                max={100}
                value={stage.value}
              />
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

type Evidence = Pick<ProjectRun, "findings" | "verified" | "log" | "ended">;

export function projectDetection({ findings, verified }: Evidence): Detection {
  const killed = findings.filter((f) => f.outcome === "Detected").length;
  const eligible =
    killed + findings.filter((f) => f.outcome === "Survived").length;
  const detected = new Set(
    verified
      ?.map((t) => t.index)
      .filter((i) => findings[i]?.outcome === "Survived"),
  ).size;
  return {
    eligible,
    killed,
    detected,
    before: eligible ? (killed * 100) / eligible : null,
    after: eligible && verified ? ((killed + detected) * 100) / eligible : null,
  };
}

export function FindingsDetection({
  summary,
  total,
  note,
}: {
  summary: Detection;
  total: number;
  note?: string;
}) {
  const excluded = total - summary.eligible;
  return (
    <section className="ev-findings-detection" aria-label="Mutation detection">
      <div>
        <h2>Mutation detection</h2>
        <p className="ev-subtle">
          Entire run · {count(summary.eligible)} eligible · {count(excluded)}{" "}
          excluded
        </p>
        {summary.after !== null && (
          <p>
            <strong>{count(summary.detected)} newly detected</strong> with
            verified tests
          </p>
        )}
        {note && <p className="ev-subtle">{note}</p>}
      </div>
      <DetectionComparison summary={summary} />
    </section>
  );
}

export function ProjectDetection({ run }: { run: Evidence }) {
  const summary = projectDetection(run);
  const note = !summary.eligible
    ? "Waiting for a conclusive mutation result."
    : !run.verified
      ? "This run has no recorded verification results."
      : !summary.detected &&
          run.ended &&
          run.log?.some(
            (entry) =>
              entry.step === "verify" &&
              entry.message === "Regression test · original failed",
          )
        ? "A proposed test also failed on the original code, so it couldn’t count as a new detection."
        : !run.ended
          ? "Both scores update as mutations are checked."
          : undefined;
  return (
    <FindingsDetection
      summary={summary}
      total={run.findings.length}
      note={note}
    />
  );
}
