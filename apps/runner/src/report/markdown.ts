import { fork } from "../../../../packages/adapters/src/gate/models";
import { reportSchema, type Report } from "./schema";

function usd(micros: number): string {
  const amount = BigInt(micros);
  const whole = amount / 1_000_000n;
  const fraction = (amount % 1_000_000n).toString().padStart(6, "0");

  return `USD ${whole}.${fraction}`;
}

function duration(ms: number): string {
  const hours = Math.floor(ms / 3_600_000);
  const minutes = Math.floor(ms / 60_000) % 60;
  const seconds = Math.floor(ms / 1_000) % 60;
  const fraction = String(ms % 1_000).padStart(3, "0");

  return [
    hours ? `${hours}h` : "",
    hours || minutes ? `${minutes}m` : "",
    `${seconds}.${fraction}s`,
  ]
    .filter(Boolean)
    .join(" ");
}

function score(
  numerator: number,
  denominator: number,
  percentage: number | null,
): string {
  return percentage === null
    ? "No eligible mutations"
    : `${numerator}/${denominator} (${percentage.toFixed(2)}%)`;
}

function nextAction(report: Report): string {
  if (report.totals.unknown && report.plan.onUncertainModel)
    return "Check provider usage for the missing receipt. No further model requests are allowed in this shift.";
  if (report.totals.unknown)
    return "Reconcile held operations before retrying.";
  if (report.blocked) return "Check why the blocked scopes could not finish.";
  if (report.summary.needsReview)
    return "Review the flagged findings and recorded checks.";
  if (report.state === "failed")
    return "Check the stop reason before starting another shift.";
  if (report.remaining)
    return report.ended === null
      ? "Check progress on the remaining scopes."
      : "Schedule the unfinished scopes for another shift.";
  if (report.summary.testsAdded)
    return report.plan.output === "draft"
      ? "Review the verified tests and recorded pull request checks."
      : "Review the verified tests locally.";
  return "Review the measured results and exclusions.";
}

const blockerLabels: Record<Report["blockers"][number]["reason"], string> = {
  baseline: "baseline checks",
  worker: "worker failure",
  model: "model execution",
  signals: "missing signals",
  verification: "verification",
  uncertain: "uncertain outcome",
  offline: "fork read unavailable",
  attempts: "attempt limit",
  unsupported: "unsupported work",
};

function output(markdownMode: boolean) {
  const lines: string[] = [];

  function heading(title: string, level = 2) {
    if (lines.length) lines.push("");
    lines.push(markdownMode ? `${"#".repeat(level)} ${title}` : title);
    lines.push("");
  }

  function item(value: string) {
    lines.push(`- ${value}`);
  }

  function identifier(value: string): string {
    return markdownMode ? `\`${value}\`` : value;
  }

  function link(label: string, url: string): string {
    return markdownMode ? `[${label}](${url})` : `${label} (${url})`;
  }

  return { lines, heading, item, identifier, link, markdownMode };
}
type Output = ReturnType<typeof output>;

function overview(report: Report, out: Output) {
  const { summary, totals } = report;
  const { lines, heading, item, markdownMode } = out;
  const measured = report.accepted > 0;
  function result(value: number): string {
    return measured ? String(value) : "unknown";
  }

  heading("Nibbles results", 1);

  item(
    `Verified tests ${result(summary.testsAdded)} · ` +
      `New detections ${result(summary.detected)} · ` +
      `Surviving gaps ${result(summary.remaining)}`,
  );

  item(
    `Needs review ${result(summary.needsReview)} · ` +
      `Blocked slots ${report.blocked} · ` +
      `Held operations with unknown outcomes ${totals.unknown}`,
  );

  item(
    `Studies accepted ${report.accepted}/${report.planned} · ` +
      `Remaining slots ${report.remaining} · ` +
      `Shift ${report.state}`,
  );

  if (!measured) {
    item("No committed studies. Mutation results are unknown.");
  }
  const scans = report.localScans;
  if (scans) {
    item(
      `Local scans ${scans.studies} · Controls ${scans.controls} · Survivors ${scans.survivors} · Unconfirmed ${scans.unconfirmed}`,
    );
    if (!totals.unknown)
      item(
        "The fork read failed before a model request. The runner stopped all later model calls.",
      );
    item(
      "Omega ran the original suite and rechecked mutations locally. These rechecks add no tests or detections.",
    );
  }

  lines.push("");
  lines.push(
    markdownMode
      ? `**Next action** ${nextAction(report)}`
      : `Next action — ${nextAction(report)}`,
  );
}

