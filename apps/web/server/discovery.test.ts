import { expect, test } from "bun:test";
import { githubName } from "../src/setup/project";
import { boundary, discover, related } from "./discovery";
test("repository links stay on GitHub", () => {
  for (const url of [
    "sample/tool",
    "git@github.com:sample/tool.git",
    "https://github.com/sample/tool/",
  ])
    expect(githubName(url)).toBe("sample/tool");
  for (const url of [
    "https://example.com/sample/tool",
    "sample/..",
    "-x/tool",
    "sample/tool/tree/main",
    "sample/tool;echo",
  ])
    expect(githubName(url)).toBeUndefined();
});
test("discovery includes tests across modules and excludes generated and browser tests", () => {
  const details = discover(
    [
      "src/a.ts",
      "tests/a.test.ts",
      "packages/b/b.spec.js",
      "e2e/c.test.ts",
      "node_modules/d.test.js",
      "out/e.test.ts",
      "bun.lock",
    ],
    {
      devDependencies: { vitest: "^4" },
      scripts: { test: "vitest run --mode ci" },
    },
  );
  expect(details.tests.sort()).toEqual([
    "packages/b/b.spec.js",
    "tests/a.test.ts",
  ]);
  expect(details).toMatchObject({
    language: "TypeScript",
    manager: "Bun",
    framework: "Vitest",
    mode: "ci",
  });
});
test("Jest and compatibility errors", () => {
  const files = ["__tests__/sum.js"];
  expect(discover(files, { dependencies: { jest: "30" } }).framework).toBe(
    "Jest",
  );
  expect(() => discover(files, {})).toThrow("No Vitest");
  expect(() => discover([], { dependencies: { vitest: "4" } })).toThrow(
    "No unit",
  );
  expect(() =>
    discover(files, { dependencies: { jest: "file:local" } }),
  ).toThrow("registry");
});
test("mutation targets an imported source comparison, ignoring comments", () => {
  const path = "lib/size.ts";
  expect(
    related(
      "test/size.test.ts",
      'import {size} from "../lib/size.js"',
      new Set([path]),
    ),
  ).toEqual([path]);
  expect(
    boundary(path, "// a == b\nconst size=(n:number)=>n >= 5"),
  ).toMatchObject({ line: 2, before: ">=", after: ">" });
});

import { testBindings } from "./discovery";
test("only runtime bindings from the mutated file can be proposed", () => {
  expect(
    testBindings(
      "tests/a.test.ts",
      `import {read as get,type T} from "../src/a.js";import {other} from "./b";import type {C} from "../src/a";`,
      "src/a.ts",
    ),
  ).toEqual(["get"]);
  expect(
    testBindings(
      "a.spec.js",
      'const {compute: f}=require("./a")',
      "a/index.js",
    ),
  ).toEqual(["f"]);
});
