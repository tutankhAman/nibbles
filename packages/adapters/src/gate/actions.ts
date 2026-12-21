import { z } from "zod";
import { target } from "../../../contracts/src";
import {
  fork,
  positive,
  sha,
  state,
  type Expected,
  type Get,
  type State,
} from "./models";
import { associations, association, mappedMerge } from "./snapshot";

export const workflows = [
  ["Browser tests", 462197516, "browser_tests.yaml"],
  ["Code quality", 462197520, "code_quality.yaml"],
  ["Node.js tests", 462197523, "node_tests.yaml"],
  ["Smoke tests", 462197527, "smoke_tests.yaml"],
  ["Time zone tests", 462197529, "tz_tests.yaml"],
] as const;

export const checkSchema = z.strictObject({
  name: z.enum(workflows.map((w) => w[0])),
  status: state,
  runId: positive.nullable(),
  attempt: positive.nullable(),
});
const result = z.object({
  id: positive,
  head_sha: sha,
  status: z.string(),
  conclusion: z.string().nullable(),
});
const repo = z.object({ id: positive });
const run = result.extend({
  workflow_id: positive,
  name: z.string(),
  path: z.string(),
  event: z.string(),
  run_attempt: positive,
  repository: repo,
  head_repository: repo,
  head_branch: z.string(),
  check_suite_id: positive,
  pull_requests: associations,
});
const check = result.extend({
  app: repo,
  check_suite: repo,
  name: z.string(),
  details_url: z.string().nullable(),
  pull_requests: associations,
});
const job = result.extend({
  run_id: positive,
  run_attempt: positive,
  name: z.string(),
});
type Run = z.infer<typeof run>;
type Check = z.infer<typeof check>;

function status({ status, conclusion }: z.infer<typeof result>): State {
  if (status === "completed") {
    if (conclusion === "success") return "ready";
    if (conclusion === "failure") return "failed";
  } else if (
    !conclusion &&
    ["waiting", "requested", "pending", "queued", "in_progress"].includes(
      status,
    )
  )
    return "pending";
  return "unavailable";
}

function page<T extends z.ZodType>(
  raw: unknown,
  key: string,
  item: T,
): z.output<T>[] {
  const count = z
    .object({ total_count: z.int().nonnegative() })
    .parse(raw).total_count;
  return z
    .array(item)
    .max(100)
    .length(count)
    .parse((raw as Record<string, unknown>)[key]);
}

async function tested(r: Run, checks: Check[], github: Get) {
  let jobs = checks.filter(
    (c) =>
      c.app.id === 15368 &&
      c.check_suite.id === r.check_suite_id &&
      c.name === "tests" &&
      c.head_sha === r.head_sha &&
      c.details_url === `${fork}/actions/runs/${r.id}/job/${c.id}`,
  );
  if (r.run_attempt > 1) {
    const data = await github(
      `actions/runs/${r.id}/attempts/${r.run_attempt}/jobs?per_page=100`,
    );
    const [current] = z.tuple([job]).parse(page(data, "jobs", job));
    if (
      current.run_id !== r.id ||
      current.run_attempt !== r.run_attempt ||
      current.head_sha !== r.head_sha ||
      current.name !== "tests"
    )
      return "stale";
    if (status(current) !== "ready") return status(current);
    jobs = jobs.filter((c) => c.id === current.id);
  }
  if (!jobs.length) return "missing";
  return jobs.length === 1 ? status(jobs[0]) : "unavailable";
}

function sonarLink(value: string | null, e: Expected) {
  if (!value) return false;
  const url = new URL(value);
  const p = url.searchParams;
  return (
    url.origin === "https://sonarcloud.io" &&
    url.pathname === "/dashboard" &&
    !url.username &&
    !url.password &&
    !url.hash &&
    p.size === 2 &&
    p.get("id") === target.sonarProject &&
    p.get("pullRequest") === String(e.pr)
  );
}

export async function actions(e: Expected, merge: string | null, github: Get) {
  const load = async (sha: string) =>
    page(
      await github(`commits/${sha}/check-runs?filter=all&per_page=100`),
      "check_runs",
      check,
    ).map((c) => {
      if (c.head_sha !== sha) throw Error();
      return c;
    });
  const [runs, checks] = await Promise.all([
    github(
      `actions/runs?event=pull_request&branch=${encodeURIComponent(e.branch)}&per_page=100`,
    ).then((raw) => page(raw, "workflow_runs", run)),
    load(e.head),
  ]);
  if (merge && runs.some((r) => r.head_sha === merge)) {
    if (!mappedMerge(await github("commits/" + merge), merge, e)) throw Error();
    checks.push(...(await load(merge)));
  }
  if (new Set(checks.map((c) => c.id)).size !== checks.length) throw Error();
  let fallback: Promise<boolean> | undefined;
  const bound = (entry: Run | Check) => {
    if (entry.pull_requests.length) return association(entry.pull_requests, e);
    return (fallback ??= github(
      "commits/" + e.head + "/pulls?per_page=100",
    ).then((raw) => association(associations.parse(raw), e)));
  };
  const verified: Check[] = [];
  for (const c of checks) if (await bound(c)) verified.push(c);

  async function observe([name, id, path]: (typeof workflows)[number]): Promise<
    z.infer<typeof checkSchema>
  > {
    const rows = runs.filter((r) => r.workflow_id === id);
    const current = rows
      .filter((r) => r.head_sha === e.head || r.head_sha === merge)
      .sort((a, b) => b.run_attempt - a.run_attempt);
    const [r] = current;
    if (!r)
      return {
        name,
        status: rows.length ? "stale" : "missing",
        runId: null,
        attempt: null,
      };
    const report = (status: State) => ({
      name,
      status,
      runId: r.id,
      attempt: r.run_attempt,
    });
    if (
      runs.some(
        (row) =>
          row.workflow_id !== id &&
          (row.id === r.id || row.check_suite_id === r.check_suite_id),
      ) ||
      current
        .slice(1)
        .some((row) => row.id !== r.id || row.run_attempt === r.run_attempt)
    )
      return report("unavailable");
    if (
      r.name !== name ||
      r.path !== ".github/workflows/" + path ||
      r.event !== "pull_request" ||
      r.head_branch !== e.branch ||
      r.repository.id !== target.repoId ||
      r.head_repository.id !== target.repoId ||
      !(await bound(r))
    )
      return report("stale");
    return report(
      status(r) === "ready" ? await tested(r, verified, github) : status(r),
    );
  }
  const quality = verified.filter(
    (c) =>
      c.app.id === 12526 &&
      c.name === "SonarCloud Code Analysis" &&
      sonarLink(c.details_url, e),
  );
  let sonar: State = quality.length ? "unavailable" : "missing";
  if (quality.length === 1) sonar = status(quality[0]);
  return { checks: await Promise.all(workflows.map(observe)), sonar };
}