const reviewLabels = {
  attention: "Needs review",
  local: "Local proof",
  ready: "Recorded checks passed",
  pending: "Checks pending",
  none: "No action",
};

function findings(report: Report, out: Output) {
  const { heading, item, lines, identifier } = out;
  heading("Findings to review");

  if (!report.highlights.length) {
    item(report.accepted ? "No highlights recorded." : "No accepted studies.");
  }

  for (const row of report.highlights) {
    const scope =
      `Slot ${row.slot} · ${identifier(row.module)} · ` +
      `${identifier(row.timezone)} · line ${row.line}`;

    item(row.title ? `${row.title} · ${scope}` : scope);
    lines.push(
      `  - Baseline ${row.outcome} · ${row.zones} ${row.zones === 1 ? "zone" : "zones"} · Test ${row.verdict ?? "unavailable"} · ${reviewLabels[row.review]}`,
    );
    lines.push(`  - Mutation ${identifier(row.mutationId)}`);
    if (row.testId) lines.push(`  - Test ${identifier(row.testId)}`);
  }
}

function coverage(report: Report, { heading, item, identifier }: Output) {
  const { summary } = report;
  if (report.blocked > 0) {
    heading("Blocked work");

    for (const row of report.blockers) {
      item(
        `Slot ${row.slot} · ${identifier(row.module)} · ` +
          `${identifier(row.timezone)} · ${blockerLabels[row.reason]}`,
      );
    }

    const omitted = report.blocked - report.blockers.length;

    if (omitted > 0) {
      item(`Additional blocked slots ${omitted}`);
    }
  }

  heading("Matched mutation results");

  if (report.accepted) {
    item(`Before ${score(summary.killed, summary.eligible, summary.before)}`);

    item(
      `After ${score(
        summary.killed + summary.detected,
        summary.eligible,
        summary.after,
      )}`,
    );

    item(
      `Mutations ${summary.total} · Eligible ${summary.eligible} · ` +
        `Killed ${summary.killed} · Survived ${summary.survived} · ` +
        `No coverage ${summary.uncovered}`,
    );

    item(
      `Surviving gaps ${summary.survived} before · ` +
        `${summary.detected} newly detected · ${summary.remaining} remaining`,
    );

    item(
      `Excluded ${summary.total - summary.eligible} · ` +
        `Timeout ${summary.timeout} · Invalid ${summary.invalid} · ` +
        `Ignored ${summary.ignored} · Mixed ${summary.mixed}`,
    );
  } else {
    item("Before unknown · After unknown · Eligible denominator unknown");
    item("Killed unknown · Survived unknown · No coverage unknown");
    item("Exclusions unknown · Timeout, invalid, ignored and mixed");
  }
}

function checks(
  report: Report,
  { item, heading, identifier, link, lines }: Output,
) {
  const { plan, totals } = report;
  const rows = report.checks.publications;

  if (rows.length || plan.output === "draft" || totals.prs > 0) {
    heading("Recorded pull requests and checks");

    if (!rows.length) {
      item("No validated publication details available.");
    }

    for (const row of rows) {
      const pr =
        row.url === null ? "No PR recorded" : link(`PR #${row.pr}`, row.url);

      item(`Slot ${row.slot} · Round ${row.round} · ${pr} · ${row.state}`);

      lines.push(`  - Head ${identifier(row.head)}`);
      if (!row.gate) continue;

      for (const check of row.gate.checks) {
        const run =
          check.runId === null
            ? ""
            : ` · ${link(
                `Actions run ${check.runId}`,
                `${fork}/actions/runs/${check.runId}`,
              )}`;

        const attempt =
          check.attempt === null ? "" : ` · Attempt ${check.attempt}`;

        lines.push(`  - ${check.name} · ${check.status}${run}${attempt}`);
      }

      const { sonar } = row.gate;
      lines.push(`  - ${link("SonarQube", sonar.url)} · ${sonar.status}`);
    }
  }
}

