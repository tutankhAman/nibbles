import { expect, test, spyOn } from "bun:test";
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
  mkdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as host from "../../../packages/adapters/src/host/execute";
import { quickChecks, trial, type Snapshot } from "./quick";
import { runDirectory } from "./run-store";
import type { ProjectRequest } from "../src/setup/project";

const file = "valid.test.js";
const name = "demo/tools";
const sha = "a".repeat(40);
const paths = ["package.json", file, "valid.js"];
const baseline = {
  passed: 1,
  failed: 0,
  skipped: 0,
  suites: 1,
  clean: true,
  failedTests: [],
};
function sandbox() {
  const home = mkdtempSync(join(tmpdir(), "quick-test-"));
  const calls = spyOn(host, "execute").mockImplementation(
    async ({ argv, cwd, input }) => {
      const last = argv.at(-1);
      function reply() {
        if (argv[0] === "gh") {
          if (last === ".size") return "54";
          if (last === ".login") return "demo";
          if (last === ".visibility") return "private";
          if (last === ".[].full_name") return name + "\ninvalid";
          return "true";
        }
        if (argv[0] === "docker" && argv.includes("sh"))
          return "b".repeat(64) + "  package-lock.json";
        if (argv[0] === "git") {
          if (argv.includes("init")) mkdirSync(join(cwd, "repo.git"));
          if (argv.includes("rev-parse")) return sha;
          if (argv.includes("ls-tree"))
            return paths
              .map((p) => "100644 blob " + sha + " 100\t" + p + "\0")
              .join("");
          if (argv.includes("archive"))
            writeFileSync(argv[argv.indexOf("-o") + 1], "fixture");
          if (argv.includes("show")) {
            if (last?.endsWith(":package.json"))
              return JSON.stringify({ devDependencies: { vitest: "4.0.18" } });
            if (last?.endsWith(file))
              return 'import {valid} from "./valid.js";';
            return "export function valid(x){return x < 5;}";
          }
        }
        if (
          argv[0] === "docker" &&
          argv.includes("node") &&
          argv.includes("-e") &&
          input
        ) {
          const { change, draft } = JSON.parse(input);
          if (change)
            return JSON.stringify({
              ...baseline,
              clean: false,
              passed: draft ? 1 : 0,
              failed: 1,
              detected: true,
              proposal: "assertion",
              failedTests: [{ name: "boundary", file }],
            });
          return JSON.stringify({
            ...baseline,
            passed: draft ? 2 : 1,
            proposal: "passed",
          });
        }
        return "";
      }
      return { stdout: reply(), stderr: "", code: 0 };
    },
  );
  return {
    home,
    calls,
    [Symbol.dispose]() {
      calls.mockRestore();
      rmSync(home, { force: true, recursive: true });
    },
  };
}
test("private repository checkout, clean baseline and retryable runner handoff", async () => {
  using fixture = sandbox();
  let busy = true;
  const api = quickChecks(fixture.home, undefined, async () => {
    if (busy) throw Error("busy");
  });
  const call = (request: ProjectRequest) =>
    api(request, new AbortController().signal);
  expect(await call({ action: "repositories" })).toEqual({
    repositories: [name],
  });
  expect(await call({ action: "discover", url: "invalid" })).toHaveProperty(
    "error",
  );
  const discovery = call({ action: "discover", url: name, job: "a" });
  expect(await call({ action: "progress", job: "a" })).toHaveProperty("stage");
  expect(await call({ action: "discover", url: name })).toHaveProperty("error");
  const data = await discovery;
  if (!("project" in data)) throw Error(JSON.stringify(data));
  const { id } = data.project;
  expect(data.project.tests).toEqual([file]);
  expect(await call({ action: "permission", id, login: "demo" })).toEqual({
    passed: true,
  });
  expect(await call({ action: "analysis", id })).toMatchObject({
    error: expect.stringContaining("private"),
  });
  expect(await call({ action: "baseline", id, file: "other" })).toHaveProperty(
    "error",
  );
  expect(await call({ action: "baseline", id, file: null })).toMatchObject({
    result: { clean: true, passed: 1, dependencyHash: "b".repeat(64) },
  });
  const launch = { action: "launch", id, preset: "trial", file: null } as const;
  expect(await call(launch)).toHaveProperty("error");
  busy = false;
  expect(await call(launch)).toEqual({ started: id });
  expect(
    JSON.parse(
      readFileSync(join(runDirectory(fixture.home, id), "job.json"), "utf8"),
    ),
  ).toMatchObject({ preset: "trial", file: null, project: { id, name, sha } });
  expect(await call({ action: "baseline", id, file })).toHaveProperty("error");
});
test("requires matching test counts and a failing mutant assertion for verification", async () => {
  using fixture = sandbox();
  const { home, calls } = fixture;
  const snapshot: Snapshot = {
    dir: home,
    repo: home,
    pinned: false,
    paths: new Set(paths),
    deps: { vitest: "4.0.18" },
    project: {
      sha,
      id: crypto.randomUUID(),
      name,
      tests: [file],
      framework: "Vitest",
      language: "JavaScript",
      manager: "npm",
      sources: 1,
    },
  };
  await trial(home, snapshot, null, new AbortController().signal, () => {}, {
    baseline(result) {
      expect(result.clean).toBe(true);
    },
    async workflow(lab) {
      const changes = await Array.fromAsync(lab.queue);
      expect(changes).toHaveLength(1);
      const change = changes[0];
      expect(await lab.context(change)).toMatchObject({
        file,
        bindings: ["valid"],
      });
      expect(await lab.test(change)).toMatchObject({
        outcome: "Detected",
        failedTests: [{ name: "boundary", file }],
      });
      expect(
        await lab.verify(change, { file, title: "boundary", block: "" }),
      ).toBe("verified");
    },
  });
  const docker = calls.mock.calls
    .map(([cmd]) => cmd.argv)
    .filter((a) => a.includes("run") && a.includes("-e"));
  expect(docker).toHaveLength(4);
  for (const args of docker) expect(args).toContain("none");
  expect(calls.mock.calls.at(-1)?.[0].argv).toContain("volume");
});

