import { z } from "zod";
import { target } from "../../../contracts/src";
import {
  fork,
  path,
  positive,
  sha,
  state,
  type Expected,
  type Get,
  type State,
} from "./models";

const project = target.sonarProject;
const rule = z.string().regex(/^(?:typescript|javascript):S[1-9][0-9]{0,5}$/);
const finding = z.strictObject({ path, rule, line: positive });
export const sonarSchema = z.strictObject({
  status: state,
  revision: sha.nullable(),
  url: z.string(),
  findings: z.array(finding).max(8),
});
export const dashboard = (pr: number) =>
  `https://sonarcloud.io/dashboard?id=${project}&pullRequest=${pr}`;
const metadata = z.object({
  branch: z.string(),
  target: z.string(),
  base: z.string(),
  url: z.string(),
});
const analysis = metadata.extend({
  commit: z.object({ sha }),
  status: z.object({ qualityGateStatus: z.string() }),
  analysisDate: z.string().min(1),
});

async function lookup(e: Expected, get: Get) {
  const raw = await get("project_pull_requests/list?project=" + project);
  const rows = z
    .object({ pullRequests: z.array(z.looseObject({ key: z.string() })) })
    .parse(raw)
    .pullRequests.filter((row) => row.key === String(e.pr));
  if (rows.length > 1) throw Error();
  const row = rows[0];
  if (!row) return;
  if (!("commit" in row || "analysisDate" in row || "status" in row))
    return { ...metadata.parse(row), commit: null };
  return analysis.parse(row);
}

type Lines = { first: number; last: number };
async function findings(e: Expected, get: Get, lines: Lines) {
  const raw = await get(
    `issues/search?componentKeys=${project}&pullRequest=${e.pr}&resolved=false&ps=100`,
  );
  const { paging, issues } = z
    .object({
      paging: z.object({
        pageIndex: z.literal(1),
        total: z.int().nonnegative(),
      }),
      issues: z.array(z.unknown()).max(100),
    })
    .parse(raw);
  if (paging.total !== issues.length) throw Error();
  const [path] = e.paths;
  const issue = z.object({
    project: z.literal(project),
    component: z.literal(project + ":" + path),
    pullRequest: z.literal(String(e.pr)).optional(),
    status: z.enum(["OPEN", "REOPENED"]),
    issueStatus: z.literal("OPEN").optional(),
    resolution: z.null().optional(),
    rule,
    line: positive.min(lines.first).max(lines.last),
  });
  return issues
    .flatMap((raw) => {
      const { data } = issue.safeParse(raw);
      return data ? [{ path, rule: data.rule, line: data.line }] : [];
    })
    .slice(0, 8);
}

export async function quality(
  e: Expected,
  check: State,
  get: Get,
  lines?: Lines,
) {
  const row = await lookup(e, get);
  const result = (status: State, findings: z.infer<typeof finding>[] = []) => ({
    status,
    revision: row?.commit?.sha ?? null,
    url: dashboard(e.pr),
    findings,
  });
  if (check === "unavailable") return result("unavailable");
  if (!row) return result("missing");
  if (
    row.url !== `${fork}/pull/${e.pr}` ||
    row.target !== target.branch ||
    row.base !== target.branch ||
    row.branch !== e.branch
  )
    return result("stale");
  if (!row.commit) return result("pending");
  if (row.commit.sha !== e.head) return result("stale");
  if (check !== "ready" && check !== "failed") return result(check);
  const gate = row.status.qualityGateStatus;
  if (check === "ready" && gate === "OK") return result("ready");
  if (check !== "failed" || gate !== "ERROR") return result("unavailable");
  if (!lines) return result("failed");
  const matches = await findings(e, get, lines);
  // Issues have no commit ID. A new analysis during lookup invalidates all repair evidence.
  if (JSON.stringify(row) !== JSON.stringify(await lookup(e, get)))
    return result("stale");
  return result("failed", matches);
}
