import { expect, test } from "bun:test";
import { digest, fingerprint, target } from "../../../contracts/src";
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
  const result = publication(ids);
  expect(result).toEqual({
    repoId: target.repoId,
    base: target.baseSha,
    mutationIds: [a, b].sort(),
    key,
    branch: "nibbles/" + key,
    marker: "<!-- nibbles:" + key + " -->",
  });
  expect(ids).toEqual([b, a]);
  expect(publication([a, b])).toEqual(result);
  expect(publication([a]).key).not.toBe(result.key);
  expect(identitySchema.parse(result)).toEqual(result);
});
test("reject conflicting markers, unpinned forks, path segments and abbreviated commits", () => {
  const identity = publication([a, b]);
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
    expect(() => publication(mutations)).toThrow();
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
