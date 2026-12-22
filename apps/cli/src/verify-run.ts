import { readdirSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fingerprint } from "../../../packages/contracts/src";
import { isFinal } from "../../../packages/storage/src/shifts/lifecycle";
import {
  confirmsScan,
  type Study,
} from "../../../packages/workflows/src/bundle/study";
import {
  beginProjection,
  SettlementIndex,
} from "../../runner/src/report/project";
import { reply } from "../../runner/src/rpc/protocol";
import {
  check,
  directory,
  events,
  findings,
  InvalidRun,
  json,
  same,
} from "./verification/archive";
import { bind } from "./verification/receipts";
import { inspect } from "./verification/timeline";

// The CLI argument selects a listed export. Only filesystem entries from
// the checkout can become paths, even when a tool constructs the command.
export function selectExport(selection: string) {
  for (const area of ["runs", "examples/held", "examples/restart"]) {
    if (!selection.startsWith(area + "/")) continue;
    const base = join(import.meta.dir, "../../..", area);
    directory(base);
    for (const entry of readdirSync(base, { withFileTypes: true })) {
      if (
        entry.isDirectory() &&
        /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(entry.name) &&
        selection === area + "/" + entry.name
      )
        return join(base, entry.name);
    }
  }
  throw new InvalidRun("export_selection");
}

export async function verifyRun(dir: string) {
  const root = resolve(dir);
  directory(root);
  const status = reply({ op: "status" }, json(root, "status"));
  check(
    status &&
      "latest" in status &&
      status.latest &&
      isFinal(status.state) &&
      status.ended !== null &&
      status.reason &&
      status.desired === "end" &&
      !status.activeJob &&
      status.updated === status.ended &&
      status.heartbeat === status.ended,
    "closed_shift",
  );
  const {
    shiftId,
    plan,
    created,
    ended,
    reason,
    state,
    accepted,
    blocked,
    planned,
    totals,
  } = status;
  check(basename(root) === shiftId && plan.output === "local", "local_shift");
  check(
    same(json(root, "launch"), {
      kind: "accepted",
      shiftId,
      state: "preparing",
      revision: 1,
    }),
    "launch",
  );
  check(same(json(root, "plan"), plan), "plan");
  const checks = { shiftId, output: "local" as const, publications: [] };
  check(same(json(root, "checks"), checks), "original_checks");

  const { activity, receipts, work, terminalSeq, cleanup } = inspect(
    { ...status, ended, reason },
    events(root),
  );
  const load = findings(root, accepted);
  // The projection consumes one study synchronously per settlement.
  const current = new Map<string, Study>();
  const projection = beginProjection(
    { status, checks, read: (ref) => current.get(ref) },
    activity,
    new SettlementIndex(),
  );
  const assertions = new Set<string>();
  const localScans = { studies: 0, controls: 0, survivors: 0, unconfirmed: 0 };
  let verified = 0;
  for (const [slot, { event }] of activity.scopes) {
    const ref = event.resultRef ?? null;
    if (ref) {
      const study = await load(ref);
      const boundary = work.offlineRead ?? work.heldRequest;
      bind(
        status,
        receipts,
        slot,
        study,
        boundary?.scanSeq !== undefined && slot > boundary.slot,
      );
      current.set(ref, study);
      if (study.localScan) {
        localScans.studies++;
        for (const key of ["control", "survivor"] as const) {
          const result = study.localScan[key];
          if (!result) continue;
          localScans[key === "control" ? "controls" : "survivors"]++;
          if (!confirmsScan(key, study.baseline, result.run))
            localScans.unconfirmed++;
        }
      } else if (
        study.finding?.proof.verdict === "verified" &&
        study.proposal
      ) {
        const { args, result, expected } = study.proposal.proposal;
        assertions.add(
          fingerprint({ module: study.module, args, result, expected }),
        );
        verified++;
      }
    }
    const reason =
      /^Study blocked \(([a-z]+)\)$/.exec(event.message)?.[1] ?? null;
    projection.add({ slot, ref, reason, at: Date.parse(event.at) });
    current.clear();
  }
  const { report } = projection.finish();
  check(
    same(report.localScans ?? null, localScans.studies ? localScans : null),
    "local_scan_counts",
  );
  check(same(json(root, "report"), report), "report");
  const { breaks: _, ...runtime } = report.runtime;
  return {
    shiftId,
    mode: plan.mode,
    state,
    reason,
    events: report.cursor,
    terminalSeq,
    ...(cleanup && { cleanup }),
    created: new Date(created).toISOString(),
    ended: new Date(ended).toISOString(),
    runtime,
    work,
    ...(work.heldRequest && {
      requiresReview: true,
      reviewReason: "missing_model_receipt",
    }),
    planned,
    accepted,
    blocked,
    remaining: report.remaining,
    pins: {
      plan: status.digest,
      base: plan.target.baseSha,
      schedule: status.schedule?.ref ?? null,
    },
    limits: { requests: plan.requestLimit, tokens: plan.tokenLimit },
    overBudget:
      totals.requests + totals.reservedRequests > plan.requestLimit ||
      totals.tokens + totals.reservedTokens > plan.tokenLimit,
    totals,
    pricing: report.pricing,
    summary: report.summary,
    ...(localScans.studies ? { localScans } : {}),
    assertions: { verified, distinct: assertions.size },
  };
}

if (import.meta.main) {
  try {
    check(process.argv.length === 3, "usage");
    console.log(
      JSON.stringify(await verifyRun(selectExport(process.argv[2])), null, 2),
    );
  } catch (error) {
    const issue =
      error instanceof InvalidRun
        ? { code: error.code, seq: error.seq }
        : { code: "invalid_run" };
    console.error(JSON.stringify(issue));
    process.exitCode = 1;
  }
}
