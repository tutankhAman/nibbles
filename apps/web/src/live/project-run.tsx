import { ProjectDetection } from "../review/detection";
import { AgentReport, Usage } from "./agent-report";
import {
  ChevronDown,
  Lightbulb,
  ArrowUpRight,
  CircleCheck,
  CircleDashed,
  FileSearch,
  TestTubeDiagonal,
  TriangleAlert,
} from "lucide-react";
import { HeroFrame } from "../hero";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { type ProjectRun, type ProjectApi } from "../setup/project";
import "./project-run.css";
type Props = { api?: ProjectApi };
export function RunList({
  api,
  open,
  latest = false,
}: Props & { open: (id: string) => void; latest?: boolean }) {
  const { data } = useQuery({
    queryKey: ["project-runs"],
    enabled: !!api,
    queryFn: async ({ signal }) => {
      const reply = await api!({ action: "runs" }, signal);
      return "runs" in reply ? reply.runs : [];
    },
    refetchInterval: 5000,
  });
  if (!data?.length) return null;
  return (
    <section className="run-links" aria-label="AI shifts">
      {data.slice(0, latest ? 1 : 30).map((r) => (
        <button key={r.id} onClick={() => open(r.id)}>
          <strong>{r.name}</strong>{" "}
          <span>
            {r.preset === "trial" ? "Trial" : "Night shift"} ·{" "}
            {new Date(r.started).toLocaleString()} · {r.state}
          </span>{" "}
          <b>Open {r.ended ? "report" : "live run"} →</b>
        </button>
      ))}
    </section>
  );
}
function time(ms: number) {
  return [
    Math.floor(ms / 3600000),
    Math.floor(ms / 60000) % 60,
    Math.floor(ms / 1000) % 60,
  ]
    .map((x) => String(x).padStart(2, "0"))
    .join(":");
}
const outcomes = [
  {
    key: "Survived",
    label: "Survived",
    icon: CircleDashed,
    tone: "gaps",
    lane: 4,
  },
  {
    key: "Detected",
    label: "Detected",
    icon: CircleCheck,
    tone: "verified",
    lane: 1,
  },
  {
    key: "Inconclusive",
    label: "Inconclusive",
    icon: TriangleAlert,
    tone: "review",
    lane: 2,
  },
] as const;
const tiles = [
  {
    key: "All",
    label: "Mutations tested",
    icon: TestTubeDiagonal,
    tone: "tested",
  },
  ...outcomes,
] as const;

