import type { Database } from "bun:sqlite";
import { isDeepStrictEqual } from "node:util";
import { hash } from "../../../contracts/src/identity";

// The graph is linear, without loops or fan-out. Its SDK fingerprint and
// checkpoint contract must be upgraded together when the workflow changes.
export const workflow = "mutation-trial";
export const version = "1";
export const graph =
  "bf75064fffd53068b8652d58f42cb613ef517644aa598f269504a8e62f792a43";
export const order = [
  "input",
  "planner",
  "scan",
  "investigator",
  "engineer",
  "verify",
  "publish",
  "final",
];

export type DurableConfig = {
  runId: string;
  sessionId: string;
  inputDigest: string;
  generation: number;
  assertActive: () => void;
  refFor: (node: string) => string | undefined;
  checkpointed: (seq: number, superstep: number, phase: string) => void;
  boundary?: (
    stage: "before-checkpoint" | "after-checkpoint",
    seq: number,
  ) => void;
};

export class DurableStateError extends Error {
  constructor() {
    super("Invalid Omega recovery state");
    this.name = "DurableStateError";
  }
}

export function check(condition: unknown): asserts condition {
  if (!condition) throw new DurableStateError();
}

export function safe<T>(read: () => T): T {
  try {
    return read();
  } catch {
    throw new DurableStateError();
  }
}

export const omegaSql = `
CREATE TABLE IF NOT EXISTS omega_runs (
  run_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  input_digest TEXT NOT NULL,
  version TEXT NOT NULL,
  graph TEXT NOT NULL,
  lineage TEXT,
  generation INTEGER NOT NULL CHECK (generation >= 0),
  seq INTEGER NOT NULL DEFAULT 0 CHECK (seq >= 0)
) STRICT;
CREATE TABLE IF NOT EXISTS omega_checkpoints (
  run_id TEXT NOT NULL REFERENCES omega_runs(run_id),
  seq INTEGER NOT NULL CHECK (seq > 0),
  generation INTEGER NOT NULL,
  superstep INTEGER NOT NULL,
  phase TEXT NOT NULL,
  payload TEXT NOT NULL,
  refs TEXT NOT NULL,
  checksum TEXT NOT NULL,
  PRIMARY KEY(run_id,seq)
) STRICT;
CREATE TABLE IF NOT EXISTS omega_journal (
  run_id TEXT NOT NULL REFERENCES omega_runs(run_id),
  node TEXT NOT NULL,
  key TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('started','succeeded','failed')),
  generation INTEGER NOT NULL,
  payload TEXT NOT NULL,
  checksum TEXT NOT NULL,
  PRIMARY KEY(run_id,node),
  UNIQUE(run_id,key)
) STRICT;
`;

type Run = {
  run_id: string;
  session_id: string;
  input_digest: string;
  version: string;
  graph: string;
  lineage: string | null;
  generation: number;
  seq: number;
};

export function bind(db: Database, options: DurableConfig) {
  const config = { ...options };
  const { runId, sessionId, inputDigest, generation } = config;
  const read = db.query<Run, [string]>(
    "SELECT * FROM omega_runs WHERE run_id=?",
  );
  const run = db
    .transaction(() => {
      config.assertActive();
      for (const value of [runId, sessionId, inputDigest]) hash.parse(value);
      check(Number.isSafeInteger(generation) && generation >= 0);
      db.run(
        `INSERT INTO omega_runs (run_id,session_id,input_digest,version,graph,generation)
      VALUES (?,?,?,?,?,?) ON CONFLICT(run_id) DO NOTHING`,
        [runId, sessionId, inputDigest, version, graph, generation],
      );
      const row = read.get(runId);
      check(
        row && row.session_id === sessionId && row.input_digest === inputDigest,
      );
      check(
        row.version === version &&
          row.graph === graph &&
          row.generation <= generation,
      );
      check((row.seq === 0) === (row.lineage === null));
      if (row.generation !== generation) {
        db.run("UPDATE omega_runs SET generation=? WHERE run_id=?", [
          generation,
          runId,
        ]);
        row.generation = generation;
      }
      return row;
    })
    .immediate();

  const committed = new Map<string, string>();
  function active() {
    config.assertActive();
    check(isDeepStrictEqual(read.get(runId), run));
    for (const [node, ref] of committed) check(config.refFor(node) === ref);
  }
  function transaction<T>(write: () => T): T {
    return safe(() =>
      db
        .transaction(() => {
          active();
          return write();
        })
        .immediate(),
    );
  }
  function ref(node: string) {
    const value = hash.parse(config.refFor(node));
    check(!committed.has(node) || committed.get(node) === value);
    committed.set(node, value);
    return value;
  }
  return { db, config, run, active, transaction, ref };
}

export type Scope = ReturnType<typeof bind>;
