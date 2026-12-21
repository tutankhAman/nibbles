import { expect, mock, test } from "bun:test";
import { target } from "../../../contracts/src";
import { missing, type Signals } from "../signals";
import { orderModules, rankModules, rankingSchema } from "./index";

const absent: Signals = { ...missing, status: "unavailable", revision: null };
const available = {
  ...missing,
  status: "available",
  revision: target.baseSha,
} as const;
const idle = {
  module: "getMonth",
  signals: absent,
  changes: null,
  survivors: null,
};
const other = { ...idle, module: "addDays" };
const edits = { ...other, changes: 1 };
const metrics = { complexity: 4, coverage: 63, ncloc: 102, issues: 2 };

test.each([
  ["coverage", { signals: { ...available, coverage: 94 } }, 2],
  ["complexity", { signals: { ...available, complexity: 4 } }, 3],
  ["issues", { signals: { ...available, issues: 1 } }, 5],
  ["changes", { changes: 3 }, 9],
  ["survivors", { survivors: 4 }, 20],
] as const)("show how %s alone moved a module", (factor, data, score) => {
  const result = orderModules([idle, { ...other, ...data }]);
  expect(result.rows[0]).toMatchObject({
    module: other.module,
    inputRank: 2,
    rank: 1,
    score,
  });
  expect(result.rows[0].without[factor]).toBe(2);
  expect(result.rows[1].without[factor]).toBe(1);
  expect(result.rows[0].without.sonar).toBe("signals" in data ? 2 : 1);
  expect(rankingSchema.parse(result)).toEqual(result);
});

test("measure combined Sonar influence separately and explain awarded points", () => {
  const second = { ...other, signals: { ...available, ...metrics } };
  const { rows } = orderModules([{ ...idle, survivors: 2 }, second]);
  expect(rows[0]).toMatchObject({
    module: other.module,
    score: 21,
    without: {
      sonar: 2,
      issues: 1,
      complexity: 1,
      coverage: 1,
      changes: 1,
      survivors: 1,
    },
  });
  expect(rows[0].reason).toContain("Coverage 63% (+8)");
  expect(rows[0].reason).toContain("Issues 2 (+10)");
  expect(rows[0].reason).toContain("Complexity 4 (+3)");
  expect(rows[0].reason).toContain("Recent edits unknown");
  expect(rows[1].reason).toContain("SonarQube unavailable");
});

test("missing values add no points, explicit zeros remain distinct, and tied scores retain requested order", () => {
  const zero = {
    ...other,
    signals: {
      ...available,
      ncloc: 190,
      coverage: 100,
      issues: 0,
      complexity: 1,
    },
    survivors: 0,
    changes: 0,
  };
  const names = [
    idle,
    zero,
    { ...idle, module: "setMonth", signals: { ...available, coverage: null } },
  ];
  const result = orderModules(names);
  expect(result.rows.map((r) => r.module)).toEqual(names.map((r) => r.module));
  expect(result.rows.map((r) => r.score)).toEqual([0, 0, 0]);
  expect(result.rows[1].reason).toContain("Issues 0");
  expect(result.rows[2].reason).toContain("Coverage unknown");
  expect(orderModules(names)).toEqual(result);
});

test("bound all five influences even for extreme valid measurements", () => {
  const [high] = orderModules([
    {
      ...idle,
      signals: { ...available, coverage: 0, issues: 999, complexity: 200 },
      changes: 99,
      survivors: 999,
    },
  ]).rows;
  expect(high.score).toBe(100);
});

test("the schema verifies positions, scores, rationale, and each counterfactual before accepting a persisted ranking", () => {
  const sample = orderModules([idle, edits]);
  for (const change of [
    { module: idle.module },
    { inputRank: 1 },
    { rank: 2 },
    { reason: "made up" },
    { score: 100 },
    { without: { ...sample.rows[0].without, changes: 1 } },
    { signals: { ...available, revision: "f".repeat(40) } },
  ]) {
    const rows = structuredClone(sample.rows);
    Object.assign(rows[0], change);
    expect(rankingSchema.safeParse({ ...sample, rows }).success).toBe(false);
  }
  expect(
    rankingSchema.safeParse({ ...sample, rows: sample.rows.toReversed() })
      .success,
  ).toBe(false);
  expect(() => orderModules([idle, idle])).toThrow();
  expect(() => orderModules([{ ...idle, changes: 100 }])).toThrow();
});

const options = { root: "/installation" };
function sources() {
  return {
    tree: mock(
      async () =>
        new Map<string, Signals>([
          [idle.module, absent],
          [other.module, { ...available, complexity: 3 }],
        ]),
    ),
    changes: mock(
      async (): Promise<Map<string, number> | null> =>
        new Map([
          [idle.module, 0],
          [other.module, 1],
        ]),
    ),
  };
}

test("read the pinned inputs once and combine them with only the supplied survivor history", async () => {
  const input = sources();
  const control = new AbortController();
  const names = [idle.module, other.module];
  const result = await rankModules(
    names,
    { getMonth: 2, setMonth: 999 },
    { ...options, signal: control.signal },
    input,
  );
  expect(result.rows).toMatchObject([
    { module: idle.module, survivors: 2, score: 10, changes: 0 },
    { module: other.module, survivors: null, score: 5, changes: 1 },
  ]);
  expect(input.tree).toHaveBeenCalledWith(names, control.signal);
  expect(input.changes).toHaveBeenCalledWith(
    names,
    options.root,
    control.signal,
  );
  expect(input.tree).toHaveBeenCalledTimes(1);
  expect(input.changes).toHaveBeenCalledTimes(1);
});

test("unavailable Git and stale Sonar data can be distinguished from an observed zero", async () => {
  const input = sources();
  input.changes.mockResolvedValue(null);
  input.tree.mockResolvedValue(
    new Map([
      [idle.module, { ...missing, status: "stale", revision: "a".repeat(40) }],
    ]),
  );
  const { rows } = await rankModules([idle.module], {}, options, input);
  expect(rows[0]).toMatchObject({ changes: null, survivors: null, score: 0 });
  expect(rows[0].reason).toContain("SonarQube stale");
});

test("invalid or cancelled requests do not start I/O", async () => {
  const input = sources();
  await expect(rankModules([], {}, options, input)).rejects.toThrow();
  await expect(
    rankModules([idle.module, idle.module], {}, options, input),
  ).rejects.toThrow();
  await expect(
    rankModules([idle.module], { getMonth: -1 }, options, input),
  ).rejects.toThrow();
  await expect(
    rankModules(
      [idle.module],
      {},
      { ...options, signal: AbortSignal.abort() },
      input,
    ),
  ).rejects.toThrow();
  expect(input.tree).not.toHaveBeenCalled();
  expect(input.changes).not.toHaveBeenCalled();
});

test("missing modules or unexpected reader exceptions never produce invented data", async () => {
  const input = sources();
  await expect(rankModules(["noData"], {}, options, input)).rejects.toThrow();
  input.tree.mockRejectedValue(Error("private"));
  await expect(rankModules([idle.module], {}, options, input)).rejects.toThrow(
    /^Ranking inputs unavailable$/,
  );
});
