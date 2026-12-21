import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { Database } from "bun:sqlite";
import {
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readGate } from "../../../packages/adapters/src/gate";
import { trialPlan } from "../../../packages/contracts/src";
import { ledgerSql } from "../../../packages/storage/src/ledger";
import {
  Registry,
  shiftSql,
} from "../../../packages/storage/src/shifts/registry";
import { recordedChecks, type Checks } from "../../runner/src/publish/summary";
import { sandbox } from "../../runner/src/publish/sandbox";
import { serveRunner, type RequestData } from "../../runner/src/rpc";
import { remote, remoteHelp } from "./remote";

let root: string;
let db: Database;
let registry: Registry;
let server: ReturnType<typeof serveRunner>;
const seen: RequestData[] = [];
let checks: Checks | undefined;
const at = Date.parse("2026-12-20T10:00:00Z");
function handle(request: RequestData): unknown {
  seen.push(request);
  const current = registry.active();
  switch (request.op) {
    case "checks":
      return checks;
    case "health":
      return { live: true, ready: true, pid: process.pid };
    case "start":
      return registry.start(request.key, request.plan, at);
    case "history":
      return registry.page(request.offset, request.limit);
    case "status": {
      if (!current) return null;
      const { shiftId } = current;
      return {
        ...current,
        totals: registry.ledger.totals(shiftId),
        latest: registry.events(shiftId, 0, 300).at(-1),
        activeJob: "0.scan",
        checkpoint: 3,
      };
    }
    case "events":
      return registry.events(request.shiftId, request.after, request.limit);
    case "pause":
    case "resume":
    case "end":
      return {
        kind: request.revision === 1 ? "accepted" : "conflict",
        shiftId: request.shiftId,
        state: "pausing",
        revision: 2,
      };
    default:
      throw Error("Unexpected request");
  }
}
beforeEach(() => {
  root = mkdtempSync(join(realpathSync(tmpdir()), "remote-"));
  db = new Database(":memory:", { strict: true });
  db.exec(ledgerSql + shiftSql);
  registry = new Registry(db);
  seen.length = 0;
  checks = undefined;
  server = serveRunner(root, handle);
});
afterEach(async () => {
  await server.close();
  db.close();
  rmSync(root, { recursive: true, force: true });
});

async function run(...args: string[]) {
  const out: string[] = [],
    err: string[] = [];
  const code = await remote(args, {
    dataRoot: root,
    out: (line) => out.push(line),
    progress: (line) => err.push(line),
  });
  return { code, out, err, text: out.join("\n") };
}

test("explicit starts select the default or named module and reuse keys", async () => {
  expect(remoteHelp.join(" ")).toContain("start --live");
  const start = await run("start", "--live", "--key", "start.1", "--json");
  expect(start.code).toBe(0);
  expect(start.out).toHaveLength(1);
  expect(seen[0]).toEqual({
    op: "start",
    plan: trialPlan("isWithinInterval"),
    key: "start.1",
  });
  expect(
    (await run("start", "--live", "--key", "start.1", "--json")).text,
  ).toEqual(start.text);
  expect(start.err).toEqual([]);
  const duplicate = await run("start", "--live");
  expect(duplicate.code).toBe(0);
  expect(duplicate.out).toHaveLength(1);
  expect(duplicate.out[0]).toContain("existing");
  expect(duplicate.out[0]).toContain(JSON.parse(start.text).shiftId);
  expect(duplicate.err.join("\n")).toContain("nibbles dashboard");
  expect(duplicate.err.join("\n")).toContain(
    "http://127.0.0.1:4318/shifts/" + JSON.parse(start.text).shiftId,
  );
  expect(duplicate.text).toContain("existing");
  const conflict = await run("start", "--live", "--module", "isWithinYear");
  expect(conflict.code).toBe(1);
  expect(conflict.text).toContain("conflict");
  expect(conflict.err.join("\n")).not.toContain("nibbles dashboard");
});

