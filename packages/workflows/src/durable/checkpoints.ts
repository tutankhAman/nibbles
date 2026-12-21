import type { AgentWorkflowCheckpoint } from "@future-agi/omega-core";
import { isDeepStrictEqual as equal } from "node:util";
import { z } from "zod";
import { fingerprint } from "../../../contracts/src";
import type { Journal } from "./journal";
import { check, graph, order, safe, workflow, type Scope } from "./state";

type Row = {
  seq: number;
  generation: number;
  superstep: number;
  phase: string;
  payload: string;
  refs: string;
  checksum: string;
};
const ids = z.array(z.string()).max(order.length);
const shape = z.strictObject({
  id: z.string().min(1),
  graphFingerprint: z.literal(graph),
  phase: z.enum(["after_superstep", "failed", "finished"]),
  superstep: z
    .int()
    .min(-1)
    .max(order.length - 1),
  createdAt: z.iso.datetime(),
  completedNodeIds: ids,
  scheduledNodeIds: ids,
  matchedEdgeIds: ids,
  nextNodeIds: ids,
  state: z.strictObject({
    input: z.string(),
    nodes: z.record(z.string(), z.json()),
    steps: z.array(z.json()).max(order.length),
    toolJournalRunId: z.string().regex(/^workflow_lineage_[a-f0-9-]{36}$/),
  }),
});
type Snapshot = z.infer<typeof shape>;

function structure(cp: Snapshot) {
  const count = cp.superstep + 1;
  const completed = order.slice(0, count - Number(cp.phase === "failed"));
  check(equal(cp.completedNodeIds, completed));
  check(equal(cp.scheduledNodeIds, order.slice(0, count)));
  check(equal(Object.keys(cp.state.nodes), completed));
  check(cp.state.steps.length === count);
  check(cp.phase !== "finished" || count === order.length);
  const next =
    cp.phase === "after_superstep" ? order.slice(count, count + 1) : [];
  check(equal(cp.nextNodeIds, next));
  const edges = order
    .slice(1, completed.length + 1)
    .map((to, i) => order[i] + "-" + to);
  check(equal(cp.matchedEdgeIds, edges));
  for (const [i, value] of cp.state.steps.entries()) {
    const step = z
      .object({
        nodeId: z.string(),
        status: z.string(),
        superstep: z.int(),
        output: z.unknown(),
      })
      .parse(value);
    check(step.nodeId === order[i] && step.superstep === i);
    if (i === completed.length) check(step.status === "failed");
    else
      check(
        step.status === "succeeded" &&
          equal(step.output, cp.state.nodes[step.nodeId]),
      );
  }
}

function references(scope: Scope, tools: Journal, cp: Snapshot) {
  structure(cp);
  check(
    scope.run.lineage === null ||
      cp.state.toolJournalRunId === scope.run.lineage,
  );
  const records = tools.records();
  const refs: Record<string, string> = {};
  for (const node of cp.completedNodeIds) {
    const value = cp.state.nodes[node];
    if (node === "input") check(value === cp.state.input);
    else if (node === "final") check(equal(value, { ref: refs.publish }));
    else {
      refs[node] = scope.ref(node);
      if (node === "planner" || node === "investigator") {
        const agent = z.object({
          agentId: z.literal(node),
          sessionId: z.literal(scope.config.sessionId),
        });
        agent.parse(value);
      } else {
        const entry = records.find((r) => r.metadata?.workflowNodeId === node);
        const output = z
          .object({
            name: z.literal(node),
            ok: z.literal(true),
            content: z.unknown(),
          })
          .parse(value);
        check(
          entry?.status === "succeeded" && equal(entry.result, output.content),
        );
      }
    }
  }
  return JSON.stringify(refs);
}

function decode(payload: string) {
  check(payload.length <= 256 * 1024);
  return shape.parse(JSON.parse(payload));
}

export function restore(
  scope: Scope,
  tools: Journal,
): AgentWorkflowCheckpoint | undefined {
  const {
    db,
    run,
    config: { runId, generation },
  } = scope;
  check(tools.records().every((r) => r.status !== "failed"));
  const rows = db
    .query<Row, [string, number]>(
      `SELECT seq,generation,superstep,phase,payload,refs,checksum FROM omega_checkpoints
       WHERE run_id=? AND seq>? ORDER BY seq DESC LIMIT 3`,
    )
    .all(runId, run.seq - 3);
  for (const { checksum, ...row } of rows) {
    check(row.seq <= run.seq && row.generation <= generation);
    if (checksum !== fingerprint({ runId, ...row })) continue;
    const cp = decode(row.payload);
    check(
      cp.phase !== "failed" &&
        cp.superstep === row.superstep &&
        cp.phase === row.phase,
    );
    check(references(scope, tools, cp) === row.refs);
    return cp;
  }
  check(run.seq === 0);
}

export function checkpointWriter(scope: Scope, tools: Journal) {
  const { db, run, config } = scope;
  const { runId, generation } = config;
  const insert = db.query(`INSERT INTO omega_checkpoints
    (run_id,seq,generation,superstep,phase,payload,refs,checksum) VALUES(?,?,?,?,?,?,?,?)`);
  return (snapshot: AgentWorkflowCheckpoint, ctx: { workflowId: string }) =>
    safe(() => {
      check(ctx.workflowId === workflow);
      const payload = JSON.stringify(snapshot);
      const cp = decode(payload);
      const { superstep, phase } = cp;
      const lineage = cp.state.toolJournalRunId;
      const seq = run.seq + 1;
      config.boundary?.("before-checkpoint", seq);
      scope.transaction(() => {
        const refs = references(scope, tools, cp);
        const checksum = fingerprint({
          runId,
          seq,
          generation,
          superstep,
          phase,
          payload,
          refs,
        });
        insert.run(
          runId,
          seq,
          generation,
          superstep,
          phase,
          payload,
          refs,
          checksum,
        );
        db.run("UPDATE omega_runs SET seq=?,lineage=? WHERE run_id=?", [
          seq,
          lineage,
          runId,
        ]);
        config.checkpointed(seq, superstep, phase);
      });
      run.seq = seq;
      run.lineage = lineage;
      config.boundary?.("after-checkpoint", seq);
    });
}
