import type { RepositoryLab } from "../../web/server/quick";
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
import { pendingProject, projectWorker } from "./project";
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
function lab(count = 8): RepositoryLab {
  return {
    queue: (async function* () {
      for (let i = 0; i < count; i++)
        yield {
          line: i + 1,
          file: "lib/calc.ts",
          before: ">",
          after: ">=",
          offset: i,
        };
    })(),
    async test(change) {
      return { ...change, failed: 0, outcome: "Survived" };
    },
    async context() {
      return { source: "", tests: "", bindings: ["calc"], file: "a.test.js" };
    },
    async verify() {
      return "verified";
    },
  };
}
const prepare = () => async () => ({
  title: "upper bound",
  block: "it('upper bound', () => {});",
  usage: { inputTokens: 16, outputTokens: 4 },
});
const provider = () => ({
  generate: async ({ agent }: { agent: { id: string } }) => ({
    content: agent.id === "planner" ? "boundary" : "1",
    usage: { totalTokens: 20 },
  }),
});
for (const preset of ["trial", "shift"] as const)
  test(
    "repository " +
      preset +
      " is bounded, ranked, idempotent and retained after cleanup",
    async () => {
      const { home, id, dir, cleanup } = fixture(preset);
      try {
        let executions = 0;
        const worker = projectWorker(home, "fake", {
          provider,
          prepare,
          execute: async (_home, snapshot, file, _signal, _progress, agent) => {
            executions++;
            expect(snapshot.project.name).toBe("demo/repo");
            expect(file).toBeNull();
            agent!.baseline(base);
            await agent!.workflow(lab());
            return base;
          },
        });
        worker.control(id, "launch");
        worker.control(id, "launch");
        for (let i = 0; i < 2000 && worker.busy; i++) await Bun.sleep(1);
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
        expect(result.verified).toHaveLength(requests / 3);
        expect(result.checkpoint).toBe("final");
        expect(result.calls?.map((c) => c.role)).toEqual(
          Array.from(
            { length: requests / 3 },
            () => ["planner", "investigator", "engineer"] as const,
          ).flat(),
        );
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
        await agent!.workflow(lab(1));
        return base;
      },
    });
    worker.control(id, "launch");
    for (let i = 0; i < 2000 && worker.busy; i++) await Bun.sleep(1);
    expect(calls).toBe(1);
    expect(readRun(home, id)?.calls?.[0]?.reason).toBe("provider error");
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
        await agent!.workflow({
          ...lab(1),
          async test(change) {
            return { ...change, failed: 1, outcome: "Detected", failedTests };
          },
        });
        return base;
      },
    });
    worker.control(id, "launch");
    for (let i = 0; i < 2000 && worker.busy; i++) await Bun.sleep(1);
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

test("restart resumes Omega without repeating charged calls or committed mutations", async () => {
  const { home, id, cleanup } = fixture("trial");
  let tested = 0,
    attempts = 0;
  const entered = Promise.withResolvers<void>();
  const deps: NonNullable<Parameters<typeof projectWorker>[2]> = {
    provider,
    prepare,
    execute: async (_home, _snapshot, _file, signal, _progress, agent) => {
      agent!.baseline(base);
      const fake = lab(4);
      await agent!.workflow({
        ...fake,
        async test(change) {
          tested++;
          return fake.test(change);
        },
        async verify() {
          if (++attempts === 1) {
            entered.resolve();
            await new Promise((_, reject) =>
              signal.addEventListener("abort", () => reject(Error())),
            );
          }
          return "verified";
        },
      });
      return base;
    },
  };
  try {
    const worker = projectWorker(home, "fake", deps);
    worker.control(id, "launch");
    await entered.promise;
    await worker.close();
    const before = readRun(home, id)!;
    expect(before.ended).toBeNull();
    expect(before.requests).toBe(3);
    const second = projectWorker(home, "fake", deps);
    for (let i = 0; i < 2000 && second.busy; i++) await Bun.sleep(1);
    const after = readRun(home, id)!;
    expect(after.calls).toEqual(before.calls);
    expect(after.deadline).toBe(before.deadline);
    expect(after.verified).toHaveLength(1);
    expect(after.checkpoint).toBe("final");
    expect(tested).toBe(4);
    await second.close();
  } finally {
    cleanup();
  }
});

