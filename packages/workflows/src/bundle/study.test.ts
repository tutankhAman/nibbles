import { expect, test } from "bun:test";
import { digest, forkBase, makeMutation, target } from "../../../contracts/src";
import { example } from "./example";
import { confirmsScan, parseStudy } from "./study";

const { study } = await example();
const { baseline, signals, mutations } = study;
const [selected, hidden] = mutations;
const finding = study.finding!;
const proposal = study.proposal!;
const absent = {
  ...study,
  proposal: null,
  finding: null,
  timezone: "Asia/Kolkata",
  baseline: { ...baseline, passed: 9, skipped: 2 },
};
function invalid(input: unknown) {
  expect(() => {
    parseStudy(input);
  }).toThrow(/^Invalid study$/);
}

test("links both proposal and finding to the exact surviving record", () => {
  for (const change of [
    { proposal: null },
    { finding: null },
    { mutations: [hidden] },
    { mutations: [{ ...selected, status: "Killed" }] },
    { mutations: [{ ...selected, reportId: "other" }] },
  ])
    invalid({ ...study, ...change });
  const killed = { ...selected, status: "Killed" };
  invalid({
    ...study,
    mutations: [killed],
    finding: {
      ...finding,
      mutation: killed,
      proof: { ...finding.proof, verdict: "rejected" },
    },
  });
});

test("checks literal output, title and proposal accounting", () => {
  for (const change of [
    { proposal: { ...proposal.proposal, expected: true } },
    { model: "other" },
    { usage: { ...proposal.usage, coveredUsdMicros: -1 } },
    { usage: { ...proposal.usage, inputTokens: 0.5 } },
  ])
    invalid({ ...study, proposal: { ...proposal, ...change } });
  invalid({
    ...study,
    finding: { ...finding, patch: { ...finding.patch, title: "another test" } },
  });
});

test("requires the same baseline and safe details even for partial proofs", () => {
  for (const change of [
    { detail: "other" },
    { passed: 4 },
    { skipped: 1 },
    { reportDigest: digest("another") },
  ])
    invalid({ ...study, baseline: { ...baseline, ...change } });
  const [first, next] = finding.proof.runs;
  for (const runs of [
    [],
    [{ ...first, stage: "clean" }],
    [first, { ...next, detail: "a\u2028b" }],
  ])
    invalid({
      ...study,
      finding: {
        ...finding,
        proof: { ...finding.proof, verdict: "rejected", runs },
      },
    });
});

const holdout = { mutationId: hidden.id, outcome: "already-detected" } as const;
test("accepts only a different population member for holdout", () => {
  const result = { ...study, holdout };
  expect(parseStudy(result)).toEqual(result);
  for (const mutationId of [selected.id, digest("missing")])
    invalid({ ...study, holdout: { ...holdout, mutationId } });
  invalid({ ...absent, holdout });
});

const original = {
  failed: false,
  numRuns: 100,
  counterexample: null,
  reportDigest: digest("pass"),
};
const mutant = {
  ...original,
  failed: true,
  numRuns: 1,
  counterexample: { start: -8640000000000000, end: 8639999999999999 },
};
const property = { seed: 1729, original, mutant };
test("accepts bounded interval samples with a reproducible seed", () => {
  const result = { ...study, property };
  expect(parseStudy(result)).toEqual(result);
  invalid({ ...absent, property });
  invalid({ ...study, property: { ...property, seed: 0 } });
  for (const sample of [
    { ...original, numRuns: 99 },
    { ...original, failed: true },
    { ...mutant, failed: false },
    { ...mutant, numRuns: 0 },
    { ...mutant, numRuns: 101 },
    { ...mutant, reportDigest: "bad" },
  ])
    invalid({ ...study, property: { ...property, original: sample } });
  for (const [start, end] of [
    [3, 2],
    [0, 0.5],
    [-8640000000000001, 0],
    [0, 8640000000000000],
    [0, Infinity],
  ])
    invalid({
      ...study,
      property: {
        ...property,
        mutant: { ...mutant, counterexample: { start, end } },
      },
    });
});

test("allows a survivor without a finding", () => {
  expect(parseStudy(absent)).toEqual(absent);
});

const pinned = {
  ...signals,
  status: "available" as const,
  revision: forkBase,
  coverage: 72,
};
const control = { mutationId: hidden.id, run: absent.baseline };
const survivor = {
  mutationId: selected.id,
  run: {
    ...baseline,
    failed: 1,
    outcome: "failed" as const,
    detail: "Expected test result not observed",
  },
};
const local = {
  ...absent,
  signals: pinned,
  focus: "calendar" as const,
  localScan: { control, survivor },
};

test("a local rerun confirms only the original outcome with the same test population", () => {
  const base = absent.baseline;
  const failed = { ...base, outcome: "failed" as const, passed: 7, failed: 2 };
  expect(confirmsScan("control", base, failed)).toBeTrue();
  expect(confirmsScan("survivor", base, base)).toBeTrue();
  expect(confirmsScan("survivor", base, failed)).toBeFalse();
  expect(confirmsScan("control", base, base)).toBeFalse();
  for (const change of [
    { passed: 8 },
    { skipped: 1 },
    { outcome: "timeout" as const },
    { failed: 1 },
    { outcome: "invalid" as const },
  ]) {
    expect(confirmsScan("survivor", base, { ...base, ...change })).toBeFalse();
    expect(confirmsScan("control", base, { ...failed, ...change })).toBeFalse();
  }
  expect(
    confirmsScan("control", base, { ...base, outcome: "failed" }),
  ).toBeFalse();
});