function shift(report: Report, { item, heading, identifier }: Output) {
  const { plan, runtime } = report;
  const { target } = plan;
  heading("Shift");

  item(`UUID ${identifier(report.shiftId)}`);
  item(`Repository ${identifier(`${target.owner}/${target.repo}`)}`);
  item(`Base ${identifier(target.baseSha)}`);
  item(`Mode ${plan.mode} · Output ${plan.output}`);
  item(
    `State ${report.state} · Stop reason ${report.reason ?? "none recorded"}`,
  );
  item(`Created UTC ${new Date(report.created).toISOString()}`);

  item(
    `Ended UTC ${report.ended === null ? "not recorded" : new Date(report.ended).toISOString()}`,
  );

  item(
    `Report version ${report.version} · Revision ${report.revision} · ` +
      `Cursor ${report.cursor}`,
  );

  heading("Measured runtime");

  item(
    `Elapsed ${duration(runtime.elapsedMs)} · ` +
      `Longest uninterrupted interval ${duration(runtime.longestMs)}`,
  );

  item(
    `Interventions ${runtime.interventions} · ` +
      `Interruptions ${runtime.interruptions} · ` +
      `Recoveries ${runtime.recoveries}`,
  );

  item(`Total gap time ${duration(runtime.gapMs)}`);

  for (const event of runtime.breaks) {
    const elapsed =
      event.gapMs === undefined ? "" : " · " + duration(event.gapMs);
    item(`${event.at} · Event ${event.seq} · ${event.message}${elapsed}`);
  }
  item(
    "Timestamped log · " +
      identifier("bun run --silent nibbles export " + report.shiftId),
  );
}

function usage(report: Report, { heading, item }: Output) {
  const { plan, pricing, totals } = report;
  heading("Budgets and reservations");

  item(
    `Requests ${totals.requests}/${plan.requestLimit} · ` +
      `Reserved ${totals.reservedRequests}`,
  );

  item(
    `Token budget debited ${totals.tokens}/${plan.tokenLimit} · ` +
      `Reserved ${totals.reservedTokens}`,
  );
  item(
    "For incomplete token counts, the ledger debits at least the reserved amount.",
  );

  item(
    plan.output === "local"
      ? "Local mode · Pull requests disabled"
      : `PRs ${totals.prs}/${plan.prLimit} · Reserved ${totals.reservedPrs}`,
  );

  heading("Cost");
  const estimate = pricing.pricedRequests
    ? usd(totals.estimatedUsdMicros)
    : "unknown";
  const covered = pricing.coveredRequests
    ? usd(totals.coveredUsdMicros)
    : "unknown";
  item(
    `Estimated ${estimate} · Priced requests ${pricing.pricedRequests} · Unpriced requests ${pricing.unpricedRequests}`,
  );
  item(`Covered ${covered} · Covered requests ${pricing.coveredRequests}`);
  if (totals.reservedRequests)
    item(`Pending or held model requests ${totals.reservedRequests}`);
  if (plan.onUncertainModel && totals.unknown)
    item(
      "The missing receipt leaves one request and its maximum token allowance reserved. Actual usage is unknown.",
    );
  if (pricing.unpricedRequests || totals.reservedRequests)
    item("Total cost unknown. Estimates cover only priced requests.");
}

function render(input: Report, md: boolean) {
  const report = reportSchema.parse(input);
  const out = output(md);
  overview(report, out);
  findings(report, out);
  checks(report, out);
  coverage(report, out);
  shift(report, out);
  usage(report, out);
  return `${out.lines.join("\n")}\n`;
}

export function markdown(report: Report): string {
  return render(report, true);
}

export function textReport(report: Report): string {
  return render(report, false);
}