for (const preset of ["trial", "shift"] as const)
  test(
    "only verified proposals are published within the " + preset + " budget",
    async () => {
      const { home, id, cleanup } = fixture(preset);
      let checked = 0;
      const feedback: string[] = [];
      try {
        const worker = projectWorker(home, "fake", {
          provider,
          prepare(input) {
            if (input.feedback) feedback.push(input.feedback);
            return prepare();
          },
          execute: async (
            _home,
            _snapshot,
            _file,
            _signal,
            _progress,
            agent,
          ) => {
            agent!.baseline(base);
            await agent!.workflow({
              ...lab(1),
              async verify() {
                return ++checked === 1 ? "original failed" : "verified";
              },
            });
            return base;
          },
        });
        worker.control(id, "launch");
        for (let i = 0; i < 2000 && worker.busy; i++) await Bun.sleep(1);
        const result = readRun(home, id)!;
        expect(result.requests).toBe(preset === "trial" ? 3 : 4);
        expect(feedback.length).toBe(preset === "trial" ? 0 : 1);
        expect(result.verified?.length).toBe(preset === "trial" ? 0 : 1);
        await worker.close();
      } finally {
        cleanup();
      }
    },
  );

test("offline readiness exercises the actual Omega workflow", async () => {
  const { omegaReady } = await import("./project-graph");
  expect(await omegaReady()).toBe(true);
});

test("a provider response without counts pauses further spend and keeps local results", async () => {
  const { home, id, cleanup } = fixture("trial");
  try {
    const worker = projectWorker(home, "fake", {
      provider: () => ({
        generate: async () => ({
          content: "boundary",
          usage: { inputTokens: 18 },
        }),
      }),
      execute: async (_home, _snapshot, _file, _signal, _progress, agent) => {
        agent!.baseline(base);
        await agent!.workflow(lab(4));
        return base;
      },
    });
    worker.control(id, "launch");
    for (let i = 0; i < 2000 && worker.busy; i++) await Bun.sleep(1);
    const r = readRun(home, id)!;
    expect(r.requests).toBe(1);
    expect(r.tokens).toBe(0);
    expect(r.calls?.[0]).toMatchObject({
      status: "unconfirmed",
      reason: "incomplete counts",
    });
    expect(r.findings).toHaveLength(4);
    await worker.close();
  } finally {
    cleanup();
  }
});

test("failed initialization does not leave a running report", () => {
  const { home, id, dir, cleanup } = fixture("trial");
  try {
    mkdirSync(join(dir, "workflow.json.tmp"));
    const worker = projectWorker(home, "fake");
    expect(() => worker.control(id, "launch")).toThrow();
    expect(worker.busy).toBe(false);
    expect(readRun(home, id)).toBeUndefined();
  } finally {
    cleanup();
  }
});
for (const stopped of [true, false])
  test(
    "recover an interrupted request after " +
      (stopped ? "operator stop" : "deadline"),
    async () => {
      const { home, id, dir, cleanup } = fixture("trial");
      try {
        const run = {
          id,
          deadline: Date.now() + (stopped ? 10000 : -1),
          ended: null,
          calls: [{ status: "pending" }],
          missingReceipt: false,
        };
        writeFileSync(join(dir, "status.json"), JSON.stringify(run));
        writeFileSync(join(dir, "workflow.json"), JSON.stringify({ run }));
        if (stopped) writeFileSync(join(dir, "stop"), "operator");
        const worker = projectWorker(home, "fake");
        expect(worker.busy).toBe(false);
        expect(readRun(home, id)).toMatchObject({
          state: stopped ? "stopped" : "partial",
          calls: [{ status: "unconfirmed", reason: "interrupted" }],
          missingReceipt: true,
        });
        await worker.close();
      } finally {
        cleanup();
      }
    },
  );

test("recovery refuses to mix evidence from different dependency locks", async () => {
  const { home, id, cleanup } = fixture("trial");
  try {
    const worker = projectWorker(home, "fake", {
      provider,
      execute: async (_home, _s, _file, signal, _progress, agent) => {
        agent!.baseline({ ...base, dependencyHash: "a".repeat(64) });
        return new Promise((_, reject) =>
          signal.addEventListener("abort", () => reject(Error())),
        );
      },
    });
    worker.control(id, "launch");
    await worker.close();
    const resumed = projectWorker(home, "fake", {
      provider,
      execute: async (_home, _s, _file, _signal, _progress, agent) => {
        agent!.baseline({ ...base, dependencyHash: "b".repeat(64) });
        return base;
      },
    });
    for (let i = 0; i < 100 && resumed.busy; i++) await Bun.sleep(1);
    expect(readRun(home, id)).toMatchObject({
      state: "failed",
      baseline: { dependencyHash: "a".repeat(64) },
      notes: [expect.stringContaining("dependencies changed")],
    });
    await resumed.close();
  } finally {
    cleanup();
  }
});

import { configure } from "../../../packages/config/src";
import type { SetupCommand } from "../../../packages/setup/src/types";

