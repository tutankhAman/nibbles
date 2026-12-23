import { describe, expect, test } from "bun:test";
import {
  projectReport,
  type FindingsQuery,
  type Proof,
} from "../../runner/src/report";
import { recording } from "../../runner/src/report/recordings";
import { reviewedSamples } from "../sample-data";
import { completedWithWarnings, sampleReader } from "./sample";

const samples = reviewedSamples();
const reader = sampleReader(samples);
const fixtures = [
  { name: "draft", count: 63 },
  { name: "recovery", count: 52 },
] as const;

function sampleAt(index: number) {
  const sample = samples[index];
  if (!sample) throw new Error(`Missing reviewed sample ${index}`);
  return sample;
}

describe("reviewed samples", () => {
  test("contains only the reviewed draft and recovery, in order", () => {
    expect(samples).toHaveLength(2);
    expect(samples.map(({ status }) => status.shiftId)).toEqual(
      fixtures.map(({ name }) => recording(name).status.shiftId),
    );
  });

  for (const [index, { name, count }] of fixtures.entries()) {
    test(`${name} preserves the complete ordered recording and report`, () => {
      const fixture = recording(name);
      const production = projectReport(fixture.input);
      const sample = sampleAt(index);
      const { status, report, events, rows } = sample;
      expect(reader.get(status.shiftId)).toEqual(sample);
      expect(status).toEqual(fixture.status);
      expect(report).toEqual(production.report);
      expect(events).toHaveLength(count);
      expect(events).toEqual(fixture.events);
      expect(events.map(({ seq }) => seq)).toEqual(
        Array.from({ length: count }, (_, i) => i + 1),
      );
      expect(report.shiftId).toBe(status.shiftId);
      expect(report.revision).toBe(status.revision);
      expect(events.at(-1)?.seq).toBe(report.cursor);
      expect(status.latest?.seq).toBe(report.cursor);
      expect(rows).toHaveLength(20);
      expect(rows).toEqual(production.findings({ offset: 0, limit: 20 }).items);
    });

    test(`${name} has exactly one matching production proof per row`, () => {
      const { status, rows, proofs } = sampleAt(index);
      const production = projectReport(recording(name).input);
      expect(proofs).toHaveLength(rows.length);
      const keys = new Set<string>();
      for (const { slot, mutationId } of rows) {
        keys.add(`${slot}:${mutationId}`);
        const matches = proofs.filter(
          (proof: Proof) =>
            proof.slot === slot && proof.mutationId === mutationId,
        );
        expect(matches).toHaveLength(1);
        const proof: Proof = reader.proof(status.shiftId, slot, mutationId);
        expect(proof).toEqual(matches[0]);
        expect(proof).toEqual(production.proof(slot, mutationId));
        expect(proof.shiftId).toBe(status.shiftId);
      }
      expect(keys.size).toBe(rows.length);
    });
  }

  test("draft checks are unavailable and recovery evidence is local", () => {
    const draft = sampleAt(0);
    const recovery = sampleAt(1);
    expect(draft.report.checks.publications).toHaveLength(1);
    expect(draft.report.checks.publications[0]?.gate?.status).toBe(
      "unavailable",
    );
    expect(recovery.report.checks.publications).toHaveLength(0);
    expect(recovery.rows.some(({ review }) => review === "local")).toBe(true);
    expect(
      recovery.rows.every(
        ({ review }) => review === "none" || review === "local",
      ),
    ).toBe(true);
  });
});

describe("sample reader", () => {
  test("matches production findings for metrics and pagination", () => {
    const production = projectReport(recording("draft").input);
    const { status, rows } = sampleAt(0);
    const queries: FindingsQuery[] = [
      { offset: 0, limit: 20 },
      { offset: 1, limit: 2 },
    ];
    for (const metric of ["review", "verified", "gaps"] as const) {
      queries.push(
        { metric, offset: 0, limit: 20 },
        { metric, offset: 1, limit: 2 },
      );
    }
    for (const query of queries) {
      expect(reader.findings(status.shiftId, query)).toEqual(
        production.findings(query),
      );
    }
    expect(
      reader.findings(status.shiftId, { offset: 1, limit: 2 }).items,
    ).toEqual(rows.slice(1, 3));
  });

  test("rejects absent proof coordinates and unrecognized shifts", () => {
    const { status, rows } = sampleAt(0);
    const row = rows[0];
    if (!row) throw new Error("Missing draft finding");
    const { slot, mutationId } = row;
    const missingSlot = Math.max(...rows.map((entry) => entry.slot)) + 1;
    const missingId = "0".repeat(64);
    expect(rows.some((entry) => entry.mutationId === missingId)).toBe(false);
    expect(() =>
      reader.proof(status.shiftId, missingSlot, mutationId),
    ).toThrow();
    expect(() => reader.proof(status.shiftId, slot, missingId)).toThrow();
    const unknown = "unrecognized-shift";
    expect(() => reader.get(unknown)).toThrow();
    expect(() => reader.findings(unknown, { offset: 0, limit: 2 })).toThrow();
    expect(() => reader.proof(unknown, slot, mutationId)).toThrow();
  });

  test("exposes only read operations", () => {
    expect(Object.keys(reader).sort()).toEqual(["findings", "get", "proof"]);
  });
  test("proofs from the other recording never substitute for a missing proof", () => {
    const [first, second] = samples;
    const similar = sampleReader([{ ...first, proofs: second.proofs }]);
    const row = first.rows[0];
    expect(
      second.rows.some(
        (r) => r.slot === row.slot && r.mutationId === row.mutationId,
      ),
    ).toBeTrue();
    expect(() =>
      similar.proof(first.status.shiftId, row.slot, row.mutationId),
    ).toThrow();
  });
});

test("a deadline failure needs a matching post-closure cleanup event for the warning label", () => {
  const report = {
    ...samples[0].report,
    state: "failed" as const,
    reason: "deadline" as const,
    ended: 1000,
  };
  const cleanup = { seq: report.cursor + 1, at: new Date(2000).toISOString() };
  expect(completedWithWarnings({ report, cleanup })).toBe(true);
  expect(completedWithWarnings({ report })).toBe(false);
  expect(
    completedWithWarnings({
      report,
      cleanup: { ...cleanup, seq: report.cursor },
    }),
  ).toBe(false);
  expect(
    completedWithWarnings({ report: { ...report, reason: "scope" }, cleanup }),
  ).toBe(false);
  expect(
    completedWithWarnings({ report: { ...report, ended: 3000 }, cleanup }),
  ).toBe(false);
});
