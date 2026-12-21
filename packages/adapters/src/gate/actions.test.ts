import { expect, test } from "bun:test";
import { target } from "../../../contracts/src";
import { expected, owner, merge } from "./example";
import { workflows, actions } from "./actions";
import { records } from "./records";

test("one workflow job cannot stand in for multiple required checks", async () => {
  const data = records();
  const { id, check_suite_id } = data.runs[0];
  Object.assign(data.runs[1], { id, check_suite_id });
  expect(
    (await actions(expected, null, data.github)).checks.every(
      (c) => c.status === "ready",
    ),
  ).toBeFalse();
});

test("all five fork Actions are attributed using workflow and suite IDs despite identical test names", async () => {
  const data = records();
  expect((await actions(expected, merge, data.github)).checks).toEqual(
    workflows.map(([name], i) => ({
      name,
      status: "ready",
      runId: 10 + i,
      attempt: 1,
    })),
  );
  expect(data.requests).toEqual([
    "actions/runs?event=pull_request&branch=nibbles%2F" +
      "f".repeat(64) +
      "&per_page=100",
    "commits/" + expected.head + "/check-runs?filter=all&per_page=100",
  ]);
});

test("wrong run provenance, unrelated checks and non-success cannot clear CI", async () => {
  for (const patch of [
    { event: "push" },
    { head_repository: { id: 1 } },
    { repository: { id: 1 } },
    { head_sha: "a".repeat(40) },
    { path: ".github/workflows/other.yml" },
    { head_branch: "main" },
    { name: "other" },
    { pull_requests: [{ ...owner, number: 2 }] },
    { status: "waiting", conclusion: null },
    { conclusion: "neutral" },
  ]) {
    const data = records();
    Object.assign(data.runs[0], patch);
    expect(
      (await actions(expected, null, data.github)).checks[0].status,
    ).not.toBe("ready");
  }
  for (const patch of [
    { app: { id: 1 } },
    { check_suite: { id: 4 } },
    { name: "other" },
    { details_url: "https://private/" },
    { pull_requests: [{ ...owner, number: 2 }] },
    { conclusion: "skipped" },
  ]) {
    const data = records();
    Object.assign(data.checks[0], patch);
    expect(
      (await actions(expected, null, data.github)).checks[0].status,
    ).not.toBe("ready");
  }
});

test("empty PR links require an unambiguous matching commit association", async () => {
  const data = records();
  for (const item of [...data.runs, ...data.checks]) item.pull_requests = [];
  expect(
    (await actions(expected, null, data.github)).checks.every(
      (c) => c.status === "ready",
    ),
  ).toBeTrue();
  expect(data.requests.filter((x) => x.includes("/pulls?"))).toHaveLength(1);
  data.links.push(owner);
  expect(
    (await actions(expected, null, data.github)).checks.every(
      (c) => c.status !== "ready",
    ),
  ).toBeTrue();
});

test("only the latest attempt may select an old suite's job", async () => {
  const data = records();
  data.runs.push({ ...data.runs[0], run_attempt: 2, conclusion: "failure" });
  expect((await actions(expected, null, data.github)).checks[0].status).toBe(
    "failed",
  );
  data.runs.at(-1)!.conclusion = "success";
  expect((await actions(expected, null, data.github)).checks[0].status).toBe(
    "ready",
  );
  expect(data.requests).toContain(
    "actions/runs/10/attempts/2/jobs?per_page=100",
  );
  data.job.id++;
  expect(
    (await actions(expected, null, data.github)).checks[0].status,
  ).not.toBe("ready");
});

test("a synthetic commit must map to exactly the observed base and head", async () => {
  const data = records();
  data.runs[0].head_sha = merge;
  data.checks[0].head_sha = merge;
  expect((await actions(expected, merge, data.github)).checks[0].status).toBe(
    "ready",
  );
  expect(data.requests).toContain("commits/" + merge);
  data.parents[1].sha = target.baseSha;
  await expect(actions(expected, merge, data.github)).rejects.toThrow();
});

test("ambiguous, absent and truncated results remain blocked", async () => {
  const data = records();
  data.runs.shift();
  expect((await actions(expected, null, data.github)).checks[0].status).toBe(
    "missing",
  );
  data.runs.push({ ...data.runs[0], id: 42 });
  expect((await actions(expected, null, data.github)).checks[1].status).toBe(
    "unavailable",
  );
  data.truncated = true;
  await expect(actions(expected, null, data.github)).rejects.toThrow();
});

test("SonarCloud requires the PR-specific URL, project, app and unambiguous revision", async () => {
  const data = records();
  const source = data.checks.at(-1)!;
  const valid = source.details_url;
  source.details_url = valid.replace("_", "%5F");
  expect((await actions(expected, null, data.github)).sonar).toBe("ready");
  for (const details_url of [
    valid + "&id=wrong",
    valid + "2",
    valid.replace("sonarcloud.io", "private"),
    valid.replace("/dashboard", "/other"),
  ]) {
    source.details_url = details_url;
    expect((await actions(expected, null, data.github)).sonar).not.toBe(
      "ready",
    );
  }
  source.details_url = valid;
  source.app = { id: 1 };
  expect((await actions(expected, null, data.github)).sonar).not.toBe("ready");
});