for (const preset of ["trial", "shift"] as const)
  test(
    "configured " +
      preset +
      " uses frozen Omega routes and keeps endpoint details out of reports",
    async () => {
      const { home, id, cleanup } = fixture(preset);
      const sent: { model: string; system: string; prompt: string }[] = [];
      const endpoint = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(req) {
          const { messages, model } = (await req.json()) as {
            messages: { content: string }[];
            model: string;
          };
          const [system, prompt] = messages.map((m) => m.content);
          let content = '{"ok":true}';
          if (!prompt.includes('{"ok":true}')) {
            sent.push({ model, system, prompt });
            content =
              sent.length === 1
                ? "boundary"
                : sent.length === 2
                  ? "1"
                  : JSON.stringify({
                      title: "upper edge",
                      binding: 0,
                      result: "value",
                      argsJson: "[4]",
                      expectedJson: "true",
                    });
          }
          return Response.json({
            choices: [{ message: { content }, finish_reason: "stop" }],
            usage: { prompt_tokens: 12, completion_tokens: 8 },
          });
        },
      });
      const configureHere = async (cmd: SetupCommand) => {
        const state = await configure(
          home,
          cmd,
          AbortSignal.timeout(3000),
          () => true,
        );
        if (state.error) throw Error(state.error);
        return state;
      };
      async function add(model: string) {
        const saved = await configureHere({
          command: "save",
          input: {
            kind: "custom",
            baseUrl: endpoint.url.origin + "/private/v1",
            auth: "none",
            model,
          },
        });
        const id = saved.profiles.at(-1)!.id;
        await configureHere({ command: "test", id });
        return id;
      }
      try {
        const primary = await add("first");
        const second = await add("second");
        const configured = await configureHere({
          command: "assign",
          overrides: preset === "trial" ? {} : { repair: second },
        });
        let verified = 0;
        const deps: NonNullable<Parameters<typeof projectWorker>[2]> = {
          provider() {
            throw Error("unexpected legacy route");
          },
          async execute(_home, _snapshot, _file, _signal, _progress, agent) {
            agent!.baseline(base);
            await configureHere({ command: "use", id: second });
            await agent!.workflow({
              ...lab(1),
              async verify(_, draft) {
                if (!draft.block.includes("await calc(4)")) throw Error();
                return ++verified === 1 && preset === "shift"
                  ? "original failed"
                  : "verified";
              },
            });
            return base;
          },
        };
        const worker = projectWorker(home, "", deps);
        expect(await worker.ready(primary)).toBe(false);
        expect(await worker.ready(configured.revision)).toBe(true);
        expect(() => worker.control(id, "launch", primary)).toThrow();
        expect(readRun(home, id)).toBeUndefined();
        worker.control(id, "launch", configured.revision);
        for (let i = 0; i < 2000 && worker.busy; i++) await Bun.sleep(1);
        await worker.close();
        const result = readRun(home, id)!;
        expect(sent.map((x) => x.model)).toEqual(
          preset === "trial"
            ? ["first", "first", "first"]
            : ["first", "first", "first", "second"],
        );
        expect(sent[0].system).toContain("ranking focus");
        expect(sent[1].system).toContain("surviving mutation");
        expect(sent[2].system).toContain("argsJson");
        expect(result.verified).toHaveLength(1);
        expect(result.calls?.map((c) => c.model)).toEqual(
          sent.map((x) => x.model),
        );
        expect(result.tokens).toBe(sent.length * 20);
        expect(result.log?.some((l) => l.step === "publish")).toBe(true);
        expect(JSON.stringify(result)).not.toMatch(
          /private\/v1|127\.0\.0\.1|credential|Tirion|Muse Ember/,
        );
      } finally {
        await endpoint.stop(true);
        cleanup();
      }
    },
  );

test("restart distinguishes bound work from old and interrupted publication", async () => {
  const { home, dir, id, cleanup } = fixture("trial");
  try {
    const run = { id, ended: null };
    writeFileSync(join(dir, "status.json"), JSON.stringify(run));
    expect(pendingProject(home)).toBe("legacy");
    writeFileSync(
      join(dir, "workflow.json"),
      JSON.stringify({ run, bindings: {} }),
    );
    expect(pendingProject(home)).toBe("configured");
    writeFileSync(
      join(dir, "workflow.json"),
      JSON.stringify({ run: { ...run, ended: 123 } }),
    );
    expect(pendingProject(home)).toBeUndefined();
    const worker = projectWorker(home, "fake");
    expect(readRun(home, id)?.state).toBe("partial");
    await worker.close();
  } finally {
    cleanup();
  }
});
