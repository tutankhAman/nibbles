import { expect, test } from "bun:test";
import {
  forkBase as revision,
  makeMutation,
  target,
} from "../../contracts/src";
import {
  candidateLabel,
  plannerInput,
  rankSurvivors,
  readSignals,
  signalsSchema,
} from "./signals";

const name = "isWithinInterval";
const path = `pkgs/core/src/${name}/index.ts`;
const key = `${target.sonarProject}:${path}`;
const latest = { analyses: [{ key: "a", revision }] };
const metrics = {
  complexity: "3",
  ncloc: "15",
  bugs: "0",
  code_smells: "0",
  vulnerabilities: "0",
};
function component(values: Record<string, unknown> = metrics) {
  return {
    component: {
      key,
      path,
      measures: Object.entries(values).map(([metric, value]) => ({
        metric,
        value,
        bestValue: true,
      })),
    },
  };
}
const missing = { complexity: null, coverage: null, ncloc: null, issues: null };
const unavailable = {
  ...missing,
  status: "unavailable",
  revision: null,
} as const;
function read(...pages: unknown[]) {
  return readSignals(name, undefined, async () => {
    const page = pages.shift();
    return page instanceof Response ? page : Response.json(page);
  });
}
test("reads pinned public measures between two analysis checks", async () => {
  const requests: [string, RequestInit][] = [];
  const result = await readSignals(name, undefined, async (url, init) => {
    requests.push([url, init]);
    return Response.json(requests.length === 2 ? component() : latest);
  });
  const analysis =
    "https://sonarcloud.io/api/project_analyses/search?project=tutankhAman_date-fns&ps=1";
  expect(requests.map(([url]) => url)).toEqual([
    analysis,
    "https://sonarcloud.io/api/measures/component?component=tutankhAman_date-fns%3Apkgs%2Fcore%2Fsrc%2FisWithinInterval%2Findex.ts&metricKeys=complexity,coverage,ncloc,bugs,code_smells,vulnerabilities",
    analysis,
  ]);
  for (const [, init] of requests)
    expect(init).toEqual({
      method: "GET",
      redirect: "error",
      credentials: "omit",
      signal: expect.any(AbortSignal),
    });
  expect(result).toEqual({
    revision,
    status: "available",
    complexity: 3,
    ncloc: 15,
    issues: 0,
    coverage: null,
  });
  expect(result).toEqual(signalsSchema.parse(result));
});
test("the original study revision remains readable but cannot supply live signals", async () => {
  const old = target.baseSha;
  expect(
    signalsSchema.parse({ ...missing, status: "available", revision: old })
      .revision,
  ).toBe(old);
  expect(
    await read({ analyses: [{ key: "original", revision: old }] }),
  ).toEqual({
    ...missing,
    status: "stale",
    revision: old,
  });
  expect(await read(latest, component(), { analyses: [] })).toEqual(
    unavailable,
  );
});

