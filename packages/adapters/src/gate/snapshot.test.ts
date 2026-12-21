import { expect, test } from "bun:test";
import { forkBase, target } from "../../../contracts/src";
import { expected, pull, files, merge, owner } from "./example";
import { parseExpected } from "./models";
import { association, addedLines, mappedMerge, snapshot } from "./snapshot";

test("a pinned draft, single appended test file and synthetic merge share an identity", () => {
  expect(parseExpected(expected)).toEqual(expected);
  expect(snapshot(pull, expected)).toBe(merge);
  expect(association([owner], expected)).toBeTrue();
  expect(
    mappedMerge(
      {
        sha: merge,
        parents: [{ sha: target.baseSha }, { sha: expected.head }],
      },
      merge,
      expected,
    ),
  ).toBeTrue();
  expect(addedLines(files, expected)).toEqual({ first: 12, last: 13 });
});

test("invalid gate requests reject before constructing provider paths", () => {
  const unpinned: Partial<typeof expected> = { ...expected };
  delete unpinned.base;
  expect(() => parseExpected(unpinned)).toThrow("Invalid gate request");
  for (const patch of [
    { pr: 0 },
    { pr: 1.5 },
    { branch: "../private" },
    { head: target.baseSha },
    { head: "x".repeat(40) },
    { marker: "private" },
    { paths: ["pkgs/core/src/constructor/test.ts"] },
    { paths: [...expected.paths, "../private"] },
    { paths: ["pkgs/core/src/isBefore/index.ts"] },
    { extra: "private" },
  ])
    expect(() => parseExpected({ ...expected, ...patch })).toThrow(
      /^Invalid gate request$/,
    );
  expect(() => parseExpected(Object.create(expected))).toThrow(
    /^Invalid gate request$/,
  );
});

test("a stale or modified draft cannot authorize an observation", () => {
  for (const patch of [
    { number: 2 },
    { draft: false },
    { merged: true },
    { state: "closed" },
    { body: "missing" },
    { body: pull.body + "\n" + expected.marker },
    { body: "prefix" + expected.marker },
    { changed_files: 2 },
    { head: { ...owner.head, ref: "other" } },
    { head: { ...owner.head, repo: { id: 1 } } },
    { head: { ...owner.head, sha: merge } },
    { base: { ...owner.base, ref: "other" } },
    { base: { ...owner.base, repo: { id: 1 } } },
    { base: { ...owner.base, sha: merge } },
  ])
    expect(snapshot({ ...pull, ...patch }, expected)).toBeUndefined();
  expect(association([owner, owner], expected)).toBeFalse();
  expect(association([], expected)).toBeFalse();
  expect(
    mappedMerge(
      {
        sha: merge,
        parents: [{ sha: expected.head }, { sha: target.baseSha }],
      },
      merge,
      expected,
    ),
  ).toBeFalse();
  expect(
    mappedMerge(
      {
        sha: expected.head,
        parents: [{ sha: target.baseSha }, { sha: expected.head }],
      },
      merge,
      expected,
    ),
  ).toBeFalse();
});

test("only additive edits on the approved test path qualify", () => {
  const [file] = files;
  for (const patch of [
    { filename: "pkgs/core/src/isAfter/test.ts" },
    { status: "added" },
    { deletions: 1 },
    { additions: 3 },
    { patch: "not a diff" },
  ])
    expect(addedLines([{ ...file, ...patch }], expected)).toBeUndefined();
  expect(addedLines([...files, ...files], expected)).toBeUndefined();
});

test("a current fork draft requires its own base in the PR, workflow association and synthetic merge", () => {
  const base = forkBase;
  const request = { ...expected, base } as const;
  const current = { ...pull, base: { ...pull.base, sha: base } };
  expect(snapshot(current, request)).toBe(merge);
  expect(snapshot(pull, request)).toBeUndefined();
  expect(association([current], request)).toBeTrue();
  expect(association([owner], request)).toBeFalse();
  const head = { sha: expected.head };
  const fork = { sha: base };
  expect(
    mappedMerge({ sha: merge, parents: [fork, head] }, merge, request),
  ).toBeTrue();
  for (const parents of [
    [head, fork],
    [{ sha: target.baseSha }, head],
    [fork, head, head],
  ]) {
    expect(mappedMerge({ sha: merge, parents }, merge, request)).toBeFalse();
  }
  for (const patch of [
    { base: "1".repeat(40) },
    { head: base },
    { head: "0".repeat(40) },
  ]) {
    expect(() => parseExpected({ ...request, ...patch })).toThrow(
      "Invalid gate request",
    );
  }
});
