import { target } from "../../../contracts/src";

const key = "f".repeat(64);
export const expected = {
  pr: 1,
  base: target.baseSha,
  branch: "nibbles/" + key,
  marker: "<!-- nibbles:" + key + " -->",
  head: "b".repeat(40),
  paths: ["pkgs/core/src/isBefore/test.ts"],
};
const repo = { id: target.repoId };
export const owner = {
  number: expected.pr,
  head: { repo, ref: expected.branch, sha: expected.head },
  base: { repo, ref: target.branch, sha: target.baseSha },
};
export const merge = "c".repeat(40);
export const pull = {
  ...owner,
  state: "open",
  draft: true,
  merged: false,
  changed_files: 1,
  merge_commit_sha: merge,
  body: "Test one boundary\r\n" + expected.marker,
};
export const files = [
  {
    filename: expected.paths[0],
    status: "modified",
    additions: 2,
    deletions: 0,
    patch: "@@ -10,2 +10,4 @@\n existing\n lines\n+\n+new test",
  },
];
