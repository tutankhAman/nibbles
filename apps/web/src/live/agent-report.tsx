import { presets } from "../../../../packages/providers/src/presets";
import { BadgeCheck, Workflow, ArrowDownToLine } from "lucide-react";
import { projectLimits, type ProjectRun } from "../setup/project";

export function Usage({ run }: { run: ProjectRun }) {
  const calls = run.calls;
  const missing = calls?.filter((c) => c.status === "unconfirmed").length;
  return (
    <section className="ov-card agent-usage">
      <h2>{calls ? "Model usage" : "Muse Ember 1.1"}</h2>
      <p>
        {run.requests} of {projectLimits[run.preset].requests} requests ·{" "}
        {run.tokens.toLocaleString()} confirmed tokens
      </p>
      {calls?.map((call, i) => (
        <details key={i}>
          <summary>
            <span>
              {call.provider === "tirion"
                ? "Tirion"
                : call.model
                  ? presets[call.provider].name + " · " + call.model
                  : "Muse Ember 1.1"}{" "}
              · {call.role}
            </span>
            <b>{call.tokens?.toLocaleString() ?? call.status}</b>
          </summary>
          <p>
            Request {i + 1} · {call.status}{" "}
            {call.ended &&
              " · " + ((call.ended - call.started) / 1000).toFixed(1) + "s"}
          </p>
          {call.reason && (
            <p>
              {call.reason === "interrupted"
                ? "The runner stopped before usage was saved."
                : call.reason === "incomplete counts"
                  ? "The reply did not include complete token counts."
                  : "The provider call failed without a usable receipt."}
            </p>
          )}
          {call.inputTokens !== undefined &&
            call.outputTokens !== undefined && (
              <p>
                {call.inputTokens.toLocaleString()} input ·{" "}
                {call.outputTokens.toLocaleString()} output
              </p>
            )}
        </details>
      ))}
      {!calls && run.missingReceipt && (
        <p>
          Token usage is unconfirmed for request {run.requests}. This earlier
          run saved no receipt for that call.
        </p>
      )}
      {!!missing && (
        <p>
          Requests without a receipt are excluded from the total.{" "}
          {run.ended
            ? ""
            : "Model calls are on hold. Local checks can continue."}
        </p>
      )}
    </section>
  );
}

export function AgentReport({ run }: { run: ProjectRun }) {
  if (!run.log) return null;
  const tests = run.verified ?? [];
  return (
    <>
      <section className="ov-card agent-log">
        <h2>
          <Workflow size={19} /> Omega workflow
        </h2>
        <p>
          {run.checkpoint
            ? "Last checkpoint · " + run.checkpoint
            : "Waiting for the first checkpoint"}{" "}
          · {tests.length} verified {tests.length === 1 ? "test" : "tests"}
        </p>
        {run.log.length > 0 && (
          <ol>
            {run.log
              .slice()
              .reverse()
              .map(({ step, at, message }, i) => (
                <li key={run.log!.length - i}>
                  <time dateTime={new Date(at).toISOString()}>
                    {new Date(at).toLocaleTimeString([], { hour12: false })}
                  </time>
                  <strong>{step}</strong>
                  <span>{message}</span>
                </li>
              ))}
          </ol>
        )}
      </section>
      {tests.map(({ index, title, block, file }) => (
        <section className="ov-card agent-proof" key={index}>
          <h2>
            <BadgeCheck size={20} /> Verified test · #{index + 1}
          </h2>
          <p>{title}</p>
          <code>{file}</code>
          <pre>
            <code>{block.trim()}</code>
          </pre>
          <p>
            The repository’s test runner reported a pass on the original and an
            assertion failure on the mutation. Repository code controls these
            results. Review the snippet before use.
          </p>
          <a
            href={"data:text/plain;charset=utf-8," + encodeURIComponent(block)}
            download={"regression-" + (index + 1) + ".txt"}
          >
            <ArrowDownToLine size={16} />
            Download test snippet
          </a>
        </section>
      ))}
    </>
  );
}
