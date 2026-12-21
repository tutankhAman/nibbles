import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { publication } from "../../../packages/adapters/src/fork/identity";
import { gateSchema } from "../../../packages/adapters/src/gate";
import {
  mappedMerge,
  snapshot,
} from "../../../packages/adapters/src/gate/snapshot";
import { rankingSchema } from "../../../packages/adapters/src/ranking";
import {
  forkBase,
  target,
  fingerprint,
  parseAppend,
} from "../../../packages/contracts/src";
import { timeline } from "../../../packages/contracts/src/timeline";
import { readStudy } from "../../../packages/workflows/src/bundle";
import { changeSchema } from "../../../packages/workflows/src/change";
import { reply } from "./rpc/protocol";

const dir = join(import.meta.dir, "../../../examples/draft");
const read = (name: string) =>
  JSON.parse(readFileSync(join(dir, name + ".json"), "utf8"));

test("the live interval draft links one ranked scope, proposal, verification and GitHub write to its recorded and later checks", async () => {
  const study = await readStudy(join(dir, "study.json"));
  const final = reply({ op: "status", shiftId: study.shiftId }, read("final"));
  if (!final || !("activeJob" in final)) throw Error("Missing final snapshot");
  const events = readFileSync(join(dir, "events.jsonl"), "utf8")
    .trimEnd()
    .split("\n")
    .map((l) => timeline.parse(JSON.parse(l)));
  for (const [i, event] of events.entries()) {
    expect(event).toMatchObject({ seq: i + 1, shiftId: study.shiftId });
    expect(Date.parse(event.at)).toBeGreaterThanOrEqual(
      Date.parse(events[Math.max(i - 1, 0)].at),
    );
  }
  expect(events.at(-1)).toEqual(final.latest!);
  expect(final.digest).toBe(fingerprint(final.plan));
  expect(final).toMatchObject({
    state: "completed",
    accepted: 1,
    blocked: 0,
    totals: {
      requests: 3,
      prs: 1,
      tokens: 9928,
      unknown: 0,
      reservedTokens: 0,
    },
  });
  expect(events.filter((e) => e.usage).map((e) => e.role)).toEqual([
    "planner",
    "investigator",
    "engineer",
  ]);
  const ranking = rankingSchema.parse(read("ranking"));
  expect(final.schedule?.ref).toBe(fingerprint(ranking));
  expect(ranking.rows[0]).toMatchObject({
    module: study.module,
    signals: study.signals,
  });
  const change = changeSchema.parse(read("change"));
  const proof = change.proofs[0];
  expect(final.plan.target.baseSha).toBe(change.base);
  expect(change.head).toBe("898f5ab37c7282cf3f70aa6a878aaa82981d3e54");
  const finding = study.finding!;
  expect(finding.proof.verdict).toBe("verified");
  expect(proof).toMatchObject({
    mutationId: finding.mutation.id,
    studyDigest: fingerprint(study),
    proofDigest: fingerprint(finding.proof),
    proposal: study.proposal!.proposal,
    baselinePassed: 3148,
    cleanPassed: 3149,
    reruns: 2,
  });
  expect(parseAppend(change.diff, change.path)!.block).toBe(
    parseAppend(finding.patch.diff, change.path)!.block,
  );
  const { key, branch } = publication(change.mutationIds, change.base);
  const recorded = gateSchema.parse(read("recorded"));
  const current = gateSchema.parse(read("observed"));
  expect(recorded).toMatchObject({
    head: change.head,
    branch,
    pr: 1,
    status: "unavailable",
  });
  expect(current).toMatchObject({
    head: change.head,
    branch,
    pr: 1,
    status: "failed",
    sonar: { status: "ready", revision: change.head },
  });
  expect(current.checks.find((c) => c.name === "Browser tests")).toMatchObject({
    status: "failed",
    runId: 50787004701,
  });
  const write = (kind: string) =>
    events.filter((e) => e.jobId === "0.fork.0." + kind);
  expect(write("push").map((e) => e.outcome)).toEqual(["started", "succeeded"]);
  expect(write("pr").map((e) => e.outcome)).toEqual(["started", "succeeded"]);
  expect(write("push")[1].resultRef).toBe(
    fingerprint({ key, head: change.head, state: "pushed" }),
  );
  expect(write("pr")[1].resultRef).toBe(
    fingerprint({ key, head: change.head, state: "draft", pr: 1 }),
  );
  const refs = new Set(events.map((e) => e.resultRef));
  for (const value of [ranking, study, change, recorded])
    expect(refs.has(fingerprint(value))).toBe(true);
  expect(refs.has(fingerprint(current))).toBe(false);
});

test("the human update can be observed separately without retargeting the recorded draft", () => {
  const change = changeSchema.parse(read("change"));
  const recorded = gateSchema.parse(read("recorded"));
  const observed = gateSchema.parse(read("observed"));
  for (const [value, name] of [
    [recorded, "recorded"],
    [observed, "observed"],
  ] as const) {
    expect(value).not.toHaveProperty("base");
    expect(fingerprint(value)).toBe(fingerprint(read(name)));
  }
  const { branch, marker } = publication(change.mutationIds, change.base);
  const original = {
    pr: recorded.pr,
    base: change.base,
    head: change.head,
    branch,
    marker,
    paths: [change.path],
  };
  const head = "d7e2c36a4791333f7df9867954e4306c6792500c";
  const merge = "a2fb0e8ea9dc96a354752d91f4dc0f6e0540a8a4";
  const latest = { ...original, base: forkBase, head } as const;
  const repo = { id: target.repoId };
  const pr = {
    number: original.pr,
    state: "open",
    draft: true,
    merged: false,
    changed_files: 1,
    body: marker,
    merge_commit_sha: merge,
    base: { repo, ref: target.branch, sha: forkBase },
    head: { repo, ref: branch, sha: head },
  };
  expect(snapshot(pr, original)).toBeUndefined();
  expect(snapshot(pr, latest)).toBe(merge);
  const synthetic = { sha: merge, parents: [{ sha: forkBase }, { sha: head }] };
  expect(mappedMerge(synthetic, merge, latest)).toBeTrue();
  expect(mappedMerge(synthetic, merge, original)).toBeFalse();
  const human = {
    sha: head,
    parents: [{ sha: change.head }, { sha: forkBase }],
  };
  expect(mappedMerge(human, head, original)).toBeFalse();
  expect(publication(change.mutationIds, forkBase).branch).not.toBe(branch);
  expect(recorded.status).toBe("unavailable");
  expect(observed.status).toBe("failed");
});
