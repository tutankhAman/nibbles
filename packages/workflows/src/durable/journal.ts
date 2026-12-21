import {
  createOmegaDurableTaskJournalRecord as create,
  filterOmegaDurableTaskJournalRecords as filterRecords,
  isOmegaDurableTaskJournalRecord,
  mergeOmegaDurableTaskJournalRecord as merge,
  normalizeOmegaDurableTaskJournalRecord as normalize,
  type JsonValue,
  type OmegaDurableTaskJournalRecord as JournalRecord,
  type OmegaDurableTaskJournalStore as Store,
} from "@future-agi/omega-core";
import { z } from "zod";
import { fingerprint } from "../../../contracts/src";
import { check, order, safe, workflow, type Scope } from "./state";

type Row = {
  node: string;
  key: string;
  status: string;
  generation: number;
  payload: string;
  checksum: string;
};
const protocol = "omega-workflow-tool-node-journal-step/v1";
const tool = z.enum(["scan", "engineer", "verify", "publish"]);
const inputSchema = z.strictObject({
  protocol: z.literal(protocol),
  nodeId: tool,
  name: tool,
  workflowId: z.literal(workflow),
  lineage: z.string(),
  superstep: z.int(),
  attempt: z.literal(1),
});
const resultSchema = z.object({ ref: z.string() });

function identity(scope: Scope, record: JournalRecord) {
  const { runId, sessionId } = scope.config;
  const input = inputSchema.parse(record.input);
  const node = input.nodeId;
  check(
    input.name === node &&
      input.superstep === order.indexOf(node) &&
      input.lineage === scope.run.lineage,
  );
  check(
    record.taskId === runId &&
      record.epochId === "runtime" &&
      record.stepKind === "activity",
  );
  const id = fingerprint(input);
  check(record.stepId === "tool-node-" + id);
  const metadata = record.metadata;
  check(metadata?.workflowNodeId === node && metadata.fingerprint === id);
  check(
    metadata.protocol === protocol &&
      metadata.occurrence === 1 &&
      typeof metadata.journalClaimId === "string",
  );
  check(fingerprint(metadata.tenancy) === fingerprint({ sessionId }));
  if (record.status === "succeeded")
    check(resultSchema.parse(record.result).ref === scope.ref(node));
  return node;
}

export function journal(scope: Scope) {
  const {
    db,
    config: { runId, generation },
  } = scope;
  const rows = db.query<Row, [string]>(
    "SELECT node,key,status,generation,payload,checksum FROM omega_journal WHERE run_id=?",
  );
  const put =
    db.query(`INSERT INTO omega_journal (run_id,node,key,status,generation,payload,checksum)
    VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(run_id,node) DO UPDATE SET status=excluded.status, generation=excluded.generation,
      payload=excluded.payload,checksum=excluded.checksum`);

  function parse({ checksum, ...row }: Row) {
    check(
      row.generation <= generation &&
        checksum === fingerprint({ runId, ...row }),
    );
    const raw: unknown = JSON.parse(row.payload);
    check(isOmegaDurableTaskJournalRecord(raw));
    const record = normalize(raw);
    check(record.idempotencyKey === row.key && record.status === row.status);
    check(identity(scope, record) === row.node);
    return record;
  }
  // Four tools, each with one slot for the lifetime of this workflow.
  function records() {
    return rows.all(runId).map(parse);
  }
  function byNode(node: string) {
    return records().find((r) => r.metadata?.workflowNodeId === node);
  }
  function save(input: Parameters<Store["save"]>[0]) {
    const next = normalize(input);
    const node = identity(scope, next);
    const prior = byNode(node);
    if (!prior) check(next.status === "started");
    else
      check(prior.metadata?.journalClaimId === next.metadata?.journalClaimId);
    const record = merge(prior, next);
    const { status, idempotencyKey: key } = record;
    const payload = JSON.stringify(record);
    const checksum = fingerprint({
      runId,
      node,
      key,
      status,
      generation,
      payload,
    });
    put.run(runId, node, key, status, generation, payload, checksum);
    return record;
  }
  const store: Store = {
    async get(key) {
      return safe(() => records().find((r) => r.idempotencyKey === key));
    },
    async list(filter) {
      return safe(() => filterRecords(records(), filter));
    },
    async save(input) {
      return scope.transaction(() => save(input));
    },
  };
  function reconcile(node: string, ok: boolean, result: JsonValue) {
    // Omega re-executes an interrupted idempotent node but leaves its
    // previous started record open. The operation ledger owns the result.
    scope.transaction(() => {
      const entry = byNode(node);
      check(entry);
      if (entry.status === "started") {
        save(
          create({
            ...entry,
            updatedAt: new Date().toISOString(),
            ...(ok
              ? { status: "succeeded", result }
              : { status: "failed", error: "Omega tool failed" }),
          }),
        );
      } else if (ok) {
        check(
          entry.status === "succeeded" &&
            fingerprint(entry.result) === fingerprint(result),
        );
      } else check(entry.status === "failed");
    });
  }
  return { journal: { store, runId }, reconcile, records };
}
export type Journal = ReturnType<typeof journal>;
