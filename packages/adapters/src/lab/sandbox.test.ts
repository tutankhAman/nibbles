import { digest } from "../../../contracts/src";
import { expect, test, afterEach } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  realpathSync,
  renameSync,
  symlinkSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { worker } from "./worker";
import {
  type Command,
  type Execute,
  dockerUser,
  image,
  minimalEnv,
} from "../host";
import { runSandbox, type Job } from "./sandbox";
import { workspaceMount } from "./workspace";

const paths = [
  "node_modules",
  "pkgs/core/src",
  "pkgs/core/package.json",
  "pkgs/core/node_modules",
  "pkgs/tz/src",
  "pkgs/tz/package.json",
  "pkgs/utc/src",
  "pkgs/utc/package.json",
];
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});
function mountFixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "nibbles-mount-")));
  dirs.push(root);
  const targetDir = join(root, "date fns");
  const toolsDir = join(root, "tools");
  for (const path of paths) {
    const source = join(targetDir, path);
    if (path.endsWith(".json")) writeFileSync(source, "{}");
    else mkdirSync(source, { recursive: true });
  }
  mkdirSync(join(toolsDir, "node_modules"), { recursive: true });
  return { root, targetDir, toolsDir, gitDir: join(root, "git") };
}
const job: Job = {
  kind: "test",
  module: "isWithinInterval",
  source: "$(secret)",
  testSource: "--privileged",
  quality: true,
};
const result = { code: 1, stdout: "report", stderr: "" };
function record(run: Execute = async () => result) {
  const calls: Command[] = [];
  const exec: Execute = (command) => {
    calls.push(command);
    return run(command);
  };
  return { calls, exec };
}

test("assigns the private mount to the effective container user", () => {
  expect(workspaceMount(dockerUser("linux", 1203, 2007))).toBe(
    "/workspace:rw,nosuid,nodev,size=768m,mode=0700,uid=1203,gid=2007",
  );
  expect(workspaceMount(dockerUser("darwin", 501, 20))).toBe(
    "/workspace:rw,nosuid,nodev,size=768m,mode=0700,uid=1000,gid=1000",
  );
});

