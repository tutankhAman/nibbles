import { join } from "node:path";
import { readFileSync, writeFileSync, renameSync, readdirSync } from "node:fs";
import type { FailedTest, ProjectRun } from "../src/setup/project";
export function runDirectory(home: string, id: string) {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw Error("Invalid run");
  return join(home, "project-" + id);
}
export function readRun(home: string, id: string): ProjectRun | undefined {
  try {
    const run = JSON.parse(
      readFileSync(join(runDirectory(home, id), "status.json"), "utf8"),
    );
    if (run.id === id) return run;
  } catch {
    return;
  }
}
export function listRuns(home: string) {
  return readdirSync(home)
    .filter((f) => f.startsWith("project-"))
    .flatMap((f) => readRun(home, f.slice(8)) ?? [])
    .sort((a, b) => b.started - a.started)
    .slice(0, 30);
}
export function saveRun(home: string, run: ProjectRun) {
  const file = join(runDirectory(home, run.id), "status.json");
  writeFileSync(file + ".tmp", JSON.stringify(run), { mode: 0o600 });
  renameSync(file + ".tmp", file);
}

// Keep large assertion lists out of the live report polling payload.
export function saveFailures(
  home: string,
  id: string,
  index: number,
  failures: FailedTest[],
  replay = false,
) {
  if (!failures.length) return;
  const file = join(runDirectory(home, id), "failures-" + index + ".json");
  writeFileSync(file + ".tmp", JSON.stringify({ failures, replay }), {
    mode: 0o600,
  });
  renameSync(file + ".tmp", file);
}
export function readFailures(
  home: string,
  id: string,
  index: number,
): { failures: FailedTest[]; replay: boolean } {
  try {
    return JSON.parse(
      readFileSync(
        join(runDirectory(home, id), "failures-" + index + ".json"),
        "utf8",
      ),
    );
  } catch {
    return { failures: [], replay: false };
  }
}