test("local scans preserve contradictory reruns without claiming a test or proof", () => {
  expect(parseStudy(local)).toEqual(local);
  for (const change of [
    { focus: "boundary" },
    { signals },
    { signals: { ...pinned, coverage: null } },
    { signals: { ...pinned, revision: target.baseSha } },
    { proposal },
    { finding, proposal, baseline },
    { holdout },
    { property },
    { localScan: null },
    { localScan: { control } },
    { localScan: { control, survivor, private: true } },
    { localScan: { control: survivor, survivor: control } },
    { localScan: { control: null, survivor } },
    { localScan: { control, survivor: null } },
    { mutations: [hidden] },
    { mutations: [selected] },
  ])
    invalid({ ...local, ...change });
});

test("a local rerun must reference the deterministic candidate and a safe observation", () => {
  const extraKilled = makeMutation({ ...hidden, replacement: "other" });
  const extraSurvivor = makeMutation({
    ...selected,
    operator: "ArithmeticOperator",
  });
  const mutated = {
    ...local,
    mutations: [selected, extraKilled, hidden, extraSurvivor],
  };
  const first = [extraKilled.id, hidden.id].sort()[0];
  const expected = {
    control: { ...control, mutationId: first },
    survivor: { ...survivor, mutationId: extraSurvivor.id },
  };
  expect(parseStudy({ ...mutated, localScan: expected }).localScan).toEqual(
    expected,
  );
  for (const localScan of [
    { ...expected, survivor },
    {
      ...expected,
      control: {
        ...control,
        mutationId: [extraKilled.id, hidden.id].sort()[1],
      },
    },
  ])
    invalid({ ...mutated, localScan });
  for (const change of [
    { failed: -1 },
    { passed: 1.5 },
    { skipped: -1 },
    { detail: "private" },
    { detail: "src/isAfter/test.ts:2:3 · expected true to be false" },
    { reportDigest: "bad" },
    { extra: "private" },
    { outcome: "passed", failed: 1 },
  ])
    invalid({
      ...local,
      localScan: {
        survivor,
        control: { ...control, run: { ...control.run, ...change } },
      },
    });
});

test("rejects malformed study fields without leaking input", () => {
  invalid(null);
  for (const change of [
    { extra: "private" },
    { version: 2 },
    { shiftId: "bad" },
    { timezone: "+05:30" },
    { timezone: "Not/AZone" },
    { focus: "other" },
    { signals: { ...signals, issues: 1 } },
    { reportDigest: "A".repeat(64) },
    { baseline: { ...baseline, passed: 0 } },
    { baseline: { ...baseline, failed: 1 } },
    { baseline: { ...baseline, outcome: "failed" } },
    { baseline: { ...baseline, detail: "a\nb" } },
    { baseline: { ...baseline, detail: "x".repeat(4096) } },
  ])
    invalid({ ...absent, ...change });
});

test("hydrates a verified finding and its proposal", () => {
  expect(parseStudy(study)).toEqual(study);
});

test("requires unique mutations from one module and revision", () => {
  for (const other of [
    selected,
    makeMutation({ ...hidden, module: "isAfter" }),
    makeMutation({ ...hidden, sourceDigest: digest("different") }),
  ])
    invalid({ ...absent, mutations: [selected, other] });
});

test("accepts truncated rejected and inconclusive evidence", () => {
  for (const verdict of ["rejected", "inconclusive"] as const) {
    const proof = {
      ...finding.proof,
      verdict,
      reason:
        verdict === "rejected"
          ? "survivor: failed"
          : "survivor: invalid evidence",
      runs: finding.proof.runs.slice(0, 2),
    };
    const result = { ...study, finding: { ...finding, proof } };
    expect(parseStudy(result)).toEqual(result);
  }
});

test("recognizes only the selected module's sanitized assertion evidence", () => {
  const proof = finding.proof;
  const message = (value: string) => ({
    ...study,
    finding: {
      ...finding,
      proof: {
        ...proof,
        runs: proof.runs.map((r) =>
          r.stage === "changed" ? { ...r, detail: value } : r,
        ),
      },
    },
  });
  const frame = "src/isWithinInterval/test.ts:126:57 · ";
  for (const label of [
    "expected true to be false",
    "expected -3.5 to be 3",
    "Added assertion failed",
  ]) {
    const candidate = message(frame + label);
    expect(parseStudy(candidate)).toEqual(candidate);
  }
  for (const detail of [
    "Bearer example-only",
    "src/isAfter/test.ts:22:17 · Added assertion failed",
    frame + "expected token to be false",
    frame + "expected true to be false · extra",
    frame + "unexpected",
  ])
    invalid(message(detail));
  invalid({
    ...absent,
    baseline: { ...baseline, detail: "/private/worktree/secret" },
  });
  invalid({
    ...study,
    finding: { ...finding, proof: { ...proof, reason: "private path" } },
  });
});

test("a failed proof cannot claim supplemental results, and a holdout must be executable", () => {
  const blocked = {
    ...study,
    finding: {
      ...finding,
      proof: {
        ...finding.proof,
        verdict: "inconclusive" as const,
        reason: "survivor: timeout",
        runs: finding.proof.runs.slice(0, 1),
      },
    },
  };
  expect(parseStudy(blocked)).toEqual(blocked);
  invalid({ ...blocked, property });
  invalid({ ...blocked, holdout });
  for (const status of ["Invalid", "Timeout", "Ignored", "NoCoverage"]) {
    invalid({
      ...study,
      holdout,
      mutations: [selected, { ...hidden, status }],
    });
  }
});
