import { expect, test } from "bun:test";
import { digest, forkBase } from "../../../../packages/contracts/src";
import { publication } from "../../../../packages/adapters/src/fork/identity";
import { sample } from "./sample";
import { draftNote } from "./note";

test("a draft explains the verified behavior with immutable proof links and no private history", async () => {
  const { study, change } = await sample();
  const note = draftNote(change);
  const id = publication(change.mutationIds, change.base);
  expect(note.branch).toEqual(id.branch);
  expect(note.body.split(id.marker)).toHaveLength(2);
  expect(note.body).toContain(
    "https://github.com/tutankhAman/date-fns/commit/" + change.head,
  );
  expect(note.body).toContain(change.path);
  expect(note.body).toContain(change.proofs[0].mutationId);
  expect(note.body).toContain(change.proofs[0].studyDigest);
  expect(note.body).toContain("2 tests");
  expect(note.title).toContain(change.module);
  expect(note.body).toContain(change.titles[0]);
  expect(note.body).not.toContain(study.shiftId);
  expect(note.body).not.toMatch(/@|api.key|\/Users|Bearer/);
  expect(note.title).not.toMatch(/codex|phase/i);
});
test("invalid or unreviewed metadata cannot reach Markdown", async () => {
  const { change } = await sample();
  for (const tamper of [
    { head: "main" },
    { mutationIds: [digest("other")] },
    { path: "README.md" },
    { titles: ["@everyone"] },
    {
      proofs: [
        {
          ...change.proofs[0],
          changed: { detail: "private", reportDigest: digest("x") },
        },
      ],
    },
  ])
    expect(() => draftNote({ ...change, ...tamper })).toThrow();
});

test("the draft branch, marker and comparison bind the verified fork base", async () => {
  const { change } = await sample();
  const current = { ...change, base: forkBase, parent: forkBase } as const;
  const note = draftNote(current);
  const id = publication(change.mutationIds, forkBase);
  expect(note.branch).toBe(id.branch);
  expect(note.body).toContain(id.marker);
  expect(note.body).toContain("/compare/" + forkBase + "..." + change.head);
  expect(note.branch).not.toBe(draftNote(change).branch);
});
