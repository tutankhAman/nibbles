import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fingerprint, target } from "../../../packages/contracts/src";
import { timeline } from "../../../packages/contracts/src/timeline";
import { readStudy } from "../../../packages/workflows/src/bundle";
import { reply } from "./rpc/protocol";

const dir = join(import.meta.dir, "../../../examples/recovery");
function status(name: string) {
  const json = JSON.parse(readFileSync(join(dir, name + ".json"), "utf8"));
  const data = reply({ op: "status" }, json);
  if (!data || !("activeJob" in data)) throw Error("Missing recovery snapshot");
  return data;
}
test("the published recovery trail reuses the planner, restarts the scan and commits one matching study", async () => {
  const before = status("before"),
    after = status("after"),
    final = status("final");
  const study = await readStudy(join(dir, "study.json"));
  const events = readFileSync(join(dir, "events.jsonl"), "utf8")
    .trimEnd()
    .split("\n")
    .map((line) => timeline.parse(JSON.parse(line)));
  expect(events).toHaveLength(52);
  for (const [index, event] of events.entries()) {
    expect(event.seq).toBe(index + 1);
    expect(event.shiftId).toBe(study.shiftId);
    expect(event.at >= events[Math.max(index - 1, 0)].at).toBeTrue();
  }
  for (const s of [before, after, final]) {
    expect(s.shiftId).toBe(study.shiftId);
    expect(s.digest).toBe(fingerprint(before.plan));
    expect(s.deadline).toBe(before.created + 300000);
    expect(events[s.latest!.seq - 1]).toEqual(s.latest!);
  }
  for (const s of [before, after]) {
    expect(s).toMatchObject({
      activeJob: "0.scan",
      state: "running",
      checkpoint: 2,
      accepted: 0,
      totals: { requests: 1, tokens: 146, reservedRequests: 0 },
    });
  }
  expect(after.epoch).toBe(before.epoch + 1);
  expect(events.filter((e) => e.kind === "interruption")).toHaveLength(1);
  const starts = events.filter(
    (e) => e.outcome === "started" && e.kind === "step",
  );
  expect(
    starts.filter((e) => e.jobId === "0.scan").map((e) => e.attempt),
  ).toEqual([1, 2]);
  expect(starts.filter((e) => e.jobId === "0.planner")).toHaveLength(1);
  const billed = events.filter((e) => e.usage);
  expect(billed.map((e) => e.jobId)).toEqual([
    "0.planner",
    "0.investigator",
    "0.engineer",
  ]);
  const tokens = billed.reduce(
    (sum, { usage: u }) =>
      sum + (u!.totalTokens ?? u!.inputTokens! + u!.outputTokens!),
    0,
  );
  expect(final).toMatchObject({
    state: "completed",
    accepted: 1,
    blocked: 0,
    checkpoint: 9,
    totals: { requests: 3, tokens, unknown: 0, reservedTokens: 0 },
  });
  expect(study.signals.revision).toBe(target.baseSha);
  expect(study.finding?.proof.verdict).toBe("verified");
  expect(
    events.filter((e) => e.kind === "scope").map((e) => e.resultRef),
  ).toEqual([fingerprint(study)]);
  expect(readFileSync(join(dir, "test.patch"), "utf8")).toBe(
    study.finding!.patch.diff,
  );
});
