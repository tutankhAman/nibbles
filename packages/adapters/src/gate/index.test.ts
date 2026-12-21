import { expect, test } from "bun:test";
import { forkBase, target, type Base } from "../../../contracts/src";
import { expected, merge } from "./example";
import { records } from "./records";
import { analysis } from "./analysis";
import { readGate, gateSchema } from "./index";

function fixture(base?: Base) {
  const gh = records(base),
    cloud = analysis();
  return { gh, cloud, github: gh.github, sonar: cloud.sonar };
}
test("a verified draft is ready only after GitHub and Sonar agree and the PR is reread", async () => {
  const ports = fixture();
  const result = await readGate(expected, ports);
  expect(result.status).toBe("ready");
  expect(result.url).toBe("https://github.com/tutankhAman/date-fns/pull/1");
  expect(result.checks).toHaveLength(5);
  expect(result.head).toBe(expected.head);
  expect(result.sonar.revision).toBe(expected.head);
  expect(gateSchema.parse(result)).toEqual(result);
  expect(ports.gh.requests.at(0)).toBe("pulls/1");
  expect(ports.gh.requests.at(-1)).toBe("pulls/1");
  expect(ports.gh.requests.filter((r) => r === "pulls/1")).toHaveLength(2);
  expect(JSON.stringify(result)).not.toContain("private");

  const [check] = result.checks;
  for (const patch of [
    { url: "https://private" },
    { head: merge },
    { status: "failed" },
    { extra: "private" },
    { branch: "../other" },
    { checks: result.checks.slice(1) },
    { checks: result.checks.map(() => check) },
    { checks: result.checks.map((row) => ({ ...row, runId: check.runId })) },
    { checks: [{ ...check, attempt: null }, ...result.checks.slice(1)] },
    {
      checks: [
        { ...check, runId: null, attempt: null },
        ...result.checks.slice(1),
      ],
    },
    { sonar: { ...result.sonar, url: "https://private" } },
    { sonar: { ...result.sonar, revision: null } },
    {
      sonar: {
        ...result.sonar,
        findings: [
          { path: expected.paths[0], rule: "typescript:S1234", line: 13 },
        ],
      },
    },
  ])
    expect(gateSchema.safeParse({ ...result, ...patch }).success).toBeFalse();
});

test("legacy reports omit base while explicit pins survive serialization and merge checks", async () => {
  const { base: source, ...legacy } = await readGate(expected, fixture());
  expect(source).toBe(target.baseSha);
  const bytes = JSON.stringify(legacy);
  expect(JSON.stringify(gateSchema.parse(JSON.parse(bytes)))).toBe(bytes);
  for (const base of [target.baseSha, forkBase] as const) {
    const ports = fixture(base);
    ports.gh.runs[0].head_sha = ports.gh.checks[0].head_sha = merge;
    const request = { ...expected, base };
    const report = await readGate(request, ports);
    expect(report).toEqual({ ...legacy, base });
    expect(gateSchema.parse(JSON.parse(JSON.stringify(report)))).toEqual(
      report,
    );
    ports.gh.parents[0].sha = base === forkBase ? target.baseSha : forkBase;
    expect(await readGate(request, ports)).toMatchObject({
      base,
      status: "unavailable",
    });
  }
  expect(gateSchema.safeParse({ ...legacy, base: merge }).success).toBeFalse();
});

test("cross-base PRs, workflow runs, checks and fallback links cannot authorize a gate", async () => {
  for (const [base, other] of [
    [forkBase, target.baseSha],
    [target.baseSha, forkBase],
  ] as const) {
    const request = { ...expected, base };
    const wrong = fixture(other);
    expect(await readGate(request, wrong)).toMatchObject({
      base,
      status: "stale",
    });
    if (other === forkBase)
      expect((await readGate(expected, wrong)).status).toBe("stale");
    const ports = fixture(base);
    const { runs, checks, links } = ports.gh;
    runs[0].pull_requests = wrong.gh.links;
    expect(await readGate(request, ports)).toMatchObject({
      base,
      status: "stale",
    });
    runs[0].pull_requests = links;
    checks[0].pull_requests = wrong.gh.links;
    expect(await readGate(request, ports)).toMatchObject({
      base,
      status: "missing",
    });
    checks[0].pull_requests = [];
    ports.gh.links = wrong.gh.links;
    expect(await readGate(request, ports)).toMatchObject({
      base,
      status: "missing",
    });
  }
});

