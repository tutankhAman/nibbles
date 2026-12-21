import { expect, mock, test } from "bun:test";
import { forkBase, target } from "../../../contracts/src";
import { readTree } from "./tree";

const root = "pkgs/core/src";
const key = (path: string) => target.sonarProject + ":" + path;
const latest = (revision: string = forkBase, id = "snapshot") => ({
  analyses: [{ revision, key: id }],
});
const measures = {
  bugs: "1",
  code_smells: "2",
  vulnerabilities: "3",
  ncloc: "16",
  complexity: "5",
};
function file(name: string, values: Record<string, string> = measures) {
  const path = root + "/" + name;
  return {
    key: key(path),
    path,
    qualifier: "FIL",
    measures: Object.entries(values).map(([metric, value]) => ({
      metric,
      value,
    })),
  };
}
function page(
  components: ReturnType<typeof file>[],
  pageIndex = 1,
  total = components.length,
) {
  return {
    paging: { pageIndex, pageSize: 500, total },
    baseComponent: { key: key(root), path: root, qualifier: "DIR" },
    components,
  };
}
function source(...responses: unknown[]) {
  return mock(async (_url: string, _init: RequestInit) => {
    const next = responses.shift();
    return next instanceof Response ? next : Response.json(next);
  });
}
const names = ["getMonth", "isWithinInterval", "addDays"];
const blank = { complexity: null, coverage: null, ncloc: null, issues: null };
const unavailable = {
  ...blank,
  status: "unavailable",
  revision: null,
} as const;

test("measures every page of the pinned Sonar tree and selects exact source files only", async () => {
  const first = page(
    [
      file("getMonth/index.ts"),
      file("addDays/test.ts"),
      file("addDays/_lib/index.ts"),
      ...Array.from({ length: 497 }, (_, i) => file("extra" + i + "/index.ts")),
    ],
    1,
    501,
  );
  const last = page(
    [
      file("isWithinInterval/index.ts", {
        ...measures,
        coverage: "61.2",
        bugs: "0",
      }),
    ],
    2,
    501,
  );
  const transport = source(latest(), first, last, latest());
  const rows = await readTree(names, undefined, transport);
  expect(rows.get("getMonth")).toEqual({
    status: "available",
    revision: forkBase,
    complexity: 5,
    ncloc: 16,
    issues: 6,
    coverage: null,
  });
  expect(rows.get("isWithinInterval")).toMatchObject({
    coverage: 61.2,
    issues: 5,
  });
  expect(rows.get("addDays")).toEqual(unavailable);
  expect([...rows.keys()]).toEqual(names);
  expect(transport).toHaveBeenCalledTimes(4);
  for (const [index, [url, init]] of transport.mock.calls.entries()) {
    const endpoint = new URL(url);
    expect(endpoint.origin).toBe("https://sonarcloud.io");
    expect(init).toEqual({
      method: "GET",
      credentials: "omit",
      redirect: "error",
      signal: expect.any(AbortSignal),
    });
    if (index === 0 || index === 3) {
      expect(endpoint.pathname).toBe("/api/project_analyses/search");
      expect(endpoint.searchParams.get("project")).toBe(target.sonarProject);
    } else {
      expect(endpoint.pathname).toBe("/api/measures/component_tree");
      expect(Object.fromEntries(endpoint.searchParams)).toMatchObject({
        component: key(root),
        qualifiers: "FIL",
        metricKeys:
          "complexity,coverage,ncloc,bugs,code_smells,vulnerabilities",
        ps: "500",
        p: String(index),
      });
    }
  }
});

test("incomplete issue counts remain unknown and measured zeroes survive", async () => {
  const transport = source(
    latest(),
    page([
      file("getMonth/index.ts", {
        bugs: "0",
        code_smells: "0",
        coverage: "0",
        complexity: "0",
      }),
    ]),
    latest(),
  );
  expect((await readTree(names, undefined, transport)).get("getMonth")).toEqual(
    {
      ...blank,
      status: "available",
      revision: forkBase,
      coverage: 0,
      complexity: 0,
    },
  );
});

test("stale or replaced analyses discard every measure, including a same-revision rescan", async () => {
  const old = "c".repeat(40);
  const stale = source(latest(old));
  expect((await readTree(names, undefined, stale)).get("getMonth")).toEqual({
    ...blank,
    status: "stale",
    revision: old,
  });
  expect(stale).toHaveBeenCalledTimes(1);
  for (const revision of [old, forkBase]) {
    const raced = source(
      latest(),
      page([file("getMonth/index.ts")]),
      latest(revision, "rescan"),
    );
    const result = await readTree(names, undefined, raced);
    for (const name of names)
      expect(result.get(name)).toEqual({ ...blank, status: "stale", revision });
  }
});

test("the original study tree is stale and a missing second analysis discards all files", async () => {
  const old = source(latest(target.baseSha));
  const stale = await readTree(names, undefined, old);
  expect(stale.get("getMonth")).toEqual({
    ...blank,
    status: "stale",
    revision: target.baseSha,
  });
  expect(old).toHaveBeenCalledTimes(1);
  const gone = source(latest(), page([file("getMonth/index.ts")]), {
    analyses: [],
  });
  expect((await readTree(names, undefined, gone)).get("getMonth")).toEqual(
    unavailable,
  );
});

test("pagination gaps, repeated files, changing totals and failed reads never leak partial pages", async () => {
  const first = page(
    Array.from({ length: 500 }, (_, i) =>
      file((i ? "x" + i : "getMonth") + "/index.ts"),
    ),
    1,
    501,
  );
  const item = file("isWithinInterval/index.ts");
  for (const last of [
    page([item], 1, 501),
    page([item], 2, 502),
    page([], 2, 501),
    page([first.components[0]], 2, 501),
    new Response("rate limited", { status: 429 }),
  ]) {
    const transport = source(latest(), first, last, latest());
    const rows = await readTree(names, undefined, transport);
    expect(rows.get("getMonth")).toEqual(unavailable);
  }
});

test("invalid scope, file identity, metrics or page budget falls back without trusting response data", async () => {
  const sourceFile = file("getMonth/index.ts");
  for (const response of [
    {
      ...page([sourceFile]),
      baseComponent: { key: "wrong", path: root, qualifier: "DIR" },
    },
    page([{ ...sourceFile, key: "wrong" }]),
    page([file("getMonth/index.ts", { coverage: "101" })]),
    page([sourceFile], 1, 50_000),
    new Response(" ".repeat(4 * 1024 * 1024 + 1)),
  ]) {
    const result = await readTree(
      names,
      undefined,
      source(latest(), response, latest()),
    );
    expect(result.get("getMonth")).toEqual(unavailable);
  }
});

test("cancellation aborts ranking even while reading the response body", async () => {
  const stop = new AbortController();
  const transport = source(latest(), new Response(new ReadableStream()));
  const pending = readTree(names, stop.signal, transport);
  setTimeout(() => stop.abort(Error("cancelled")), 1);
  await expect(pending).rejects.toThrow("cancelled");
});
