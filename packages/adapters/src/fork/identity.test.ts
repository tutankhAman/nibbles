import { expect, test } from "bun:test";
import { digest, fingerprint, forkBase, target } from "../../../contracts/src";
import { publication, identitySchema, headSchema } from "./identity";
const a = digest("a"),
  b = digest("b");
test("one publication identity for the same findings in any order, independent of patch revisions", () => {
  const ids = [b, a];
  const key = fingerprint({
    repoId: target.repoId,
    base: target.baseSha,
    mutationIds: [a, b].sort(),
  });
  const result = publication(ids, target.baseSha);
  expect(result).toEqual({
    repoId: target.repoId,
    base: target.baseSha,
    mutationIds: [a, b].sort(),
    key,
    branch: "nibbles/" + key,
    marker: "<!-- nibbles:" + key + " -->",
  });
  expect(ids).toEqual([b, a]);
  expect(publication([a, b], target.baseSha)).toEqual(result);
  expect(publication([a], target.baseSha).key).not.toBe(result.key);
  expect(identitySchema.parse(result)).toEqual(result);
});
test("reject conflicting markers, unpinned forks, path segments and abbreviated commits", () => {
  const identity = publication([a, b], target.baseSha);
  for (const override of [
    { marker: "wrong" },
    { extra: 1 },
    { branch: "main" },
    { repoId: 1 },
    { key: digest("else") },
    { base: "0".repeat(40) },
    { mutationIds: [b, b] },
    { mutationIds: [...identity.mutationIds].reverse() },
  ])
    expect(
      identitySchema.safeParse({ ...identity, ...override }).success,
    ).toBeFalse();
  for (const mutations of [
    [],
    [a, a],
    ["../traversal"],
    Array.from({ length: 33 }, (_, i) => digest(String(i))),
  ])
    expect(() => publication(mutations, target.baseSha)).toThrow();
  for (const head of [
    "main",
    "abc1234",
    "0".repeat(40),
    "a".repeat(40) + "\n",
    target.baseSha,
  ])
    expect(headSchema.safeParse(head).success).toBeFalse();
  expect(headSchema.parse("f".repeat(40))).toBe("f".repeat(40));
});

test("the same mutation at a new base has a distinct key and cannot inherit a legacy draft", () => {
  const base = forkBase;
  const old = publication([a], target.baseSha);
  const current = publication([a], base);
  expect(current.base).toBe(base);
  expect(current.key).toBe(
    fingerprint({ repoId: target.repoId, base, mutationIds: [a] }),
  );
  expect(identitySchema.parse(current)).toEqual(current);
  expect(current.branch).toBe("nibbles/" + current.key);
  expect(current.branch).not.toBe(old.branch);
  expect(
    identitySchema.safeParse({ ...current, base: target.baseSha }).success,
  ).toBeFalse();
  expect(() => publication([a], "f".repeat(40) as typeof forkBase)).toThrow();
  expect(current.marker).not.toBe(old.marker);
  expect(identitySchema.safeParse({ ...old, base }).success).toBeFalse();
  expect(headSchema.safeParse(base).success).toBeFalse();
});
