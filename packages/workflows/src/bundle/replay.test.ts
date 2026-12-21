import { expect, test } from "bun:test";
import type { Proposal } from "../../../adapters/src/engineer";
import { digest, makeMutation } from "../../../contracts/src";
import type { TrialTest } from "../proof";
import { example } from "./example";
import { replayStudy } from "./replay";

async function fixture() {
  const { study, originalTest, testSource, patch, test: run } = await example();
  const calls: unknown[] = [];
  const [selected, hidden] = study.mutations;
  const mutation = { ...selected, reportId: "43" };
  const scan = {
    mutations: [{ ...hidden, reportId: "42" }, mutation],
    reportDigest: digest("fresh"),
  };
  const generated = { originalTest, testSource, patch: structuredClone(patch) };
  const test: TrialTest = async (name, options) => {
    calls.push(["test", name, options]);
    return {
      ...(await run(name, options)),
      reportDigest: digest("rerun"),
      detail: "fresh",
    };
  };
  const ports = {
    async scan(name: string) {
      calls.push(["scan", name]);
      return scan;
    },
    async patch(name: string, proposal: Proposal) {
      calls.push(["patch", name, proposal]);
      return generated;
    },
    test,
  };
  return { study, ports, calls, mutation, scan, generated };
}

const failure = /^Replay failed$/;

test("rejects unverified or corrupted saved evidence before scanning", async () => {
  const { study, ports, calls } = await fixture();
  const finding = study.finding!;
  for (const saved of [
    null,
    { ...finding, id: digest("forged") },
    { ...finding, proof: { ...finding.proof, verdict: "rejected" as const } },
  ]) {
    await expect(
      replayStudy({ ...study, finding: saved }, ports),
    ).rejects.toThrow(failure);
  }
  expect(calls).toEqual([]);
});

for (const port of ["scan", "patch", "test"] as const) {
  test(`redacts ${port} failures`, async () => {
    const { study, ports } = await fixture();
    ports[port] = async () => {
      throw new Error("private input");
    };
    await expect(replayStudy(study, ports)).rejects.toThrow(failure);
  });
}

test("rejects scan drift or malformed records before generating a patch", async () => {
  const { study, ports, calls, scan } = await fixture();
  const [hidden, selected] = scan.mutations;
  for (const mutations of [
    [selected],
    [hidden],
    [selected, selected],
    [selected, hidden, hidden],
    [selected, { ...hidden, status: "NoCoverage" as const }],
    [hidden, { ...selected, status: "Killed" as const }],
    [selected, { ...hidden, replacement: "forged" }],
    [selected, makeMutation({ ...hidden, module: "isAfter" })],
    [selected, makeMutation({ ...hidden, sourceDigest: digest("other") })],
    [hidden, makeMutation({ ...selected, replacement: "another survivor" })],
  ]) {
    scan.mutations = mutations;
    await expect(replayStudy(study, ports)).rejects.toThrow(failure);
  }
  scan.mutations = [hidden, selected];
  scan.reportDigest = "invalid";
  await expect(replayStudy(study, ports)).rejects.toThrow(failure);
  expect(calls.every((call) => Array.isArray(call) && call[0] === "scan")).toBe(
    true,
  );
});

test("rejects altered bytes, context and patch metadata before testing", async () => {
  const { study, ports, generated, calls } = await fixture();
  const { patch, originalTest, testSource } = generated;
  const diff = patch.diff.replace("@@ -", "index abc..def 100644\n@@ -");
  for (const change of [
    { testSource: testSource + " " },
    { originalTest: originalTest + "\n" },
    { patch: { ...patch, title: "another title" } },
    { patch: { ...patch, diff, id: digest(diff) } },
    { patch: { ...patch, afterDigest: digest("forged") } },
  ]) {
    await expect(
      replayStudy(study, {
        ...ports,
        patch: async () => ({ ...generated, ...change }),
      }),
    ).rejects.toThrow(failure);
  }
  expect(calls).toEqual(Array(5).fill(["scan", study.module]));
});

test("a patch callback cannot rewrite the proposal used to validate the source", async () => {
  const { study, ports, generated, calls } = await fixture();
  const original = structuredClone(study);
  ports.patch = async (_, proposal) => {
    proposal.args[0] = 8;
    return generated;
  };
  await expect(replayStudy(study, ports)).rejects.toThrow(failure);
  expect(study).toEqual(original);
  expect(calls).toEqual([["scan", study.module]]);
});

for (const count of ["passed", "skipped"] as const) {
  test(`rejects a verified matrix with drift in ${count}`, async () => {
    const { study, ports, calls } = await fixture();
    const run = ports.test;
    ports.test = async (...args) => {
      const observation = await run(...args);
      return { ...observation, [count]: observation[count] + 1 };
    };
    await expect(replayStudy(study, ports)).rejects.toThrow(failure);
    expect(calls).toHaveLength(8);
  });
}

test("rejects fresh evidence that no longer detects the survivor", async () => {
  const { study, ports } = await fixture();
  const run = ports.test;
  ports.test = (name, options) =>
    run(name, { ...options, mutation: undefined });
  await expect(replayStudy(study, ports)).rejects.toThrow(failure);
});

test("rescans once, regenerates, then runs all six stages with fresh evidence", async () => {
  const { study, ports, calls, mutation, generated } = await fixture();
  const result = await replayStudy(study, ports);
  const name = study.module;
  const options = {
    testSource: generated.testSource,
    title: generated.patch.title,
  };
  expect(calls).toEqual([
    ["scan", name],
    ["patch", name, study.proposal!.proposal],
    ["test", name, undefined],
    ["test", name, { mutation }],
    ["test", name, options],
    ["test", name, options],
    ["test", name, { ...options, mutation }],
    ["test", name, { ...options, quality: true }],
  ]);
  const saved = study.finding!;
  expect(result).toEqual({
    ...saved,
    mutation,
    proof: {
      ...saved.proof,
      runs: saved.proof.runs.map((run) => ({
        ...run,
        detail: "fresh",
        reportDigest: digest("rerun"),
      })),
    },
  });
});
