import { target, type Base } from "../../../contracts/src";
import { expected, owner, merge, pull, files } from "./example";
const observed = [
  ["Browser tests", 462197516, "browser_tests.yaml"],
  ["Code quality", 462197520, "code_quality.yaml"],
  ["Node.js tests", 462197523, "node_tests.yaml"],
  ["Smoke tests", 462197527, "smoke_tests.yaml"],
  ["Time zone tests", 462197529, "tz_tests.yaml"],
] as const;

export function records(base: Base = target.baseSha) {
  const link = { ...owner, base: { ...owner.base, sha: base } };
  const requests: string[] = [];
  const common = {
    head_sha: expected.head,
    status: "completed",
    conclusion: "success",
    pull_requests: [link],
  };
  const runs = observed.map(([name, workflow_id, path], i) => ({
    ...common,
    id: 10 + i,
    name,
    workflow_id,
    path: ".github/workflows/" + path,
    event: "pull_request",
    run_attempt: 1,
    repository: { id: target.repoId },
    head_repository: { id: target.repoId },
    head_branch: expected.branch,
    check_suite_id: 20 + i,
  }));
  const checks = runs.map((r, i) => ({
    ...common,
    id: 30 + i,
    app: { id: 15368 },
    check_suite: { id: r.check_suite_id },
    name: "tests",
    details_url: `https://github.com/tutankhAman/date-fns/actions/runs/${r.id}/job/${30 + i}`,
  }));
  checks.push({
    ...common,
    id: 35,
    app: { id: 12526 },
    check_suite: { id: 25 },
    name: "SonarCloud Code Analysis",
    details_url:
      "https://sonarcloud.io/dashboard?id=tutankhAman_date-fns&pullRequest=1",
  });
  const data = {
    requests,
    runs,
    checks,
    links: [link],
    truncated: false,
    pull: { ...pull, ...link },
    files,
    parents: [{ sha: String(base) }, { sha: expected.head }],
    job: { ...checks[0], run_id: 10, run_attempt: 2 },
    async github(path: string): Promise<unknown> {
      requests.push(path);
      if (path === "pulls/1") return data.pull;
      if (path === "pulls/1/files?per_page=100") return data.files;
      if (path.startsWith("actions/runs?"))
        return {
          total_count: runs.length + Number(data.truncated),
          workflow_runs: runs,
        };
      if (path.includes("/check-runs?")) {
        const check_runs = checks.filter((c) =>
          path.startsWith("commits/" + c.head_sha + "/"),
        );
        return { total_count: check_runs.length, check_runs };
      }
      if (path === "commits/" + merge)
        return { sha: merge, parents: data.parents };
      if (path.includes("/pulls?")) return data.links;
      if (path.includes("/jobs?")) return { total_count: 1, jobs: [data.job] };
      throw Error("unknown fixture endpoint");
    },
  };
  return data;
}