test("invalid options and unsafe plans never contact the runner", async () => {
  const plan = join(root, "private.json");
  const link = join(root, "linked.json");
  const id = crypto.randomUUID();
  const start = ["start", "--live"];
  for (const args of [
    [],
    ["start"],
    ["start", "--module", "isAfter"],
    ["checks"],
    ["checks", "bad"],
    ["checks", id, "--live"],
    ["checks", id, "--refresh", "--refresh"],
    ["checks", id, id],
    ["status", "bad"],
    ["status", id, id],
    ["health", "--json", "--json"],
    ["history", "--other"],
    ["unknown"],
    ["export"],
    ["pause"],
    ["pause", id, "--key", "bad key"],
    ["resume", id, "--revision", "1.0"],
    ["events", id, "--after", "-1"],
    ["events", id, "--limit", "301"],
    ["events", id, "--limit", "0"],
    ["events", id, "--after"],
    ["events", id, "--after", "0", "--after", "1"],
    [...start, "--key", "bad key"],
    [...start, "--key"],
    [...start, "--module", "bad-path"],
    [...start, "--plan", plan, "--module", "isAfter"],
    [...start, "--plan", plan],
    [...start, "--plan", root],
  ]) {
    expect((await run(...args)).code).toBe(1);
  }
  for (const text of [
    "private",
    "{}",
    '{"__proto__":{}}',
    " ".repeat(131073),
  ]) {
    writeFileSync(plan, text);
    const reply = await run(...start, "--plan", plan, "--json");
    expect(reply.code).toBe(1);
    expect(reply.text).not.toContain("private");
    expect(reply.err).toEqual([]);
  }
  writeFileSync(plan, JSON.stringify(trialPlan("isAfter")));
  symlinkSync(plan, link);
  expect((await run(...start, "--plan", link)).code).toBe(1);
  expect(seen).toEqual([]);
  expect((await run(...start, "--plan", plan)).code).toBe(0);
  expect(seen[0]).toMatchObject({ op: "start", plan: trialPlan("isAfter") });
});

test("health and status show accountable scope, budget and checkpoint data", async () => {
  expect((await run("health")).text).toContain(String(process.pid));
  expect((await run("status", "--json")).text).toBe("null");
  expect((await run("status")).text).toContain("No shifts");
  expect((await run("history")).text).toContain("No shifts");
  const { shiftId } = registry.start("k", trialPlan("isAfter"), at);
  const status = await run("status", shiftId);
  for (const part of [
    shiftId,
    "preparing",
    "0.scan",
    "0/3",
    "0/1",
    "checkpoint 3",
  ])
    expect(status.text).toContain(part);
  expect((await run("history")).text).toContain(shiftId);
  expect((await run("events", shiftId)).text).toContain("Shift requested");
  expect(
    (await run("events", shiftId, "--limit", "1", "--after", "1", "--json"))
      .text,
  ).toBe("[]");
});

test("a control with no revision first reads the selected shift and rejects stale revisions", async () => {
  const shiftId = crypto.randomUUID();
  expect((await run("pause", shiftId)).code).toBe(1);
  expect(seen).toEqual([{ op: "status", shiftId }]);
  seen.length = 0;
  const id = registry.start("start", trialPlan("isAfter"), at).shiftId;
  expect((await run("pause", id)).code).toBe(0);
  expect(seen[1]).toMatchObject({ op: "pause", shiftId: id, revision: 1 });
  expect(seen[1]).not.toHaveProperty("observed");
  seen.length = 0;
  expect((await run("pause", id, "--key", "k")).code).toBe(0);
  expect(seen).toEqual([
    { op: "status", shiftId: id },
    { op: "pause", shiftId: id, key: "k", revision: 1, observed: true },
  ]);
  expect(
    (await run("end", id, "--revision", "2", "--key", "ending")).code,
  ).toBe(1);
  expect(seen.at(-1)).toEqual({
    op: "end",
    shiftId: id,
    key: "ending",
    revision: 2,
  });
  expect((await run("resume", id, "--revision", "1")).code).toBe(0);
});

test("JSONL export uses a fixed upper sequence and rejects a missing page without polluting the stream", async () => {
  const { shiftId } = registry.start("start", trialPlan("isAfter"), at);
  const original = registry.events(shiftId)[0];
  const events = Array.from({ length: 305 }, (_, i) => ({
    ...original,
    seq: i + 1,
  }));
  const summary = handle({ op: "status", shiftId }) as object;
  let broken = false;
  await server.close();
  server = serveRunner(root, (request) => {
    if (request.op === "status") return { ...summary, latest: events[302] };
    if (request.op !== "events") throw Error();
    if (broken && request.after > 0) return [];
    return events.slice(request.after, request.after + request.limit);
  });
  const result = await run("export", shiftId);
  expect(result.code).toBe(0);
  expect(result.out.map((line) => JSON.parse(line))).toEqual(
    events.slice(0, 303),
  );
  expect(result.text).not.toContain(root);
  broken = true;
  const partial = await run("export", shiftId, "--json");
  expect(partial.code).toBe(1);
  expect(partial.err).toHaveLength(1);
  expect(partial.out.map((line) => JSON.parse(line))).toEqual(
    events.slice(0, 300),
  );
});

test("a reachable but unready runner exits nonzero", async () => {
  await server.close();
  server = serveRunner(root, () => ({
    live: true,
    ready: false,
    pid: process.pid,
  }));
  expect((await run("health", "--json")).code).toBe(1);
});

