import { expect, test } from "bun:test";
import { digest, forkBase, target } from "../../../contracts/src";
import { publication } from "./identity";
import { observe } from "./observe";
const mark = publication([digest("one")], target.baseSha);
const sha = "c".repeat(40);
const branch = {
  ref: "refs/heads/" + mark.branch,
  object: { type: "commit", sha },
};
const repo = { id: target.repoId };
const pr = {
  number: 7,
  state: "open",
  user: { login: target.owner, id: 132681496 },
  draft: true,
  merged_at: null,
  body: "One\n\n" + mark.marker + "\n",
  head: { ref: mark.branch, sha, repo },
  base: { ref: "main", sha: target.baseSha, repo },
};

function see(refs: unknown, pulls: unknown, identity = mark) {
  const read = async (path: string) => {
    if (path === "git/matching-refs/heads/" + identity.branch) return refs;
    if (
      path ===
      "pulls?state=all&head=tutankhAman%3Anibbles%2F" +
        identity.key +
        "&per_page=100"
    )
      return pulls;
    throw Error("bad url");
  };
  return observe(read, identity);
}
test("read legacy and current drafts only at their own base", async () => {
  const current = publication(mark.mutationIds, forkBase);
  const ref = { ...branch, ref: "refs/heads/" + current.branch };
  const base = { ...pr.base, sha: forkBase };
  const draft = {
    ...pr,
    body: current.marker,
    head: { ...pr.head, ref: current.branch },
  };
  expect(await see([ref], [{ ...draft, base }], current)).toEqual({
    state: "draft",
    head: sha,
    pr: 7,
  });
  expect(await see([ref], [draft], current)).toEqual({ state: "conflict" });
  expect(await see([branch], [{ ...pr, base }])).toEqual({ state: "conflict" });
});
test("distinguish no operation, pushed commit and existing open draft through a marker across all states", async () => {
  expect(await see([], [])).toEqual({ state: "absent" });
  expect(await see([branch], [])).toEqual({ state: "branch", head: sha });
  expect(await see([branch], [pr])).toEqual({
    state: "draft",
    head: sha,
    pr: 7,
  });
  expect(
    await see([branch], [{ ...pr, body: mark.marker + "\r\nOther" }]),
  ).toMatchObject({ state: "draft", pr: 7 });
});
test("respect a human closure, merge, deletion, or ready-for-review conversion", async () => {
  const closed = { ...pr, state: "closed" };
  expect(await see([], [closed])).toEqual({
    state: "closed",
    pr: 7,
    head: sha,
  });
  expect(
    await see([branch], [{ ...closed, merged_at: "2026-12-20T12:00:00Z" }]),
  ).toMatchObject({ state: "merged", pr: 7 });
  expect(await see([branch], [{ ...pr, draft: false }])).toMatchObject({
    state: "human",
    pr: 7,
  });
  expect(await see([], [pr])).toEqual({ state: "conflict" });
});
test("a marker cannot certify an unrelated head, author, target, or ambiguous ref", async () => {
  for (const override of [
    { body: "missing" },
    { body: "prefix" + mark.marker },
    { body: pr.body + mark.marker },
    { user: { ...pr.user, id: 2 } },
    { number: 0 },
    { head: { ...pr.head, repo: { id: 23 } } },
    { head: { ...pr.head, ref: "main" } },
    { base: { ...pr.base, ref: "wrong" } },
    { base: { ...pr.base, sha: "a".repeat(40) } },
    { base: null },
    { head: { ...pr.head, sha: "f".repeat(40) } },
    { merged_at: "invalid" },
    { state: "open", merged_at: "2026-12-20T12:00:00Z" },
  ])
    expect(await see([branch], [{ ...pr, ...override }])).toEqual({
      state: "conflict",
    });
  for (const refs of [
    null,
    [null],
    [branch, branch],
    [{ ...branch, ref: branch.ref + "unrelated" }],
    [{ ...branch, object: { type: "blob", sha } }],
  ]) {
    expect(await see(refs, [])).toEqual({ state: "conflict" });
  }
  expect(await see([branch], [pr, pr])).toEqual({ state: "conflict" });
});
test("unavailable observations never look like clean absence", async () => {
  await expect(
    observe(async () => {
      throw Error("private");
    }, mark),
  ).rejects.toThrow(/^Fork observation unavailable$/);
  await expect(
    observe(async () => [], { ...mark, branch: "main" }),
  ).rejects.toThrow(/^Invalid publication$/);
});