test("a moved fork draft never replaces the requested head", async () => {
  const ports = fixture(forkBase);
  const request = { ...expected, base: forkBase } as const;
  const sonar = async (path: string) => {
    ports.gh.pull.head = { ...ports.gh.pull.head, sha: "a".repeat(40) };
    return ports.sonar(path);
  };
  const report = await readGate(request, { ...ports, sonar });
  expect(report).toMatchObject({
    base: forkBase,
    head: expected.head,
    status: "stale",
  });
  expect(gateSchema.parse(report)).toEqual(report);
  for (const head of [forkBase, target.baseSha, "0".repeat(40)]) {
    expect(gateSchema.safeParse({ ...report, head }).success).toBeFalse();
    await expect(readGate({ ...expected, head }, ports)).rejects.toThrow(
      "Invalid gate request",
    );
  }
});

test("a human edit at either end of verification invalidates all attempts and repair evidence", async () => {
  for (const change of [
    { draft: false },
    { body: "not our draft" },
    { state: "closed" },
    { head: { ...records().pull.head, sha: merge } },
    { merge_commit_sha: null },
  ]) {
    const ports = fixture();
    const sonar = async (path: string) => {
      Object.assign(ports.gh.pull, change);
      return ports.sonar(path);
    };
    const result = await readGate(expected, { ...ports, sonar });
    expect(result.status).toBe("stale");
    expect(result.checks.every((c) => c.status === "stale")).toBeTrue();
    expect(result.sonar.findings).toEqual([]);
  }
  const ports = fixture();
  ports.gh.pull.draft = false;
  expect((await readGate(expected, ports)).status).toBe("stale");
  expect(ports.gh.requests).toEqual(["pulls/1"]);
  ports.gh.pull.draft = true;
  ports.gh.files = [];
  expect((await readGate(expected, ports)).status).toBe("stale");
  expect(ports.cloud.requests).toEqual([]);
});

test("untrusted inputs, lost credentials and malformed provider data are never exposed", async () => {
  const ports = fixture();
  await expect(readGate({ ...expected, pr: -1 }, ports)).rejects.toThrow(
    /^Invalid gate request$/,
  );
  expect(ports.gh.requests).toEqual([]);
  for (const bad of [
    async () => {
      throw Error("private");
    },
    async () => Object.create(ports.gh.pull),
    async () => ({ message: "private" }),
  ]) {
    for (const get of [{ github: bad }, { sonar: bad }]) {
      const result = await readGate(expected, { ...ports, ...get });
      expect(result.status).toBe("unavailable");
      expect(JSON.stringify(result)).not.toContain("private");
      expect(gateSchema.parse(result)).toEqual(result);
    }
  }
});

test("confirmed failed analysis may guide repair only when other checks pass", async () => {
  const ports = fixture();
  ports.gh.checks.at(-1)!.conclusion = "failure";
  ports.cloud.row.status.qualityGateStatus = "ERROR";
  const result = await readGate(expected, ports);
  expect(result.status).toBe("failed");
  expect(result.sonar.findings).toHaveLength(1);
  expect(JSON.stringify(result)).not.toContain("private");
  ports.gh.runs[0].conclusion = "failure";
  ports.cloud.requests.length = 0;
  const blocked = await readGate(expected, ports);
  expect(blocked.status).toBe("failed");
  expect(blocked.sonar.findings).toEqual([]);
  expect(ports.cloud.requests).toHaveLength(1);
});
test("pending, missing and stale evidence remain individually visible", async () => {
  const ports = fixture();
  Object.assign(ports.gh.runs[0], { status: "in_progress", conclusion: null });
  expect((await readGate(expected, ports)).status).toBe("pending");
  ports.gh.runs.shift();
  expect((await readGate(expected, ports)).status).toBe("missing");
  ports.cloud.row.commit.sha = merge;
  expect((await readGate(expected, ports)).status).toBe("stale");
});

test("computing a merge for an unchanged draft defers the gate for a fresh read", async () => {
  const ports = fixture();
  let calls = 0;
  const github = async (path: string) => {
    const data = await ports.github(path);
    if (path === "pulls/1" && calls++ === 0)
      return { ...ports.gh.pull, merge_commit_sha: null };
    return data;
  };
  const result = await readGate(expected, { ...ports, github });
  expect(result.status).toBe("missing");
  expect(result.sonar.findings).toEqual([]);
  expect((await readGate(expected, { ...ports, github })).status).toBe("ready");
});
test("a new merge does not make a moved draft retryable", async () => {
  const ports = fixture();
  Object.assign(ports.gh.pull, { merge_commit_sha: null });
  const sonar = async (path: string) => {
    Object.assign(ports.gh.pull, {
      merge_commit_sha: merge,
      head: { ...ports.gh.pull.head, sha: "a".repeat(40) },
    });
    return ports.sonar(path);
  };
  expect((await readGate(expected, { ...ports, sonar })).status).toBe("stale");
});
