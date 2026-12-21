import { expect, test } from "bun:test";
import { projectReport, type Report } from "../../../runner/src/report";
import { recording } from "../../../runner/src/report/recordings";
import { reviewLink } from "./link";

const { report } = projectReport(recording("draft").input);
const local = projectReport(recording("recovery").input).report;
const row = report.checks.publications[0]!;
type Publication = typeof row;
function replaced(...publications: Publication[]): Report {
  return { ...report, checks: { ...report.checks, publications } };
}

test("only a current draft publication on the configured fork gets its canonical link", () => {
  expect(reviewLink(row, report)).toBe(
    "https://github.com/tutankhAman/date-fns/pull/1",
  );
  expect(reviewLink(row, local)).toBeNull();
  expect(reviewLink(row, replaced())).toBeNull();
  expect(reviewLink(row, { ...report, shiftId: local.shiftId })).toBeNull();
  for (const state of ["closed", "merged"] as const) {
    const done = { ...row, state, gate: null, gateRef: null };
    expect(reviewLink(done, replaced(done))).toBeNull();
  }
});

test("unsafe destinations, changed identities and inconsistent observations are refused", () => {
  const { url, gate } = row;
  for (const change of [
    { url: "javascript:void(0)" },
    { url: "https://github.com/date-fns/date-fns/pull/1" },
    { url: "https://github.com.evil.invalid/tutankhAman/date-fns/pull/1" },
    { url: url + "?next=other" },
    { url: url + "#fragment" },
    { pr: 2 },
    { pr: null, url: null },
    {
      pr: -1,
      url: "https://github.com/tutankhAman/date-fns/pull/-1",
      gate: null,
    },
    { gate: { ...gate!, url: "https://example.invalid/" } },
    { gate: { ...gate!, head: "b".repeat(40) } },
    { gate: { ...gate!, pr: 2 } },
  ]) {
    const changed = { ...row, ...change };
    expect(reviewLink(changed, replaced(changed))).toBeNull();
  }
});

test("a newer repair supersedes the original link even when its URL is absent", () => {
  const later = {
    ...row,
    round: 1,
    head: "d".repeat(40),
    gate: null,
    gateRef: null,
    state: "draft" as const,
  };
  const repaired = replaced(row, later);
  expect(reviewLink(row, repaired)).toBeNull();
  expect(reviewLink(later, repaired)).toBe(row.url);
  expect(reviewLink(row, replaced(row, { ...later, url: null }))).toBeNull();
});

test("only an explicit stop before push lets the previous revision keep its PR", () => {
  const next = {
    ...row,
    round: 1,
    head: "e".repeat(40),
    state: "prepared" as const,
    gate: null,
    gateRef: null,
  };
  const stopped = { ...next, preWrite: true as const };
  const beforePush = replaced(row, stopped);
  expect(reviewLink(row, beforePush)).toBe(row.url);
  expect(reviewLink(stopped, beforePush)).toBeNull();
  expect(reviewLink(row, replaced(row, next))).toBeNull();
  expect(
    reviewLink(row, replaced(row, { ...next, state: "uncertain" })),
  ).toBeNull();
});