test("checks lists pinned PRs and revision-specific gate results in text and JSON", async () => {
  const s = await sandbox();
  s.book.mark(s.work.lease, s.current(), 1500, { state: "draft", pr: 7 });
  checks = recordedChecks(s.vault, s.queue, s.shiftId);
  expect(remoteHelp.join(" ")).toContain("checks <id>");
  const result = await run("checks", s.shiftId);
  expect(result.code).toBe(0);
  expect(result.text).toContain(s.study.module);
  expect(result.text).toContain(s.study.timezone);
  expect(result.text).toContain(s.change.head);
  expect(result.text).toContain(
    "https://github.com/tutankhAman/date-fns/pull/7",
  );
  expect(result.text).toContain("draft");
  const json = await run("checks", s.shiftId, "--json");
  expect(JSON.parse(json.text)).toEqual(checks);
  expect(seen).toEqual(Array(2).fill({ op: "checks", shiftId: s.shiftId }));
});

test("local-only shifts have an explicit, empty checks view", async () => {
  const s = await sandbox(true);
  checks = recordedChecks(s.vault, s.queue, s.shiftId);
  expect((await run("checks", s.shiftId)).text).toContain("Local-only shift");
  expect(JSON.parse((await run("checks", s.shiftId, "--json")).text)).toEqual(
    checks,
  );
});

test("checks distinguishes an empty draft shift from an unavailable recorded gate", async () => {
  const s = await sandbox(false, false);
  checks = recordedChecks(s.vault, s.queue, s.shiftId);
  expect((await run("checks", s.shiftId)).text).toContain("No drafts recorded");
  s.save();
  const offline = async () => {
    throw Error("private");
  };
  const gate = await readGate(
    {
      pr: 1,
      branch: s.identity.branch,
      base: s.change.base,
      marker: s.identity.marker,
      head: s.change.head,
      paths: [s.change.path],
    },
    { github: offline, sonar: offline },
  );
  s.book.mark(s.work.lease, s.current(), 1500, {
    state: "unavailable",
    pr: 1,
    gateRef: s.vault.write(gate),
  });
  checks = recordedChecks(s.vault, s.queue, s.shiftId);
  const result = await run("checks", s.shiftId);
  expect(result.text).toContain("Recorded · unavailable");
  expect(result.text).toContain("Code quality · unavailable");
  expect(result.text).toContain(gate.sonar.url);
  expect(result.text).not.toContain("private");
});

async function refresh(shiftId: string, json = true, stop?: AbortController) {
  const out: string[] = [];
  const github = mock(async () => {
    stop?.abort();
    throw Error("private");
  });
  const sonar = mock(async () => {
    throw Error("unexpected");
  });
  const open = mock((_cwd: string, _signal: AbortSignal) => ({
    github,
    sonar,
  }));
  const code = await remote(
    ["checks", shiftId, "--refresh", ...(json ? ["--json"] : [])],
    {
      dataRoot: root,
      out: (line) => out.push(line),
      progress: (line) => out.push(line),
      signal: stop?.signal,
    },
    open,
  );
  return { open, github, sonar, code, text: out.join("\n") };
}

test("refresh runs only on the client and distinctly labels current and recorded evidence", async () => {
  const s = await sandbox();
  s.book.mark(s.work.lease, s.current(), 1500, { state: "draft", pr: 7 });
  checks = recordedChecks(s.vault, s.queue, s.shiftId);
  const json = await refresh(s.shiftId);
  expect(json.code).toBe(0);
  expect(json.open).toHaveBeenCalledWith(root, expect.any(AbortSignal));
  expect(json.github).toHaveBeenCalledWith("pulls/7");
  expect(json.sonar).not.toHaveBeenCalled();
  expect(JSON.parse(json.text).publications[0]).toMatchObject({
    state: "draft",
    gate: null,
    current: { status: "unavailable" },
  });
  expect(json.text).not.toContain("private");
  const display = await refresh(s.shiftId, false);
  expect(display.text).toContain("Recorded · draft");
  expect(display.text).toContain("Current · unavailable");
  expect(seen).toEqual(Array(2).fill({ op: "checks", shiftId: s.shiftId }));
});

test("refresh leaves local-only shifts offline and handles cancellation without exposing diagnostics", async () => {
  const local = await sandbox(true);
  checks = recordedChecks(local.vault, local.queue, local.shiftId);
  const read = await refresh(local.shiftId);
  expect(read.open).not.toHaveBeenCalled();
  expect(JSON.parse(read.text)).toEqual(checks);
  const s = await sandbox();
  s.book.mark(s.work.lease, s.current(), 1500, { state: "draft", pr: 7 });
  checks = recordedChecks(s.vault, s.queue, s.shiftId);
  const cancelled = await refresh(s.shiftId, true, new AbortController());
  expect(cancelled.code).toBe(1);
  expect(JSON.parse(cancelled.text)).toEqual({
    error: "Runner operation failed",
  });
  expect(cancelled.open.mock.calls[0][1].aborted).toBeTrue();
});
