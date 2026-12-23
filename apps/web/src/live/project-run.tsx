import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { projectLimits, type ProjectApi } from "../setup/project";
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
export function RunPage({
  id,
  api,
  onHistory,
}: Props & { id: string; onHistory: () => void }) {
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
  const elapsed = Math.max(0, (r.ended ?? Date.now()) - r.started);
  const count = (outcome: string) =>
    r.findings.filter((f) => f.outcome === outcome).length;
  const entries = r.findings
    .map((finding, index) => ({ finding, index }))
    .reverse()
    .filter(
      ({ finding }) =>
        filter === "All" ||
        filter === finding.outcome ||
        (filter === "Suggestions" && finding.advice),
    );
  const finish = async () => {
    try {
      await api?.({ action: "stop", id }, new AbortController().signal);
      await refetch();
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
      <header id="project-reports">
        <small>
          {r.preset === "trial" ? "5-minute trial" : "6-hour night shift"} ·{" "}
          {r.sha.slice(0, 8)} · {r.state}
        </small>
        <h1>{r.name}</h1>
        <p role="status">{r.activity}</p>
        <progress
          max={r.deadline - r.started}
          value={elapsed}
          aria-label="Time used"
        />
        <div>
          {time(elapsed)} elapsed · {r.tests} test files ·{" "}
          {r.file ?? "Whole repository"}
        </div>
      </header>
      <div className="run-metrics">
        {[
          ["Mutations tested", r.findings.length],
          ["Detected", count("Detected")],
          ["Survived", count("Survived")],
          ["Inconclusive", count("Inconclusive")],
        ].map(([label, value]) => (
          <div key={label}>
            {label}
            <strong>{value}</strong>
          </div>
        ))}
      </div>
      <section>
        <h2>Run details</h2>
        <p>
          {r.baseline
            ? "Baseline · " +
              r.baseline.passed +
              " passed · " +
              r.baseline.failed +
              " failed · " +
              r.baseline.skipped +
              " skipped"
            : "Baseline results pending"}
        </p>
        <p>
          Muse Ember 1.1 · {r.requests} of {projectLimits[r.preset].requests}{" "}
          requests · {r.tokens.toLocaleString()} recorded tokens
        </p>
        {r.missingReceipt && (
          <p>
            Model usage pending or unavailable. Further model requests are on
            hold.
          </p>
        )}
        {r.notes.map((note, i) => (
          <p key={i}>
            <b>Model assessment</b> ·{" "}
            {note.replace(/^\s*\d+(?:,\s*\d+)+\s*\n/, "")}
          </p>
        ))}
      </section>
      <section id="project-findings">
        <h2>Findings</h2>
        <div className="run-filters" role="group" aria-label="Filter mutations">
          {["All", "Survived", "Detected", "Inconclusive", "Suggestions"].map(
            (name) => (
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
                {name}
                {name === "Suggestions"
                  ? " · " + r.findings.filter((f) => f.advice).length
                  : ""}
              </button>
            ),
          )}
        </div>
        {!entries.length && (
          <p>
            {r.findings.length
              ? "No findings match this filter."
              : "No mutations recorded yet."}
          </p>
        )}
        {entries.slice(0, limit).map(({ finding: f, index }) => (
          <div className="run-finding" key={index}>
            <strong>{f.outcome}</strong>{" "}
            <a
              href={
                "https://github.com/" +
                r.name +
                "/blob/" +
                r.sha +
                "/" +
                f.file.split("/").map(encodeURIComponent).join("/") +
                "#L" +
                f.line
              }
              rel="noreferrer"
              target="_blank"
            >
              <code>
                {f.file}:{f.line}
              </code>
            </a>{" "}
            ·{" "}
            <code>
              {f.before} → {f.after}
            </code>{" "}
            · {f.failed} failed tests
            {f.advice && (
              <p>
                <b>Suggested regression test</b> · {f.advice}
              </p>
            )}
          </div>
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
