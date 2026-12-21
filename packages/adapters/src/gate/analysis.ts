import { target } from "../../../contracts/src";
import { expected } from "./example";
export function analysis() {
  const row = {
    key: "1",
    branch: expected.branch,
    target: "main",
    base: "main",
    url: "https://github.com/tutankhAman/date-fns/pull/1",
    commit: { sha: expected.head },
    status: { qualityGateStatus: "OK" },
    analysisDate: "2026-12-21T09:45:12+0000",
    title: "private",
  };
  const issues = [
    {
      component: target.sonarProject + ":" + expected.paths[0],
      project: String(target.sonarProject),
      pullRequest: "1",
      rule: "typescript:S1234",
      line: 12,
      status: "OPEN",
      message: "private",
    },
  ];
  const requests: string[] = [];
  return {
    row,
    issues,
    requests,
    async sonar(path: string): Promise<unknown> {
      requests.push(path);
      return path.startsWith("issues/")
        ? { paging: { pageIndex: 1, total: issues.length }, issues }
        : { pullRequests: [row] };
    },
  };
}
