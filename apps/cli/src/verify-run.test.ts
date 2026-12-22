import { expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { projectReport } from "../../runner/src/report/project";
import { recording } from "../../runner/src/report/recordings";
import { selectExport, verifyRun } from "./verify-run";

function example() {
  const source = recording();
  const { file, status, checks, input } = source;
  const report = projectReport(input).report;
  const parent = mkdtempSync(join(import.meta.dir, ".verify-example-"));
  const dir = join(parent, status.shiftId);
  const bundle = join(
    dir,
    "findings",
    JSON.parse(file("study.json")).fingerprint,
  );
  mkdirSync(bundle, { recursive: true, mode: 0o700 });
  const save = (name: string, data: unknown) =>
    writeFileSync(
      join(dir, name),
      typeof data === "string" ? data : JSON.stringify(data) + "\n",
      { mode: 0o600 },
    );
  for (const name of ["test.patch", "study.json"])
    writeFileSync(join(bundle, name), file(name), { mode: 0o600 });
  save("status.json", status);
  save("plan.json", status.plan);
  save("launch.json", {
    kind: "accepted",
    shiftId: status.shiftId,
    state: "preparing",
    revision: 1,
  });
  save("checks.json", checks);
  save("report.json", report);
  save("events.jsonl", file("events.jsonl"));
  return {
    ...source,
    dir,
    parent,
    bundle,
    save,
    report,
    close: () => rmSync(parent, { recursive: true, force: true }),
  };
}

test("reconstructs the reviewed recovery example, keeping the interrupted attempt separate", async () => {
  const f = example();
  try {
    const result = await verifyRun(f.dir);
    expect(result).toMatchObject({
      shiftId: f.status.shiftId,
      events: 52,
      state: "completed",
      accepted: 1,
      blocked: 0,
      runtime: {
        elapsedMs: 36962,
        interruptions: 1,
        recoveries: 1,
        gapMs: 1822,
        longestMs: 28869,
      },
      work: {
        heartbeats: 7,
        busyMs: 33627,
        abandoned: 1,
        retries: 1,
        first: f.events[2].at,
        last: f.events[45].at,
      },
      totals: f.status.totals,
      summary: f.report.summary,
      assertions: { verified: 1, distinct: 1 },
    });
    expect(JSON.stringify(result)).not.toMatch(
      /https?:|\/home\/|\.patch|qualifies/,
    );
  } finally {
    f.close();
  }
});

test("rejects duplicate, truncated, foreign and regressing logs, bad usage and unbound receipts", async () => {
  const f = example();
  try {
    const rows = f.file("events.jsonl").trimEnd().split("\n");
    const changed = (i: number, patch: object) =>
      rows.map((line, j) =>
        j === i ? JSON.stringify({ ...JSON.parse(line), ...patch }) : line,
      );
    for (const lines of [
      [rows[0], ...rows],
      rows.slice(0, -1),
      rows.toSpliced(8, 1),
      [...rows, rows[0]],
      changed(8, { shiftId: crypto.randomUUID() }),
      changed(8, { at: f.events[0].at }),
      changed(9, { usage: { totalTokens: 1 } }),
      changed(9, { resultRef: "b".repeat(64) }),
      changed(45, { inputDigest: "a".repeat(64) }),
      changed(24, { checkpoint: 50 }),
      changed(17, { durationMs: 1 }),
      changed(13, { gapMs: 900000 }),
      changed(28, { attempt: 2 }),
      changed(19, { role: "planner" }),
      [rows[0].replace("{", '{"seq":1,'), ...rows.slice(1)],
    ]) {
      f.save("events.jsonl", lines.join("\n") + "\n");
      await expect(verifyRun(f.dir)).rejects.toThrow();
    }
  } finally {
    f.close();
  }
});

test("requires the approved plan, accepted launch, original checks, exact report and committed bundle", async () => {
  const f = example();
  try {
    for (const name of ["status", "plan", "launch", "report", "checks"]) {
      const path = join(f.dir, name + ".json");
      const old = await Bun.file(path).text();
      f.save(name + ".json", { ...JSON.parse(old), extra: true });
      await expect(verifyRun(f.dir)).rejects.toThrow();
      writeFileSync(path, old);
    }
    const alias = join(f.dir, "findings", "a".repeat(64));
    renameSync(f.bundle, alias);
    await expect(verifyRun(f.dir)).rejects.toThrow();
    renameSync(alias, f.bundle);
    const patch = join(f.bundle, "test.patch");
    writeFileSync(patch, "different");
    await expect(verifyRun(f.dir)).rejects.toThrow();
    renameSync(patch, join(f.parent, "patch"));
    await expect(verifyRun(f.dir)).rejects.toThrow();
    writeFileSync(join(f.parent, "patch"), f.file("test.patch"));
    symlinkSync(join(f.parent, "patch"), patch);
    await expect(verifyRun(f.dir)).rejects.toThrow();
  } finally {
    f.close();
  }
});

test("CLI selects published directories without resolving arbitrary input", () => {
  const path = "examples/restart/04878b4b-8ff4-418e-8527-e8e6ca4f53e2";
  expect(selectExport(path)).toBe(join(import.meta.dir, "../../..", path));
  for (const input of [
    "",
    "/tmp",
    "./" + path,
    "runs/../" + path,
    path + "/..",
    path + "/status.json",
    path.toUpperCase(),
    "examples/other/" + path.split("/").at(-1),
    "runs/00000000-0000-4000-8000-000000000000",
  ]) {
    expect(() => selectExport(input)).toThrow("export_selection");
  }
});
