import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  parseStudy,
  type Study,
} from "../../../../packages/workflows/src/bundle";
import { Population, page } from "./population";
import { summarySchema } from "./schema";

function from(name: "recovery" | "interval" | "draft") {
  const path = join(
    import.meta.dir,
    "../../../../examples",
    name,
    "study.json",
  );
  return parseStudy(JSON.parse(readFileSync(path, "utf8")).study);
}
const sample = from("recovery");
const verified = sample.finding!;
test("contradictory reruns flag the original scan without inventing a new detection", () => {
  const p = new Population();
  const killed = sample.mutations.find((m) => m.status === "Killed")!;
  const survivor = verified.mutation;
  const study = noTest([killed, survivor]);
  p.add(0, study, "none");
  p.add(
    1,
    {
      ...study,
      timezone: "Europe/Paris",
      localScan: {
        control: { mutationId: killed.id, run: study.baseline },
        survivor: {
          mutationId: survivor.id,
          run: { ...study.baseline, outcome: "timeout" },
        },
      },
    },
    "none",
  );
  const { summary, rows } = p.finish();
  expect(summary).toMatchObject({
    testsAdded: 0,
    detected: 0,
    needsReview: 2,
    killed: 1,
    survived: 1,
  });
  expect(rows.map((row) => row.review)).toEqual(["attention", "attention"]);
  expect(p.observations(killed.id)[1].confirmed).toBeFalse();
  expect(p.localScans).toEqual({
    studies: 1,
    controls: 1,
    survivors: 1,
    unconfirmed: 2,
  });
});
const limit = { offset: 0, limit: 100 };
function noTest(mutations: Study["mutations"]) {
  return parseStudy({
    ...sample,
    mutations,
    finding: null,
    holdout: null,
    property: null,
    proposal: null,
  });
}

test("one survivor can have several verified tests across zones, even with identical titles", () => {
  const p = new Population();
  p.add(0, sample, "local");
  p.add(1, { ...from("draft"), timezone: "Europe/Paris" }, "pending");
  p.add(2, { ...from("interval"), timezone: "Asia/Kolkata" }, "ready");
  const { rows, summary, highlights } = p.finish();
  expect(summarySchema.parse(summary)).toMatchObject({
    total: 20,
    eligible: 20,
    testsAdded: 2,
    detected: 1,
    killed: 19,
    survived: 1,
    before: 95,
    after: 100,
    remaining: 0,
    needsReview: 0,
  });
  expect(highlights).toEqual([rows[0]]);
  expect(rows[0]).toMatchObject({
    mutationId: verified.mutation.id,
    slot: 2,
    zones: 3,
    review: "ready",
    verdict: "verified",
  });
  expect(p.observations(verified.mutation.id).map((o) => o.timezone)).toEqual([
    "UTC",
    "Europe/Paris",
    "Asia/Kolkata",
  ]);
  expect(page(rows, { ...limit, metric: "verified" }).total).toBe(1);
  expect(page(rows, { ...limit, metric: "gaps" }).items).toEqual([rows[0]]);
  expect(
    page(rows, { ...limit, review: "local", metric: "gaps" }).items,
  ).toEqual([]);
  expect(page(rows, { ...limit, module: "getMonth" }).total).toBe(0);
  expect(page(rows, { ...limit, metric: "tested" }).total).toBe(20);
  expect(
    page(rows, { ...limit, outcome: "Killed", offset: 2, limit: 3 }),
  ).toEqual({ offset: 2, total: 19, items: rows.slice(3, 6) });
});

test.each(["attention", "pending"] as const)(
  "draft marked %s remains visible alongside a verified local proof in either zone order",
  (review) => {
    for (const draftSlot of [0, 1]) {
      const population = new Population();
      for (const slot of [0, 1]) {
        if (slot === draftSlot) population.add(slot, from("draft"), review);
        else
          population.add(
            slot,
            { ...sample, timezone: "Europe/Paris" },
            "local",
          );
      }

      const { summary, rows, highlights } = population.finish();
      expect(highlights).toMatchObject([
        { slot: draftSlot, review, zones: 2, verdict: "verified" },
      ]);
      expect(summary.needsReview).toBe(review === "attention" ? 1 : 0);
      expect(page(rows, { ...limit, review }).items).toEqual(highlights);
      expect(page(rows, { ...limit, metric: "review" }).total).toBe(
        summary.needsReview,
      );
    }
  },
);

test("contradictory zone outcomes leave both denominators and keep local proof", () => {
  const p = new Population();
  const other = noTest(
    sample.mutations.map((m) => ({ ...m, status: "Killed" })),
  );
  p.add(0, other, "local");
  p.add(1, { ...sample, timezone: "Europe/Paris" }, "local");
  const { summary, rows } = p.finish();
  expect(summarySchema.parse(summary)).toMatchObject({
    total: 20,
    mixed: 1,
    eligible: 19,
    killed: 19,
    detected: 0,
    testsAdded: 1,
    before: 100,
    after: 100,
    needsReview: 1,
  });
  expect(page(rows, { ...limit, metric: "review" }).items).toMatchObject([
    { outcome: "Mixed", slot: 1, review: "attention" },
  ]);
  expect(page(rows, { ...limit, metric: "verified" }).total).toBe(1);
});

test("a timeout, invalid change or ignored mutation cannot raise either score", () => {
  const p = new Population();
  const omitted = noTest(
    (["Timeout", "Invalid", "Ignored"] as const).map((status, i) => ({
      ...sample.mutations[i],
      status,
    })),
  );
  p.add(0, omitted, "local");
  expect(summarySchema.parse(p.finish().summary)).toMatchObject({
    total: 3,
    before: null,
    after: null,
    timeout: 1,
    invalid: 1,
    ignored: 1,
    needsReview: 2,
  });
  p.add(
    1,
    {
      ...noTest([{ ...sample.mutations[3], status: "NoCoverage" }]),
      timezone: "Europe/Paris",
    },
    "local",
  );
  expect(p.finish().summary).toMatchObject({
    eligible: 1,
    before: 0,
    after: 0,
    uncovered: 1,
    needsReview: 3,
  });
});

test.each(["rejected", "inconclusive"] as const)(
  "proof marked %s stays reviewable",
  (verdict) => {
    const p = new Population();
    const rejected = structuredClone(sample);
    rejected.finding!.proof.verdict = verdict;
    rejected.finding!.proof.reason = "changed: failed";
    rejected.holdout = null;
    rejected.property = null;
    p.add(0, parseStudy(rejected), "local");
    expect(p.finish().summary).toMatchObject({
      remaining: 1,
      testsAdded: 0,
      detected: 0,
      needsReview: 1,
    });
    expect(p.finish().highlights[0]).toMatchObject({
      verdict,
      review: "attention",
    });
  },
);
