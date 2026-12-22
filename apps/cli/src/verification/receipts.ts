import {
  candidateLabel,
  hasRankingMetrics,
  plannerInput,
  rankSurvivors,
} from "../../../../packages/adapters/src/signals";
import { fingerprint } from "../../../../packages/contracts/src";
import type { Charge } from "../../../../packages/contracts/src/model-window";
import type { TimelineEvent as Event } from "../../../../packages/contracts/src/timeline";
import type { Study } from "../../../../packages/workflows/src/bundle/study";
import type { ProjectInput } from "../../../runner/src/report/schema";
import { check, same } from "./archive";

type Status = ProjectInput["status"];
export function sessionInput({ schedule, digest }: Status, sessionId: string) {
  return fingerprint({
    sessionId,
    version: 1,
    digest,
    ...(schedule ? { schedule: schedule.ref } : {}),
  });
}

export function checkInput(
  input: string,
  key: string,
  e: Event,
  params: unknown,
  charge?: Charge,
) {
  const step = {
    key,
    role: e.role,
    summary: e.message,
    input: params,
    ...(charge ? { charge } : {}),
  };
  check(e.inputDigest === fingerprint({ input, step }), "inputs_" + key, e.seq);
}

// Reconstruct each completed tool's input and output using just the study,
// recorded usage and stable workflow identities.
export function bind(
  status: Status,
  receipts: Map<string, Event>,
  slot: number,
  s: Study,
  local: boolean,
) {
  const {
    shiftId,
    module,
    timezone,
    signals,
    baseline,
    focus,
    mutations,
    reportDigest,
    proposal,
    finding,
    holdout,
    property,
  } = s;
  const { plan } = status;
  const identity = { shiftId, module, timezone };
  const sessionId = fingerprint(identity);
  const input = sessionInput(status, sessionId);
  const lookup = (key: string) => receipts.get(slot + "." + key);
  let last = 0;
  function step(key: string, params: unknown, value: unknown, charge?: Charge) {
    const e = lookup(key);
    check(
      e &&
        e.seq > last &&
        e.outcome === "succeeded" &&
        e.resultRef === fingerprint(value),
      "receipt_" + key,
      e?.seq,
    );
    checkInput(input, key, e, params, charge);
    last = e.seq;
    return e.resultRef;
  }
  if (plan.mode === "shift")
    check(hasRankingMetrics(signals, plan.target.baseSha), "signal_revision");
  step("baseline", { sessionId }, baseline);
  step("signals", { sessionId }, signals);
  const baseRef = fingerprint({ ...identity, baseline, signals });
  const scan = () =>
    step("scan", { module, focus }, { focus, mutations, reportDigest });
  check(!!s.localScan === local, "study_mode");
  if (s.localScan) {
    // readStudy has validated candidate IDs against the scan population.
    const scanRef = scan();
    for (const key of ["control", "survivor"] as const) {
      const result = s.localScan[key];
      if (result) step(key, { scanRef, mutationId: result.mutationId }, result);
      else check(!lookup(key), "unexpected_recheck");
    }
    step(
      "publish",
      { baseRef, scanRef, localScanRef: fingerprint(s.localScan) },
      s,
    );
    return;
  }
  const prompt = plannerInput(module, timezone, signals);
  step(
    "planner",
    { promptDigest: fingerprint(prompt) },
    { content: focus, usage: lookup("planner")?.usage ?? {} },
    "meta",
  );
  const scanRef = scan();
  const ordered = rankSurvivors(mutations, focus);
  const index = ordered.findIndex((m) => m.id === finding?.mutation.id);
  check(finding ? index >= 0 : !ordered.length, "selection");
  const candidates = JSON.stringify(ordered.map(candidateLabel));
  step(
    "investigator",
    { promptDigest: fingerprint(candidates) },
    {
      content: finding ? String(index + 1) : "NONE",
      usage: lookup("investigator")?.usage ?? {},
    },
    "meta",
  );
  const mutationId = finding?.mutation.id ?? null;
  const proposalRef = step(
    "engineer",
    { scanRef, mutationId },
    { scanRef, mutationId, proposal },
    proposal ? "tirion" : undefined,
  );
  if (proposal)
    check(
      same(proposal.usage, lookup("engineer")?.usage ?? {}),
      "engineer_usage",
    );
  const verification = { proposalRef, baselineRef: fingerprint(baseline) };
  if (finding) {
    const patchRef = step("patch", { proposalRef }, finding.patch);
    const proofInput = { ...verification, patchRef };
    step("proof", proofInput, finding);
    if (holdout)
      step(
        "holdout",
        { ...proofInput, mutationId: holdout.mutationId },
        holdout,
      );
    if (property) step("property", proofInput, property);
  }
  check(
    Boolean(lookup("proof")) === !!finding &&
      Boolean(lookup("holdout")) === !!holdout &&
      Boolean(lookup("property")) === !!property,
    "optional_receipts",
  );
  const evidence = { proposalRef, finding, property, holdout };
  const proofRef = step(
    "verify",
    { ...verification, evidenceRef: fingerprint(evidence) },
    evidence,
  );
  step("publish", { proofRef, baseRef }, s);
}
