import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { fingerprint } from "../../../../packages/contracts/src";
import { Ledger } from "../../../../packages/storage/src/ledger";
import { recording } from "../../../runner/src/report/recordings";
import { attempts } from "./attempts";

test("513 settled requests and one inconclusive Tirion call retain separate costs", () => {
  const { events, status } = recording("draft");
  // Replay only the attempt ledger. Reuse the public steps with one token
  // per receipt, two slots without a survivor and a final lost response.
  const steps = events.filter(
    (e) => e.kind === "step" && /^0\.[a-z]+$/.test(e.jobId),
  );
  const totals = {
    ...status.totals,
    requests: 513,
    tokens: 513,
    prs: 0,
    reservedRequests: 1,
    reservedTokens: 220000,
    unknown: 1,
    estimatedUsdMicros: 0,
    coveredUsdMicros: 0,
  };
  const plan = {
    ...status.plan,
    output: "local" as const,
    prLimit: 0,
    requestLimit: 514,
    tokenLimit: 220513,
  };
  using db = new Database(":memory:", { strict: true });
  const jobs = attempts(db, { ...status, plan, totals });
  let seq = 0;
  for (let slot = 0; slot < 172; slot++) {
    const absent = slot === 169 || slot === 170;
    for (const e of steps) {
      const key = e.jobId.slice(2);
      if (absent && ["patch", "proof", "holdout", "property"].includes(key))
        continue;
      const noCall = absent && key === "engineer";
      const lost =
        slot === 171 && key === "engineer" && e.outcome === "succeeded";
      const at = status.created + ++seq;
      const usage =
        e.usage && !noCall && !lost ? { totalTokens: 1 } : undefined;
      const resultRef =
        absent && key === "investigator" && e.resultRef
          ? fingerprint({ content: "NONE", usage })
          : e.resultRef;
      jobs.record(
        {
          ...e,
          slot,
          seq,
          at: new Date(at).toISOString(),
          jobId: slot + "." + key,
          generation: e.generation! + slot * 100,
          message: noCall ? "Record no survivor" : e.message,
          outcome: lost ? "inconclusive" : e.outcome,
          durationMs: e.durationMs == null ? undefined : 1,
          resultRef: lost ? undefined : resultRef,
          usage,
        },
        at,
        true,
      );
      if (lost) break;
    }
  }
  const result = jobs.finish(status.created + seq);
  expect(new Ledger(db).totals(status.shiftId)).toEqual(totals);
  expect(result.heldRequest).toEqual({
    slot: 171,
    provider: "tirion",
    startedSeq: seq - 1,
  });
  expect(result.inconclusive).toBe(1);
  expect(result.abandoned).toBe(0);
  expect(result.jobs.at(-1)?.end).toBe(status.created + seq - 2);
  expect(jobs.receipts.has("171.engineer")).toBeFalse();
});
