import { publication } from "../../../../packages/adapters/src/fork/identity";
import type { Draft } from "../../../../packages/adapters/src/fork/transport";
import { fork } from "../../../../packages/adapters/src/gate/models";
import {
  changeSchema,
  type Change,
} from "../../../../packages/workflows/src/change";

function title(change: Change) {
  const behavior = change.titles[0];
  const name = change.module + " - " + behavior;
  if (
    change.titles.length === 1 &&
    name.length <= 120 &&
    !/codex|phase/i.test(behavior)
  )
    return name;
  return "Test edge cases in " + change.module;
}

export function draftNote(value: Change): Draft {
  const change = changeSchema.parse(value);
  const { branch, marker } = publication(change.mutationIds, change.base);
  const { head, base, timezone, path, proofs } = change;
  const [suite] = proofs;
  const details = proofs.map((p) =>
    [
      "### " + p.proposal.title,
      "",
      "The existing suite passed on a temporary change to the implementation. The added assertion caught that change on replay.",
      "",
      "- Mutation `" + p.mutationId + "`",
      "- Failure `" + p.changed.detail + "`",
      "- Study `" + p.studyDigest + "`",
      "- Verification `" + p.proofDigest + "`",
    ].join("\n"),
  );
  const body = [
    "Only `" +
      path +
      "` changes. Please review the expected behavior before merging.",
    "## Initial verification",
    "The suite went from " +
      suite.baselinePassed +
      " to " +
      suite.cleanPassed +
      " tests. Two clean reruns passed in `" +
      timezone +
      "`. The verifier ran each mutation separately and checked the final test file.",
    ...details,
    "[Open the first commit and proof](" +
      fork +
      "/commit/" +
      head +
      ") · [Compare against the tested base](" +
      fork +
      "/compare/" +
      base +
      "..." +
      head +
      ")",
    "Each follow-up commit carries its own proof. Review checks on the latest head.",
    marker,
  ].join("\n\n");
  return { title: title(change), branch, body };
}
