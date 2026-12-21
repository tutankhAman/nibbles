import { expect, test } from "bun:test";
import { publication } from "../../adapters/src/fork/identity";
import { gateSchema, type Gate } from "../../adapters/src/gate";
import { workflows } from "../../adapters/src/gate/actions";
import { dashboard } from "../../adapters/src/gate/sonar";
import { digest, target } from "../../contracts/src";
import { example } from "./bundle/example";
import { appendDiff, group, regenerate } from "./change/candidate";
import { pair, source } from "./change/fixtures";
import { replay } from "./change/replay";
import { changeSchema, type Change } from "./change/schema";
import { repairable } from "./repair";

async function setup() {
  const { study, originalTest, testSource, patch, test } = await example();
  const entries = group([study]);
  const mutationIds = entries.map((e) => e.mutation.id);
  const head = "d".repeat(40);
  const change = changeSchema.parse({
    version: 1,
    base: target.baseSha,
    parent: target.baseSha,
    head,
    module: study.module,
    timezone: study.timezone,
    path: patch.path,
    diff: appendDiff(patch.path, originalTest, testSource),
    titles: [patch.title],
    mutationIds,
    beforeDigest: digest(originalTest),
    afterDigest: digest(testSource),
    proofs: await replay(entries, originalTest, testSource, test),
  });
  const issue = { path: patch.path, line: 4, rule: "typescript:S1234" };
  const gate = gateSchema.parse({
    pr: 1,
    head,
    branch: publication(mutationIds).branch,
    status: "failed",
    url: "https://github.com/tutankhAman/date-fns/pull/1",
    checks: workflows.map(([name], i) => ({
      name,
      status: "ready",
      runId: i + 1,
      attempt: 1,
    })),
    sonar: {
      status: "failed",
      url: dashboard(1),
      revision: head,
      findings: [issue],
    },
  });
  return { study, originalTest, testSource, test, patch, change, issue, gate };
}

test("a grouped publication is left for review even if all proofs pass", async () => {
  const { study, change, gate } = await setup();
  const { studies, originalTest } = await pair();
  const entries = group(studies);
  const combined = regenerate(entries, originalTest, source);
  const proofs = await replay(
    entries,
    originalTest,
    combined,
    async (_, options) => {
      if (!options?.testSource) return study.baseline;
      if (options.mutation)
        return {
          ...study.baseline,
          outcome: "assertion",
          passed: 2,
          failed: 1,
        };
      return { ...study.baseline, passed: 3 };
    },
  );
  const mutationIds = entries.map((e) => e.mutation.id);
  const grouped = changeSchema.parse({
    ...change,
    mutationIds,
    proofs,
    titles: entries.map((e) => e.patch.title),
    afterDigest: digest(combined),
    diff: appendDiff(change.path, originalTest, combined),
  });
  const branch = publication(mutationIds).branch;
  for (const item of studies)
    expect(repairable(item, grouped, { ...gate, branch }, 1)).toBeFalse();
});

test("only two attempts and evidence from the published mutation qualify for repair", async () => {
  const { study, change, gate } = await setup();
  for (const n of [1, 2]) expect(repairable(study, change, gate, n)).toBeTrue();
  for (const n of [0, -1, 1.5, 3, NaN])
    expect(repairable(study, change, gate, n)).toBeFalse();
  expect(repairable({ ...study, finding: null }, change, gate, 1)).toBeFalse();
  const [proof] = change.proofs;
  for (const patch of [
    { timezone: "Europe/Paris" },
    { head: "f".repeat(40) },
    { beforeDigest: digest("other") },
    { diff: change.diff.replace("-2,0 +3", "-1,0 +2") },
    ...["studyDigest", "proofDigest", "patchId", "testId", "mutationId"].map(
      (k) => ({ proofs: [{ ...proof, [k]: digest("other") }] }),
    ),
  ])
    expect(
      repairable(study, { ...change, ...patch } as Change, gate, 1),
    ).toBeFalse();
});

test("stale, non-actionable and unrelated findings cannot authorize a repair", async () => {
  const { study, change, gate, issue } = await setup();
  const { sonar, checks } = gate;
  const issues = (...rows: unknown[]) => ({
    sonar: { ...sonar, findings: rows },
  });
  expect(
    repairable(
      study,
      change,
      {
        ...gate,
        sonar: { ...sonar, findings: [issue, { ...issue, line: 5 }] },
      },
      1,
    ),
  ).toBeTrue();
  for (const patch of [
    { branch: "nibbles/" + "0".repeat(64) },
    { status: "stale" },
    { sonar: { ...sonar, revision: "e".repeat(40) } },
    { checks: [{ ...checks[0], status: "failed" }, ...checks.slice(1)] },
    issues(),
    issues({ ...issue, line: 2 }),
    issues({ ...issue, line: 80 }),
    issues({ ...issue, rule: "private" }),
    issues({ ...issue, message: "private" }),
    issues(issue, { ...issue, path: "pkgs/core/src/isBefore/test.ts" }),
  ])
    expect(
      repairable(study, change, { ...gate, ...patch } as Gate, 1),
    ).toBeFalse();
});
