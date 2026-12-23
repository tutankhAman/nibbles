import { AccountedRejection } from "../../../packages/contracts/src/rejection";
import { readFailures } from "../../web/server/run-store";
import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projectWorker } from "./project";
import { readRun, runDirectory, listRuns } from "../../web/server/run-store";
import type { ProjectPreset } from "../../web/src/setup/project";

const base = {
  passed: 10,
  failed: 0,
  skipped: 0,
  clean: true,
  elapsed: 40,
  suites: 2,
  file: null,
};
function fixture(preset: ProjectPreset) {
  const home = mkdtempSync(join(tmpdir(), "project-run-"));
  const id = randomUUID(),
    dir = runDirectory(home, id);
  mkdirSync(dir);
  writeFileSync(
    join(dir, "job.json"),
    JSON.stringify({
      project: {
        id,
        name: "demo/repo",
        tests: ["a.test.js", "b.test.js"],
        sha: "f".repeat(40),
      },
      paths: [],
      pinned: false,
      file: null,
      preset,
    }),
  );
  return {
    home,
    id,
    dir,
    cleanup: () => rmSync(home, { recursive: true, force: true }),
  };
}
for (const preset of ["trial", "shift"] as const)
  test(
    "repository " +
      preset +
      " is bounded, ranked, idempotent and retained after cleanup",
    async () => {
      const { home, id, dir, cleanup } = fixture(preset);
      try {
        let calls = 0,
          executions = 0;
        const worker = projectWorker(home, "fake", {
          provider: () => ({
            generate: async () => ({
              content: ++calls === 1 ? "1, 0" : "Test the boundary",
              usage: { totalTokens: 20 },
            }),
          }),
          execute: async (_home, snapshot, file, _signal, _progress, agent) => {
            executions++;
            expect(snapshot.project.name).toBe("demo/repo");
            expect(file).toBeNull();
            agent!.baseline(base);
            const changes = Array.from({ length: 8 }, (_, line) => ({
              line: line + 1,
              file: "lib/calc.ts",
              before: ">",
              after: ">=",
              offset: line,
            }));
            const sorted = await agent!.prioritize(changes);
            expect(sorted[0].line).toBe(2);
            for (const change of sorted)
              await agent!.finding(change, {
                ...change,
                failed: 0,
                outcome: "Survived",
              });
            return base;
          },
        });
        worker.control(id, "launch");
        worker.control(id, "launch");
        for (let i = 0; i < 100 && worker.busy; i++) await Bun.sleep(1);
        const result = readRun(home, id)!;
        const requests = preset === "trial" ? 3 : 6;
        expect(result.deadline - result.started).toBe(
          preset === "trial" ? 300000 : 21600000,
        );
        expect(result).toMatchObject({
          state: "completed",
          requests,
          tokens: 20 * requests,
          baseline: base,
          missingReceipt: false,
        });
        expect(result.findings).toHaveLength(8);
        expect(listRuns(home)).toEqual([result]);
        expect(existsSync(join(dir, "job.json"))).toBe(false);
        worker.control(id, "launch");
        expect(executions).toBe(1);
        await worker.close();
      } finally {
        cleanup();
      }
    },
  );
test("ending a shift cancels outstanding work and leaves a readable report", async () => {
  const { home, id, cleanup } = fixture("trial");
  try {
    const worker = projectWorker(home, "fake", {
      provider: () => {
        throw Error();
      },
      execute: async (_home, _snapshot, _file, signal) =>
        new Promise((_, reject) =>
          signal.addEventListener("abort", () => reject(Error("stopped"))),
        ),
    });
    worker.control(id, "launch");
    worker.control(id, "stop");
    await worker.close();
    expect(readRun(home, id)?.state).toBe("stopped");
  } finally {
    cleanup();
  }
});
test("a missing usage receipt prevents follow-up requests while preserving local evidence", async () => {
  const { home, id, cleanup } = fixture("trial");
  try {
    let calls = 0;
    const worker = projectWorker(home, "fake", {
      provider: () => ({
        generate: async () => {
          calls++;
          throw Error("provider unavailable");
        },
      }),
      execute: async (_home, _snapshot, _file, _signal, _progress, agent) => {
        agent!.baseline(base);
        const change = {
          line: 1,
          file: "lib/test.ts",
          before: ">",
          after: ">=",
          offset: 9,
        };
        await agent!.prioritize([change]);
        await agent!.finding(change, {
          ...change,
          failed: 0,
          outcome: "Survived",
        });
        return base;
      },
    });
    worker.control(id, "launch");
    for (let i = 0; i < 100 && worker.busy; i++) await Bun.sleep(1);
    expect(calls).toBe(1);
    expect(readRun(home, id)).toMatchObject({
      requests: 1,
      missingReceipt: true,
      state: "partial",
    });
    expect(readRun(home, id)?.findings).toHaveLength(1);
    await worker.close();
  } finally {
    cleanup();
  }
});

test("a rejected model answer can still have a receipt and failed assertions load separately", async () => {
  const { home, id, cleanup } = fixture("trial");
  try {
    const failedTests = [{ file: "a.test.js", name: "checks equality" }];
    const worker = projectWorker(home, "fake", {
      provider: () => ({
        generate: async () => {
          throw new AccountedRejection("meta", { totalTokens: 18 });
        },
      }),
      execute: async (_home, _snapshot, _file, _signal, _progress, agent) => {
        agent!.baseline(base);
        const change = {
          file: "a.js",
          line: 1,
          before: ">",
          after: ">=",
          offset: 1,
        };
        await agent!.prioritize([change]);
        await agent!.finding(change, {
          ...change,
          failed: 1,
          outcome: "Detected",
          failedTests,
        });
        return base;
      },
    });
    worker.control(id, "launch");
    for (let i = 0; i < 100 && worker.busy; i++) await Bun.sleep(1);
    expect(readRun(home, id)).toMatchObject({
      tokens: 18,
      requests: 1,
      state: "completed",
      missingReceipt: false,
      notes: [],
    });
    expect(readRun(home, id)!.findings[0].failedTests).toBeUndefined();
    expect(readFailures(home, id, 0)).toEqual({
      failures: failedTests,
      replay: false,
    });
    await worker.close();
  } finally {
    cleanup();
  }
});
