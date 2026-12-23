import { selectExport, verifyRun } from "../cli/src/verify-run";
import { events, findings, json, same } from "../cli/src/verification/archive";
import { timeline } from "../../packages/contracts/src/timeline";
import { projectReport, type ProjectInput } from "../runner/src/report";
import { blockSchema } from "../runner/src/report/schema";
import type { Sample } from "./src/sample";

// Only these reviewed exports may be served before dashboard pairing.
const paths = [
  "runs/9d5e465d-b8af-4aa7-87a6-129b9aacfae0",
  "examples/held/080f42f3-31df-4a70-a70a-c7550fb0622c",
  "examples/restart/04878b4b-8ff4-418e-8527-e8e6ca4f53e2",
];

export async function archives() {
  const cleanup = timeline.parse(
    await Bun.file(new URL("../../docs/cleanup.jsonl", import.meta.url)).json(),
  );
  const samples: Sample[] = [];
  for (const path of paths) {
    const root = selectExport(path);
    await verifyRun(root);
    const status = json(root, "status") as ProjectInput["status"];
    const checks = json(root, "checks") as ProjectInput["checks"];
    const log = Array.from(events(root), (event) => timeline.parse(event));
    const load = findings(root, status.accepted);
    const studies = new Map<string, unknown>();
    const results = [];
    for (const event of log) {
      if (event.kind !== "scope") continue;
      const ref = event.resultRef ?? null;
      if (ref) studies.set(ref, await load(ref));
      const code =
        /^Study blocked \(([a-z]+)\)$/.exec(event.message)?.[1] ?? null;
      const reason = code === null ? null : blockSchema.parse(code);
      results.push({ slot: event.slot, ref, reason, at: Date.parse(event.at) });
    }
    const projection = projectReport({
      status,
      checks,
      events: log,
      results,
      read: (ref) => studies.get(ref),
    });
    const { report } = projection;
    if (!same(report, json(root, "report")))
      throw Error("Archive report mismatch");
    const rows: Sample["rows"] = [];
    for (;;) {
      const page = projection.findings({ offset: rows.length, limit: 100 });
      rows.push(...page.items);
      if (rows.length === page.total) break;
      if (!page.items.length) throw Error("Incomplete archive");
    }
    const proofs = rows.map((row) =>
      projection.proof(row.slot, row.mutationId),
    );
    const sample: Sample = { report, status, events: log, rows, proofs };
    if (path === paths[0]) {
      if (
        cleanup.shiftId !== status.shiftId ||
        cleanup.inputDigest !== status.digest ||
        cleanup.seq !== report.cursor + 1 ||
        cleanup.kind !== "recovery" ||
        cleanup.outcome !== "succeeded" ||
        cleanup.message !== "Cleanup verified after restart" ||
        !status.ended ||
        Date.parse(cleanup.at) <= status.ended
      )
        throw Error("Invalid cleanup receipt");
      sample.cleanup = { at: cleanup.at, seq: cleanup.seq };
    }
    samples.push(sample);
  }
  return samples;
}