test("runs one confined command with fixed worker and only job JSON on stdin", async () => {
  const install = mountFixture();
  const { calls, exec } = record();
  const signal = new AbortController().signal;
  expect(await runSandbox(install, { exec, signal }, job)).toEqual(result);
  const [{ argv }] = calls;
  const name = argv[5];
  const uid = process.platform === "linux" ? process.getuid?.() : 1000;
  const gid = process.platform === "linux" ? process.getgid?.() : 1000;
  expect(name).toMatch(
    /^nibbles-lab-[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/,
  );
  expect(calls).toEqual([
    {
      cwd: install.root,
      env: minimalEnv(),
      input: JSON.stringify(job),
      timeoutMs: 60000,
      maxBytes: 4194304,
      signal,
      argv: [
        "docker",
        "run",
        "--rm",
        "--pull=never",
        "--name",
        name,
        "--init",
        "-i",
        "--network",
        "none",
        "--user",
        dockerUser(),
        "--cpus",
        "2",
        "--memory",
        "2g",
        "--pids-limit",
        "256",
        "--cap-drop",
        "ALL",
        "--security-opt=no-new-privileges",
        "--read-only",
        "--tmpfs",
        `/workspace:rw,nosuid,nodev,size=768m,mode=0700,uid=${uid},gid=${gid}`,
        "-w",
        "/workspace",
        "--env",
        "HOME=/workspace",
        "--env",
        "TMPDIR=/workspace",
        "--env",
        "TZ=UTC",
        ...paths.flatMap((p) => [
          "--mount",
          `type=bind,src=${install.targetDir}/${p},dst=/target/${p},readonly`,
        ]),
        "--mount",
        `type=bind,src=${install.toolsDir}/node_modules,dst=/tools/node_modules,readonly`,
        image,
        "timeout",
        "180",
        "node",
        "--input-type=module",
        "-e",
        expect.any(String),
      ],
    },
  ]);
  for (const kind of ["scan", "property"] as const) {
    await runSandbox(
      install,
      { exec, timezone: "America/New_York" },
      { kind, module: job.module },
    );
    const next = calls.at(-1)!;
    expect(next.argv[5]).not.toBe(name);
    expect(next.argv).toContain("TZ=America/New_York");
    expect(next.argv.at(-1)).toBe(argv.at(-1));
    expect(next.timeoutMs).toBe(kind === "scan" ? 190000 : 60000);
  }
});

test("rejects unsafe mounts, invalid zones and out-of-scope jobs before execution", async () => {
  const install = mountFixture();
  const { calls, exec } = record();
  for (const key of ["targetDir", "toolsDir"])
    for (const path of [
      "relative",
      "/a,b",
      '/a"',
      "/a'",
      "/a\n",
      "/a\0",
      "/a\x7f",
    ])
      await expect(
        runSandbox({ ...install, [key]: path }, { exec }, job),
      ).rejects.toThrow();
  for (const timezone of ["bad/zone", "UTC\n", "+01:00", "UTC,foo", ""])
    await expect(
      runSandbox(install, { exec, timezone }, job),
    ).rejects.toThrow();
  for (const patch of [
    { module: "../x" },
    { kind: "property", module: "add" },
    { kind: "other" },
  ])
    await expect(
      runSandbox(install, { exec }, { ...job, ...patch } as Job),
    ).rejects.toThrow();
  expect(calls).toHaveLength(0);
});

test.each([
  "date fns/pkgs/core/node_modules",
  "date fns/pkgs/tz/src",
  "date fns/pkgs/utc/package.json",
  "date fns/pkgs/core",
  "tools/node_modules",
])("refuses a swapped %s before the next worker starts", async (path) => {
  const install = mountFixture();
  const { exec, calls } = record();
  await runSandbox(install, { exec }, job);
  const source = join(install.root, path);
  const moved = join(install.root, "moved");
  renameSync(source, moved);
  symlinkSync(moved, source);
  await expect(runSandbox(install, { exec }, job)).rejects.toThrow(
    /^Invalid sandbox mount$/,
  );
  expect(calls).toHaveLength(1);
});

test("cleans up even on abort without leaking execution or cleanup errors", async () => {
  const install = mountFixture();
  for (const abort of [false, true]) {
    const controller = new AbortController();
    const { exec, calls } = record(async () => {
      if (abort) controller.abort("private");
      throw Error("private");
    });
    await expect(
      runSandbox(install, { exec, signal: controller.signal }, job),
    ).rejects.toThrow(
      abort ? /^Sandbox aborted$/ : /^Sandbox execution failed$/,
    );
    expect(calls).toHaveLength(2);
    expect(calls[1]).toMatchObject({
      argv: ["docker", "rm", "-f", calls[0].argv[5]],
      cwd: install.root,
      env: minimalEnv(),
    });
    expect(calls[1].signal).toBeUndefined();
    expect(calls[1].timeoutMs).toBeGreaterThan(0);
    expect(calls[1].timeoutMs).toBeLessThanOrEqual(5000);
  }
});

test("distinguishes host timeout from late cancellation", async () => {
  const install = mountFixture();
  const controller = new AbortController();
  const { exec, calls } = record(async (c) => {
    if (!c.signal) return result;
    if (calls.length === 1) throw Error("Command timed out");
    controller.abort();
    return result;
  });
  const run = () =>
    runSandbox(install, { exec, signal: controller.signal }, job);
  await expect(run()).rejects.toThrow("Sandbox timed out");
  await expect(run()).rejects.toThrow("Sandbox aborted");
  expect(calls).toHaveLength(4);
});

function fixture(mode = 0o700) {
  const root = mkdtempSync(import.meta.dir + "/.sandbox-");
  dirs.push(root);
  function put(path: string, text: string) {
    mkdirSync(dirname(root + path), { recursive: true });
    writeFileSync(root + path, text);
  }
  const src = "/target/pkgs/core/src/isWithinInterval/";
  put(src + "index.ts", "original");
  put(src + "test.ts", "original");
  put("/target/pkgs/core/package.json", '{"type":"module"}');
  const cwd = join(root, "workspace");
  mkdirSync(cwd);
  chmodSync(cwd, mode);
  const script = worker.replaceAll(
    /\/(target|tools|tmp|workspace)(?=\/|')/g,
    root + "/$1",
  );
  function run(input: Job) {
    const { status, stdout, stderr } = spawnSync(
      "node",
      ["--input-type=module", "-e", script],
      {
        cwd,
        input: JSON.stringify(input),
        encoding: "utf8",
        env: { PATH: process.env.PATH, HOME: cwd, TMPDIR: cwd },
        timeout: 5000,
      },
    );
    expect(stderr).toBe("");
    return { status, stdout };
  }
  return {
    put,
    run,
    read: (path: string) => readFileSync(root + path, "utf8"),
  };
}
const vitest = "/tools/node_modules/vitest/vitest.mjs";

function property(source: string) {
  const { put, run } = fixture();
  put(vitest, runner);
  put(
    "/tools/node_modules/fast-check/lib/fast-check.js",
    `
 export function integer({min,max}) { if(min!==-8640000000000000||max!==8639999999999999)throw Error(); }
 export function property(a,b,fn){return fn}
 export async function assert(fn,{seed,numRuns,plugins}){
 if(seed!==1729||numRuns!==100)throw Error();
 const pairs=[[8639999999999999,-8640000000000000],[0,0]];
 let counterexample=null;
 for(const pair of pairs){try{if(!fn(...pair))counterexample=pair}catch{counterexample=pair}}
 plugins[0]().onAllRunsComplete({failed:!!counterexample,counterexample,numRuns:counterexample?1:numRuns});
 if(counterexample)throw Error("Property failed");
 }`,
  );
  return run({ kind: "property", module: job.module, source });
}
test("property reports only the checked result or final shrunk pair", () => {
  const good = property(
    `console.log('fake report');export function isWithinInterval(n,{start,end}){return start<=n && n<=end}`,
  );
  expect(good.status).toBe(0);
  expect(JSON.parse(good.stdout)).toEqual({
    seed: 1729,
    failed: false,
    numRuns: 100,
    counterexample: null,
  });
  const bad = property(`export function isWithinInterval(){return true}`);
  expect(bad.status).toBe(0);
  expect(JSON.parse(bad.stdout)).toEqual({
    seed: 1729,
    failed: true,
    numRuns: 1,
    counterexample: { start: 0, end: 0 },
  });
});
test("property import, exceptions, early exits and non-booleans are not counterexamples", () => {
  for (const source of [
    'throw Error("private")',
    "process.exit(0)",
    "export function isWithinInterval(){return 1}",
    "export function isWithinInterval(n){if(n>5)throw Error();return false}",
  ])
    expect(property(source)).toEqual({ status: 2, stdout: "" });
});
const scratch = "/workspace/test/";
const runner = `import {writeFileSync} from 'node:fs';console.log('private');writeFileSync('report.json',JSON.stringify(process.argv.slice(2))+'\\n');process.exitCode=1`;

test("refuses to prepare a project on a shared scratch mount", () => {
  const { run, put } = fixture(0o755);
  put(vitest, runner);
  expect(run({ ...job, quality: false })).toEqual({ status: 2, stdout: "" });
});

test("Vitest relays exact report and status from scratch only", () => {
  const { run, put, read } = fixture();
  put(vitest, runner);
  expect(run({ ...job, quality: false })).toEqual({
    status: 1,
    stdout: '["run","--reporter=json","--outputFile=report.json"]\n',
  });
  const path = "src/isWithinInterval/";
  expect(read(scratch + path + "index.ts")).toBe(job.source!);
  expect(read(scratch + path + "test.ts")).toBe(job.testSource!);
  expect(read("/target/pkgs/core/" + path + "index.ts")).toBe("original");
  expect(read(scratch + "vitest.config.mjs")).toContain("export default");
});
test("scan scopes Stryker to one implementation and test", () => {
  const { run, put, read } = fixture();
  put("/tools/node_modules/@stryker-mutator/core/bin/stryker.js", runner);
  expect(run({ kind: "scan", module: job.module })).toEqual({
    status: 1,
    stdout: '["run"]\n',
  });
  expect(JSON.parse(read(scratch + "stryker.config.json"))).toMatchObject({
    mutate: ["src/isWithinInterval/index.ts"],
    testFiles: ["src/isWithinInterval/test.ts"],
    coverageAnalysis: "perTest",
    concurrency: 1,
  });
});
test("missing report never forwards tool logs or success", () => {
  const { run, put } = fixture();
  put(vitest, "console.log('private')");
  expect(run({ ...job, quality: false })).toEqual({ status: 2, stdout: "" });
});
test("quality requires tsc then oxlint before Vitest", () => {
  for (const failure of ["tsc", "oxlint", "none"]) {
    const { run, put, read } = fixture();
    for (const tool of ["tsc", "oxlint"])
      put(
        "/target/node_modules/" +
          (tool === "tsc" ? "typescript" : "oxlint") +
          "/bin/" +
          tool,
        `require('node:fs').appendFileSync('order','${tool} ');process.exitCode=${Number(failure === tool)}`,
      );
    put(vitest, runner);
    expect(run(job).status).toBe(failure === "none" ? 1 : 3);
    expect(read(scratch + "order")).toBe(
      failure === "tsc" ? "tsc " : "tsc oxlint ",
    );
    expect(JSON.parse(read(scratch + "tsconfig.json"))).toMatchObject({
      include: ["src/isWithinInterval/test.ts"],
      compilerOptions: { strict: true, noEmit: true },
    });
  }
});

test("accepts the same named time zone with a numeric offset as the workflow", async () => {
  const { calls, exec } = record();
  await runSandbox(mountFixture(), { exec, timezone: "Etc/GMT+5" }, job);
  expect(calls[0].argv).toContain("TZ=Etc/GMT+5");
});

test("runner-owned workers carry labels for one cache and one generation", async () => {
  const install = mountFixture();
  const { calls, exec } = record();
  const owner = "e".repeat(64);
  await expect(
    runSandbox(install, { exec, owner: "wrong" }, job),
  ).rejects.toThrow();
  expect(calls).toHaveLength(0);
  await runSandbox(install, { exec, owner }, job);
  const { argv } = calls[0];
  expect(argv).toContain("io.nibbles.owner=" + owner);
  expect(argv).toContain("io.nibbles.scope=" + digest(dirname(install.root)));
  expect(argv).toContain(
    "io.nibbles.worker=" + argv[argv.indexOf("--name") + 1],
  );
  expect(calls[0].input).not.toContain(owner);
});

test("an interrupted owned worker never removes a live sibling by name", async () => {
  const owner = "2".repeat(64);
  const install = mountFixture();
  const scope = digest(dirname(install.root));
  const id = "c".repeat(64);
  const imageId = "sha256:" + "e".repeat(64);
  for (const foreign of [true, false]) {
    let gone = false;
    let name = "";
    const { exec, calls } = record(async (c) => {
      const { argv } = c;
      if (argv[1] === "run") {
        name = argv[argv.indexOf("--name") + 1];
        throw Error("private");
      }
      let stdout = "";
      if (argv[2] === "ls") stdout = gone ? "" : id;
      if (argv[1] === "image") stdout = imageId;
      if (argv[1] === "container" && argv[2] === "inspect") {
        const found = foreign
          ? "nibbles-lab-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
          : name;
        stdout = JSON.stringify([
          id,
          "/" + found,
          imageId,
          image,
          owner,
          scope,
          found,
        ]);
      }
      if (argv[1] === "rm") gone = true;
      return { code: 0, stdout, stderr: "" };
    });
    await expect(runSandbox(install, { exec, owner }, job)).rejects.toThrow(
      foreign ? /^Sandbox cleanup failed$/ : /^Sandbox execution failed$/,
    );
    expect(calls[1].argv).toContain("label=io.nibbles.worker=" + name);
    expect(calls.filter((c) => c.argv[1] === "rm").map((c) => c.argv)).toEqual(
      foreign ? [] : [["docker", "rm", "-f", id]],
    );
  }
});
