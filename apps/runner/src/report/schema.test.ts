import { expect, test } from "bun:test";
import { findingsQuerySchema, findingsPageSchema, proofSchema } from "./schema";
import { example } from "../../../../packages/workflows/src/bundle/example";
import { fingerprint } from "../../../../packages/contracts/src";

test("findings are bounded and paged by validated query fields", () => {
  const good = {
    offset: 0,
    limit: 100,
    module: "isWithinInterval",
    metric: "verified",
    outcome: "Survived",
    review: "local",
  } as const;
  expect(findingsQuerySchema.parse(good)).toEqual(good);
  for (const invalid of [
    { offset: -1 },
    { limit: 101 },
    { limit: 0 },
    { limit: 1.5 },
    { metric: "untrusted" },
    { module: "*" },
    { outcome: "verified" },
    { review: "unknown" },
    { secret: "private" },
  ])
    expect(
      findingsQuerySchema.safeParse({ ...good, ...invalid }).success,
    ).toBeFalse();
});

test("a proof binds its finding to the requested mutation and exposes no proposal", async () => {
  const { study } = await example();
  const {
    shiftId,
    module,
    timezone,
    baseline,
    reportDigest,
    property,
    holdout,
    finding,
  } = study;
  const mutation = study.mutations[0];
  const meta = { version: 1, shiftId, revision: 2, cursor: 10 } as const;
  const data = {
    ...meta,
    slot: 0,
    module,
    timezone,
    mutationId: mutation.id,
    studyRef: fingerprint(study),
    mutation,
    baseline,
    reportDigest,
    property,
    holdout,
    finding,
    observations: [
      {
        slot: 0,
        timezone,
        outcome: mutation.status,
        verdict: finding!.proof.verdict,
        testId: finding!.patch.testId,
      },
    ],
  };
  expect(fingerprint(proofSchema.parse(data))).toBe(fingerprint(data));
  for (const invalid of [
    { version: 2 },
    { observations: [] },
    { observations: [...data.observations, ...data.observations] },
    { observations: [{ ...data.observations[0], slot: 1 }] },
    { observations: [{ ...data.observations[0], outcome: "Mixed" }] },
    { module: "getDate" },
    { mutationId: study.mutations[1].id },
    { proposal: study.proposal },
    { mutation: { ...mutation, reportId: "another-report" } },
    { baseline: { ...baseline, reportDigest: "0".repeat(64) } },
    { mutation: study.mutations[1], mutationId: study.mutations[1].id },
  ])
    expect(proofSchema.safeParse({ ...data, ...invalid }).success).toBeFalse();
  const page = { ...meta, offset: 0, total: 0, items: [] };
  expect(findingsPageSchema.parse(page)).toEqual(page);
  expect(
    findingsPageSchema.safeParse({ ...page, version: 2 }).success,
  ).toBeFalse();
});