function MutationActivity({
  run,
  onOpen,
}: {
  run: ProjectRun;
  onOpen: () => void;
}) {
  const latest = run.findings.slice(-50);
  const first = run.findings.length - latest.length + 1;
  const ticks = Array.from(
    new Set([0, Math.floor((latest.length - 1) / 2), latest.length - 1]),
  );
  return (
    <section className="activity">
      <header className="activity-head">
        <div>
          <h2>Shift activity</h2>
          <p>
            {latest.length
              ? "Mutation order · Latest " + latest.length
              : "Mutation order"}
          </p>
        </div>
        <button onClick={onOpen}>
          View all <ArrowUpRight size={16} />
        </button>
      </header>
      {latest.length ? (
        <div className="activity-chart" aria-hidden="true">
          <div className="activity-guides">
            {ticks.map((i) => (
              <span
                key={i}
                style={{
                  left:
                    latest.length === 1
                      ? "0%"
                      : (100 * i) / (latest.length - 1) + "%",
                }}
              >
                <span>#{first + i}</span>
              </span>
            ))}
          </div>
          {outcomes.map(({ key, icon: Icon, lane }) => (
            <div className={"activity-lane activity-lane-" + lane} key={key}>
              <div className="activity-agent">
                <span>
                  <Icon size={15} />
                </span>
                {key}
              </div>
              <div className="activity-track">
                {latest.map(
                  (f, i) =>
                    f.outcome === key && (
                      <span
                        key={i}
                        className="activity-bar"
                        title={`#${first + i} · ${key} · ${f.file}:${f.line}`}
                        style={{
                          left: (100 * i) / latest.length + "%",
                          width: `min(28px, calc(${100 / latest.length}% - 1px))`,
                        }}
                      />
                    ),
                )}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <p className="activity-empty">
          {run.ended
            ? "No mutations recorded"
            : "Waiting for the first mutation result"}
        </p>
      )}
    </section>
  );
}

function FailedTests({
  api,
  id,
  index,
  count,
}: {
  api?: ProjectApi;
  id: string;
  index: number;
  count: number;
}) {
  const [limit, setLimit] = useState(20);
  const { data, isError, refetch } = useQuery({
    queryKey: ["project-failures", id, index],
    queryFn: async ({ signal }) => {
      const reply = await api?.({ action: "failures", id, index }, signal);
      if (!reply || !("failures" in reply)) throw Error();
      return reply;
    },
    retry: 1,
  });
  if (isError)
    return <button onClick={() => void refetch()}>Retry loading tests</button>;
  if (!data) return <p role="status">Loading failed tests…</p>;
  if (!data.failures.length)
    return (
      <p>This run saved the failure count only. Test names are unavailable.</p>
    );
  return (
    <div className="run-tests">
      <h3>
        Failed tests {data.replay && <small>Local replay · same commit</small>}
      </h3>
      <ul>
        {data.failures.slice(0, limit).map((t, i) => (
          <li key={i}>
            <span>{t.name}</span>
            <code>{t.file}</code>
          </li>
        ))}
      </ul>
      {data.failures.length > limit && (
        <button onClick={() => setLimit(limit + 50)}>
          Show more tests ({limit} of {data.failures.length})
        </button>
      )}
      {data.failures.length < count && (
        <p>
          Only {data.failures.length} of {count} names were recorded.
        </p>
      )}
    </div>
  );
}
function Finding({
  run,
  index,
  api,
}: {
  run: ProjectRun;
  index: number;
  api?: ProjectApi;
}) {
  const f = run.findings[index];
  const proof = run.verified?.find((test) => test.index === index);
  const [open, setOpen] = useState(false);
  const Icon = outcomes.find((o) => o.key === f.outcome)!.icon;
  const href =
    "https://github.com/" +
    run.name +
    "/blob/" +
    run.sha +
    "/" +
    f.file.split("/").map(encodeURIComponent).join("/") +
    "#L" +
    f.line;
  return (
    <details
      className="run-finding"
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary>
        <strong data-outcome={f.outcome}>
          <Icon size={17} aria-hidden="true" />
          {proof && f.outcome === "Survived"
            ? "Survived → Detected"
            : f.outcome}
        </strong>
        <code>
          {f.file}:{f.line}
        </code>
        <span className="run-change">
          <code>{f.before}</code> → <code>{f.after}</code>
        </span>
        <span className="run-count">
          {proof && f.outcome === "Survived"
            ? "Verified test caught it"
            : f.failed
              ? f.failed.toLocaleString() +
                " " +
                (f.failed === 1 ? "test failed" : "tests failed")
              : f.outcome === "Inconclusive"
                ? "Unverified"
                : "Tests passed"}
        </span>
        <ChevronDown className="run-chevron" size={16} aria-hidden="true" />
      </summary>
      <div className="run-explanation">
        <p>
          {f.before === "<" || f.before === ">"
            ? "The changed comparison includes the boundary value."
            : f.before === "<=" || f.before === ">="
              ? "The changed comparison excludes the boundary value."
              : "The change reverses the equality check."}{" "}
          {proof && f.outcome === "Survived"
            ? "The original suite missed this mutation. The verified test passed on the original code and failed on the mutation."
            : f.outcome === "Detected"
              ? "The original code passed. This change caused an assertion to fail, so the suite caught the mutation."
              : f.outcome === "Survived"
                ? "The tests still passed with this change. Check whether the two expressions behave differently for valid inputs."
                : "The runner could not verify a comparable result. A timeout, test error or change in the number of tests can cause this."}
        </p>
        {!run.local && (
          <a target="_blank" href={href} rel="noreferrer">
            View original line on GitHub <ArrowUpRight size={14} />
          </a>
        )}
        {proof && (
          <p>
            <b>Verified test #{index + 1}</b> · {proof.title}. See the test
            snippet above.
          </p>
        )}
        {f.advice && (
          <p>
            <b>Suggested regression test</b> · {f.advice}
          </p>
        )}
        {open && f.failed > 0 && (
          <FailedTests api={api} id={run.id} index={index} count={f.failed} />
        )}
      </div>
    </details>
  );
}

export function RunPage({
  id,
  api,
  onHistory,
  onFullSuite,
}: Props & {
  onFullSuite: (repo: string) => void;
  id: string;
  onHistory: () => void;
}) {
  const [error, setError] = useState(false);
  const [filter, setFilter] = useState("All");
  const [limit, setLimit] = useState(50);
  const {
    data: r,
    refetch,
    isError,
  } = useQuery({
    queryKey: ["project-run", id],
    queryFn: async ({ signal }) => {
      const response = await api?.({ action: "run", id }, signal);
      if (!response || !("run" in response)) throw Error();
      return response.run;
    },
    refetchInterval: (q) => (q.state.data?.ended ? false : 1500),
    retry: 1,
  });
  if (!r)
    return (
      <p role="status">
        {isError
          ? "Unable to load this shift. Reconnecting…"
          : "Opening your shift…"}
      </p>
    );
  function showFindings(name: string) {
    setFilter(name);
    setLimit(50);
    document
      .getElementById("project-findings")
      ?.scrollIntoView({ block: "start" });
  }
  const timedOut = r.ended && r.activity === "Time limit reached";
  const elapsed = Math.max(0, (r.ended ?? Date.now()) - r.started);
  const count = (outcome: string) =>
    r.findings.filter((f) => f.outcome === outcome).length;
  const entries = r.findings
    .map((finding, index) => ({ finding, index }))
    .reverse()
    .filter(
      ({ finding, index }) =>
        filter === "All" ||
        filter === finding.outcome ||
        (filter === "Verified" && r.verified?.some((t) => t.index === index)) ||
        (filter === "Suggestions" && finding.advice),
    );
  const finish = async () => {
    try {
      const response = await api?.(
        { action: "stop", id },
        new AbortController().signal,
      );
      if (!response || !("run" in response)) throw Error();
      await refetch({ throwOnError: true });
      setError(false);
    } catch {
      setError(true);
    }
  };
  return (
    <article className="project-run">
      <div className="run-toolbar">
        <button className="shell-pill" onClick={onHistory}>
          ← Shifts
        </button>
        {r.ended ? (
          <a
            className="shell-pill"
            href={
              "data:application/json;charset=utf-8," +
              encodeURIComponent(JSON.stringify(r, null, 2))
            }
            download={"report-" + id + ".json"}
          >
            Export report
          </a>
        ) : (
          <button className="shell-pill" onClick={finish}>
            End shift
          </button>
        )}
      </div>
      {(error || isError) && (
        <p role="alert">
          Connection interrupted. Verify the current shift status.
        </p>
      )}
      <div id="project-reports">
        <HeroFrame
          metadata={[
            r.preset === "trial" ? "5-minute trial" : "6-hour night shift",
            r.name,
            time(elapsed) + " elapsed",
          ].join(" · ")}
          title={
            r.state === "running"
              ? "Testing " + r.name.split("/").at(-1) + "."
              : timedOut && r.baseline?.clean
                ? r.preset === "trial"
                  ? "Trial time limit reached."
                  : "Night shift time limit reached."
                : r.state === "partial"
                  ? "Partial results are available."
                  : "Shift " + r.state + "."
          }
          detail={
            timedOut && r.baseline?.clean
              ? "Baseline passed across " +
                r.baseline.suites +
                " test files. Mutation testing stopped at the time limit."
              : r.activity
          }
          live={!r.ended}
          action={{ label: "View findings", icon: FileSearch }}
          onAction={() => showFindings("All")}
          tiles={tiles}
          metrics={{
            All: r.findings.length,
            Detected: count("Detected"),
            Survived: count("Survived"),
            Inconclusive: count("Inconclusive"),
          }}
          onMetric={showFindings}
        />
      </div>
      <div className="overview">
        <div className="ov-main">
          {r.ended && (
            <section className="ov-card run-upgrade">
              <div>
                <h2>Run the full suite</h2>
                <p>
                  Test the whole repository with up to six hours for mutation
                  checks. Review the settings before starting.
                </p>
              </div>
              <button
                onClick={() =>
                  onFullSuite(r.local ? "local-run:" + r.id : r.name)
                }
              >
                Run full suite <ArrowUpRight size={16} />
              </button>
            </section>
          )}
          <MutationActivity run={r} onOpen={() => showFindings("All")} />
          <AgentReport run={r} />
          {r.notes.length > 0 && (
            <details className="ov-card run-notes">
              <summary>Model assessment</summary>
              {r.notes.map((note, i) => (
                <p key={i}>{note.replace(/^\s*\d+(?:,\s*\d+)+\s*\n/, "")}</p>
              ))}
            </details>
          )}
        </div>
        <div className="ov-side">
          <section className="ov-card run-details">
            <h2>Run details</h2>
            <p>
              {r.file ?? "Whole repository"} · {r.tests} test files ·{" "}
              <code>{r.sha.slice(0, 8)}</code>
            </p>
            <progress
              max={r.deadline - r.started}
              value={elapsed}
              aria-label="Time used"
            />
            <p>
              {r.baseline ? (
                <>
                  Baseline · {r.baseline.passed} passed · {r.baseline.failed}{" "}
                  failed · {r.baseline.skipped} skipped
                </>
              ) : r.ended ? (
                "Baseline unavailable"
              ) : (
                "Baseline results pending"
              )}
            </p>
          </section>
          <Usage run={r} />
        </div>
      </div>
      <section className="ov-card" id="project-findings" tabIndex={-1}>
        <h2>Findings</h2>
        <ProjectDetection run={r} />
        <p>
          Each mutation changes one operator in an isolated copy. A detected
          mutation means a test caught that change. Expand a row to see the
          evidence.
        </p>
        <div className="run-filters" role="group" aria-label="Filter mutations">
          {[
            ...tiles,
            r.verified
              ? { key: "Verified", icon: CircleCheck }
              : { key: "Suggestions", icon: Lightbulb },
          ].map(({ key: name, icon: Icon }) => (
            <button
              type="button"
              className="shell-pill"
              aria-pressed={filter === name}
              key={name}
              onClick={() => {
                setFilter(name);
                setLimit(50);
              }}
            >
              <Icon size={16} aria-hidden="true" />
              {name}
              {name === "Verified"
                ? " · " + r.verified?.length
                : name === "Suggestions"
                  ? " · " + r.findings.filter((f) => f.advice).length
                  : ""}
            </button>
          ))}
        </div>
        {!entries.length && (
          <p>
            {r.findings.length
              ? "No findings match this filter."
              : "No mutations recorded yet."}
          </p>
        )}
        {entries.slice(0, limit).map(({ index }) => (
          <Finding key={index} index={index} api={api} run={r} />
        ))}
        {entries.length > limit && (
          <button className="shell-pill" onClick={() => setLimit(limit + 50)}>
            Show more findings
          </button>
        )}
      </section>
    </article>
  );
}
