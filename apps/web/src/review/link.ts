import type { Report } from "../../../runner/src/report";

export type Publication = Report["checks"]["publications"][number];

export function latestPublished(
  publications: readonly Publication[],
): Map<number, Publication> {
  const latest = new Map<number, Publication>();
  for (const row of publications) {
    if (row.preWrite !== true) latest.set(row.slot, row);
  }
  return latest;
}

export function latestPublication(publication: Publication, report: Report) {
  const latest = latestPublished(report.checks.publications).get(
    publication.slot,
  );
  return latest?.key === publication.key ? latest : undefined;
}

export function reviewLink(
  publication: Publication,
  report: Report,
): string | null {
  const { plan, checks } = report;
  const { pr, state, head, branch, gate } = publication;
  if (
    publication.preWrite === true ||
    plan.output !== "draft" ||
    checks.output !== "draft" ||
    checks.shiftId !== report.shiftId ||
    plan.target.owner !== "tutankhAman" ||
    plan.target.repo !== "date-fns" ||
    pr === null ||
    !Number.isSafeInteger(pr) ||
    pr <= 0 ||
    state === "closed" ||
    state === "merged"
  )
    return null;

  const url = `https://github.com/tutankhAman/date-fns/pull/${pr}`;
  const latest = latestPublication(publication, report);
  if (
    !latest ||
    latest.round !== publication.round ||
    latest.head !== head ||
    latest.pr !== pr ||
    latest.state !== state ||
    latest.url !== url ||
    publication.url !== url ||
    latest.evidenceDigest !== publication.evidenceDigest
  )
    return null;

  if (
    gate &&
    (gate.status !== state ||
      gate.head !== head ||
      gate.branch !== branch ||
      gate.pr !== pr ||
      gate.url !== url)
  )
    return null;

  return url;
}
