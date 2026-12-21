import { readFileSync } from "node:fs";
import { join } from "node:path";
import { publication } from "../../../../packages/adapters/src/fork/identity";
import { gateSchema } from "../../../../packages/adapters/src/gate";
import { fingerprint } from "../../../../packages/contracts/src";
import { timeline } from "../../../../packages/contracts/src/timeline";
import { parseStudy } from "../../../../packages/workflows/src/bundle";
import { changeSchema } from "../../../../packages/workflows/src/change";
import type { ProjectInput } from "./schema";

export function recording(name: "draft" | "recovery" = "recovery") {
  const file = (path: string) =>
    readFileSync(
      join(import.meta.dir, "../../../../examples", name, path),
      "utf8",
    );
  const status: ProjectInput["status"] = JSON.parse(file("final.json"));
  const events = file("events.jsonl")
    .trimEnd()
    .split("\n")
    .map((line) => timeline.parse(JSON.parse(line)));
  const study = parseStudy(JSON.parse(file("study.json")).study);
  const scope = events.find((e) => e.kind === "scope")!;
  const result = {
    slot: scope.slot,
    ref: scope.resultRef!,
    at: Date.parse(scope.at),
    reason: null,
  };
  const { shiftId } = status;
  const checks: ProjectInput["checks"] = {
    shiftId,
    output: status.plan.output,
    publications: [],
  };
  if (name === "draft") {
    const change = changeSchema.parse(JSON.parse(file("change.json")));
    const gate = gateSchema.parse(JSON.parse(file("recorded.json")));
    const gateRef = fingerprint(gate);
    const { key, branch, marker, mutationIds } = publication(
      change.mutationIds,
      change.base,
    );
    const { module, timezone, path, parent, head } = change;
    const row = {
      slot: scope.slot,
      round: 0,
      state: gate.status,
      updated: Date.parse(events.find((e) => e.resultRef === gateRef)!.at),
      key,
      branch,
      marker,
      mutationIds,
      module,
      timezone,
      path,
      parent,
      head,
      pr: gate.pr,
      url: gate.url,
      changeRef: fingerprint(change),
      studyRef: change.proofs[0].studyDigest,
      gateRef,
      gate,
    };
    checks.publications.push({
      ...row,
      evidenceDigest: fingerprint({ shiftId, ...row }),
    });
  }
  const input: ProjectInput = {
    status,
    events,
    results: [result],
    checks,
    read(ref) {
      if (ref !== fingerprint(study)) throw Error("Unexpected vault read");
      return study;
    },
  };
  return { input, events, status, checks, study, result, file };
}
