import type { Report } from "../../../runner/src/report";

export type Publication = Report["checks"]["publications"][number];

export function latestPublication(publication: Publication, report: Report) {
  return report.checks.publications.findLast(
    (row) => row.slot === publication.slot && row.key === publication.key,
  );
}

export function reviewLink(
  publication: Publication,
  report: Report,
): string | null {
  const { plan, checks } = report;
  const { pr, state, head, branch, gate } = publication;
  if (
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