test("failed Docker cleanup leaves a retry for runner startup", async () => {
  using fixture = sandbox();
  const { recoverContainers, resources } = await import("./project-cleanup");
  const owner = resources(fixture.home, crypto.randomUUID());
  await owner.record();
  fixture.calls.mockRejectedValueOnce(Error("offline"));
  await expect(recoverContainers(fixture.home)).rejects.toThrow("offline");
  await recoverContainers(fixture.home);
  expect(fixture.calls.mock.calls.at(-2)?.[0].argv).toContain(owner.container);
  expect(fixture.calls.mock.calls.at(-1)?.[0].argv).toContain(owner.volume);
  await recoverContainers(fixture.home);
  expect(fixture.calls).toHaveBeenCalledTimes(3);
});

test("a local checkout skips remote lookups and can be selected again by run ID", async () => {
  using fixture = sandbox();
  const { home, calls } = fixture;
  const api = quickChecks(home, undefined, async () => {});
  const call = (request: ProjectRequest) =>
    api(request, new AbortController().signal);
  const url = join(home, "Local tools");
  const data = await call({ action: "discover", url });
  if (!("project" in data)) throw Error("local discovery failed");
  const { id } = data.project;
  expect(data.project).toMatchObject({
    name: "local/Local_tools",
    localPath: url,
  });
  for (const action of ["analysis", "permission"] as const)
    expect(await call({ action, id, login: null })).toHaveProperty("error");
  expect(
    await call({ action: "launch", id, preset: "trial", file: null }),
  ).toEqual({ started: id });
  writeFileSync(
    join(runDirectory(home, id), "status.json"),
    JSON.stringify({ id, local: true }),
  );
  expect(
    await call({ action: "discover", url: "local-run:" + id }),
  ).toMatchObject({ project: { localPath: url } });
  const commands = calls.mock.calls.map(([c]) => c.argv);
  expect(commands.some((a) => a[0] === "gh")).toBe(false);
  expect(commands.find((a) => a.includes("fetch"))?.slice(-2)).toEqual([
    url,
    "HEAD",
  ]);
});