test("missing counts stay unknown and complete counts sum", async () => {
  expect(
    await read(latest, component({ bugs: "0", coverage: "0" }), latest),
  ).toEqual({ ...missing, revision, status: "available", coverage: 0 });
  expect(
    await read(
      latest,
      component({
        bugs: "1",
        code_smells: "2",
        vulnerabilities: "3",
        coverage: "98.5",
      }),
      latest,
    ),
  ).toMatchObject({ issues: 6, coverage: 98.5 });
});
test("rejects stale revisions and analysis drift even at the same SHA", async () => {
  const old = "b".repeat(40);
  const stale = { analyses: [{ key: "a", revision: old }] };
  expect(await read(stale)).toEqual({
    ...missing,
    status: "stale",
    revision: old,
  });
  expect(await read(latest, component(), stale)).toEqual({
    ...missing,
    status: "stale",
    revision: old,
  });
  expect(
    await read(latest, component(), { analyses: [{ key: "b", revision }] }),
  ).toEqual({ ...missing, status: "stale", revision });
});
test("rejects malformed snapshots and out-of-domain measures", async () => {
  for (const page of [
    { analyses: [] },
    { analyses: [{ revision }] },
    new Response("private"),
    new Response(null, { status: 302 }),
    new Response(null, { status: 204 }),
  ])
    expect(await read(page)).toEqual(unavailable);
  const file = component().component;
  for (const bad of [
    { ...file, key: "other" },
    { ...file, path: "other" },
    { ...file, measures: [...file.measures, ...file.measures] },
  ])
    expect(await read(latest, { component: bad }, latest)).toEqual(unavailable);
  for (const coverage of [
    101,
    "100.01",
    "-1",
    "NaN",
    "Infinity",
    "",
    null,
    " 5",
    "0x10",
    "9".repeat(400),
  ])
    expect(await read(latest, component({ coverage }), latest)).toEqual(
      unavailable,
    );
  expect(await read(latest, component({ bugs: "1.5" }), latest)).toEqual(
    unavailable,
  );
  expect(await read(latest, component(), {})).toEqual(unavailable);
  expect(
    signalsSchema.safeParse({ ...unavailable, issues: 0 }).success,
  ).toBeFalse();
});
test("caps cumulative bytes and cancels the stream", async () => {
  let cancelled = false;
  const body = new ReadableStream({
    start(c) {
      c.enqueue(new Uint8Array(65536).fill(32));
      c.enqueue(new TextEncoder().encode(JSON.stringify(latest)));
    },
    cancel() {
      cancelled = true;
      throw Error("cleanup failed");
    },
  });
  expect(await read(new Response(body), component(), latest)).toEqual(
    unavailable,
  );
  expect(cancelled).toBeTrue();
});
test("invalid scope and cancellation prevent requests; failures never retry or disclose details", async () => {
  let calls = 0;
  const fail = async () => {
    calls++;
    throw Error("private");
  };
  expect(await readSignals("../x", undefined, fail)).toEqual(unavailable);
  expect(await readSignals(name, AbortSignal.abort(), fail)).toEqual(
    unavailable,
  );
  expect(calls).toBe(0);
  expect(await readSignals(name, undefined, fail)).toEqual(unavailable);
  expect(calls).toBe(1);
  const controller = new AbortController();
  const pending = readSignals(
    name,
    controller.signal,
    async () => new Response(new ReadableStream()),
  );
  await Bun.sleep(1);
  controller.abort();
  expect(await pending).toEqual(unavailable);
});
test("planner gives bounded actionable evidence even with missing measures", async () => {
  const text = plannerInput(
    name,
    "America/New_York",
    await read(latest, component({ ...metrics, coverage: "75" }), latest),
  );
  for (const part of [
    name,
    "America/New_York",
    "coverage=75%",
    "issues=0",
    "complexity=3",
    "ncloc=15",
    "uncovered",
  ])
    expect(text).toContain(part);
  const fallback = plannerInput(
    "a".repeat(80),
    "UTC\n" + "x".repeat(500),
    await read({}),
  );
  expect(fallback).not.toMatch(/[\r\n]/);
  expect(fallback.length).toBeLessThanOrEqual(400);
  expect(fallback).toContain("coverage=unknown");
  expect(fallback).toContain("unavailable");
  expect(
    plannerInput(
      name,
      "UTC",
      await read(latest, component({ ...metrics, bugs: "1" }), latest),
    ),
  ).toContain("issues=1");
  expect(
    plannerInput(name, "UTC", await read(latest, component(), latest)),
  ).toContain("branches");
});
function mutant(operator: string, replacement: string, line = 1, column = 0) {
  return makeMutation({
    module: name,
    operator,
    replacement,
    sourceDigest: "a".repeat(64),
    start: { line, column },
    end: { line, column: column + 1 },
    status: "Survived",
    reportId: "private",
  });
}
test("focus rewards relevant edits before position and excludes forged or repeated survivors", () => {
  const boundary = mutant("EqualityOperator", "a <= b", 4);
  const comparison = mutant("EqualityOperator", "a === b", 3);
  const calendar = mutant("ArithmeticOperator", "day + 1", 2);
  const conversion = mutant("MethodExpression", "Number(date)");
  const input = [
    conversion,
    calendar,
    comparison,
    boundary,
    boundary,
    { ...comparison, status: "Killed" as const },
    { ...calendar, replacement: "forged" },
  ];
  for (const [focus, first] of [
    ["comparison", comparison],
    ["boundary", boundary],
    ["calendar", calendar],
    ["conversion", conversion],
  ] as const) {
    const ranked = rankSurvivors(input, focus);
    expect(ranked[0]).toEqual(first);
    expect(ranked).toHaveLength(4);
    expect(ranked).toEqual(rankSurvivors(input.toReversed(), focus));
  }
});
test("ties break by line, column and id before truncation", () => {
  const input = Array.from({ length: 16 }, (_, i) =>
    mutant("StringLiteral", String(i), 1 + (i % 3), i % 2),
  );
  const sorted = input.toSorted(
    (a, b) =>
      a.start.line - b.start.line ||
      a.start.column - b.start.column ||
      a.id.localeCompare(b.id),
  );
  expect(rankSurvivors(input, "calendar")).toEqual(sorted.slice(0, 12));
});
test("labels expose only bounded operator, span, identity and edit class", () => {
  for (const value of ["true", "false"]) {
    const m = mutant("ConditionalExpression", value, 12, 3);
    const label = candidateLabel(m);
    for (const part of [
      m.operator,
      "12:3",
      m.id.slice(0, 8),
      `constant ${value}`,
    ])
      expect(label).toContain(part);
  }
  const unsafe = candidateLabel(
    mutant("private\n" + "x".repeat(500), "private/file.ts"),
  );
  expect(unsafe).not.toMatch(/private|\n/);
  expect(unsafe.length).toBeLessThan(120);
});
