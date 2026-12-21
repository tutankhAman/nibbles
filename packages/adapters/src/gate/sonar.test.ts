import { expect, test } from "bun:test";
import { target } from "../../../contracts/src";
import { expected, merge } from "./example";
import { quality } from "./sonar";
import { analysis } from "./analysis";

const lines = { first: 12, last: 13 };
test("a clean current Sonar analysis also requires its own passing GitHub check", async () => {
  const data = analysis();
  expect(await quality(expected, "ready", data.sonar, lines)).toEqual({
    status: "ready",
    revision: expected.head,
    findings: [],
    url: "https://sonarcloud.io/dashboard?id=tutankhAman_date-fns&pullRequest=1",
  });
  for (const state of ["failed", "pending", "missing", "unavailable"] as const)
    expect((await quality(expected, state, data.sonar, lines)).status).not.toBe(
      "ready",
    );
  expect(new Set(data.requests)).toEqual(
    new Set(["project_pull_requests/list?project=tutankhAman_date-fns"]),
  );
});

test("missing, stale or unsupported analysis cannot clear or trigger repair", async () => {
  for (const patch of [
    { key: "2" },
    { commit: { sha: merge } },
    { branch: "main" },
    { target: "other" },
    { base: "other" },
    { url: "https://private" },
    { status: { qualityGateStatus: "NONE" } },
    { status: { qualityGateStatus: "ERROR" } },
  ]) {
    const data = analysis();
    Object.assign(data.row, patch);
    const result = await quality(expected, "ready", data.sonar, lines);
    expect(result.status).not.toBe("ready");
    expect(result.findings).toEqual([]);
    expect(data.requests).toHaveLength(1);
  }
});

test("only unresolved findings on new test lines can reach a repair", async () => {
  const data = analysis();
  data.row.status.qualityGateStatus = "ERROR";
  for (const patch of [
    { project: "other" },
    { component: target.sonarProject + ":pkgs/core/src/isAfter/test.ts" },
    { pullRequest: "other" },
    { rule: "private prompt" },
    { line: 11 },
    { line: 14 },
    { line: 0 },
    { status: "RESOLVED" },
    { resolution: "FIXED" },
    { issueStatus: "ACCEPTED" },
  ])
    data.issues.push({ ...data.issues[0], ...patch });
  const result = await quality(expected, "failed", data.sonar, lines);
  expect(result.status).toBe("failed");
  expect(result.findings).toEqual([
    { path: expected.paths[0], rule: "typescript:S1234", line: 12 },
  ]);
  expect(JSON.stringify(result)).not.toContain("private");
  expect(data.requests).toEqual([
    "project_pull_requests/list?project=tutankhAman_date-fns",
    "issues/search?componentKeys=tutankhAman_date-fns&pullRequest=1&resolved=false&ps=100",
    "project_pull_requests/list?project=tutankhAman_date-fns",
  ]);
  expect((await quality(expected, "failed", data.sonar)).findings).toEqual([]);
});

test("a new analysis appearing during issue lookup discards the findings", async () => {
  const data = analysis();
  data.row.status.qualityGateStatus = "ERROR";
  const get = async (path: string) => {
    if (path.startsWith("issues")) data.row.commit.sha = merge;
    return data.sonar(path);
  };
  const result = await quality(expected, "failed", get, lines);
  expect(result.status).toBe("stale");
  expect(result.findings).toEqual([]);
});

test("a new draft listed before its first analysis waits for a matching commit", async () => {
  const { row } = analysis();
  const request = {
    key: row.key,
    branch: row.branch,
    base: row.base,
    target: row.target,
    url: row.url,
    contributors: [],
  };
  const incoming = async () => ({ pullRequests: [request] });
  for (const status of ["ready", "failed", "pending", "missing"] as const)
    expect(await quality(expected, status, incoming, lines)).toEqual({
      status: "pending",
      revision: null,
      url: "https://sonarcloud.io/dashboard?id=tutankhAman_date-fns&pullRequest=1",
      findings: [],
    });
  request.branch = "other";
  expect((await quality(expected, "ready", incoming, lines)).status).toBe(
    "stale",
  );
});
test("partial analysis data cannot masquerade as a pending draft", async () => {
  const { row } = analysis();
  for (const key of ["analysisDate", "commit", "status"]) {
    const partial = { ...row, [key]: undefined };
    await expect(
      quality(expected, "pending", async () => ({ pullRequests: [partial] })),
    ).rejects.toThrow();
  }
});

test("unavailable GitHub checks cannot be converted into pending or missing Sonar analysis", async () => {
  const { key, branch, base, target, url } = analysis().row;
  for (const pullRequests of [[], [{ key, branch, base, target, url }]]) {
    const result = await quality(
      expected,
      "unavailable",
      async () => ({ pullRequests }),
      lines,
    );
    expect(result).toMatchObject({
      status: "unavailable",
      revision: null,
      findings: [],
    });
  }
});
