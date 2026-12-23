import { resources } from "./project-cleanup";
import { readFailures, readRun, listRuns, runDirectory } from "./run-store";

import { get } from "../../../packages/adapters/src/signals";
import { dockerUser, prepare } from "../../../packages/adapters/src/host/cache";
import { randomUUID } from "node:crypto";
import {
  mkdtemp,
  rm,
  stat,
  rename,
  writeFile,
  readFile,
} from "node:fs/promises";
import { join, basename, isAbsolute } from "node:path";
import {
  execute,
  minimalEnv,
} from "../../../packages/adapters/src/host/execute";
import { image } from "../../../packages/adapters/src/host/workers";
import { target, forkBase } from "../../../packages/contracts/src/identity";
import {
  githubName,
  suggested,
  type Stage,
  type Project,
  type ProjectApi,
  type TrialResult,
} from "../src/setup/project";
import {
  boundaries,
  Compatibility,
  discover,
  related,
  testBindings,
} from "./discovery";

const dockerFlags = [
  "--rm",
  "--read-only",
  "--cap-drop=ALL",
  "--security-opt=no-new-privileges",
  "--pids-limit=192",
  "--memory=2g",
  "--cpus=2",
  "--tmpfs",
  "/tmp:exec,size=512m",
  "--log-driver=none",
];
const githubEnv = {
  ...minimalEnv(),
  GH_PROMPT_DISABLED: "1",
  GIT_TERMINAL_PROMPT: "0",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_LFS_SKIP_SMUDGE: "1",
};
const git = [
  "git",
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "protocol.allow=never",
  "-c",
  "protocol.https.allow=always",
  "-c",
  "credential.helper=!gh auth git-credential",
  "-c",
  "http.followRedirects=false",
];
export type Snapshot = {
  project: Project;
  dir: string;
  repo: string;
  paths: Set<string>;
  deps: Record<string, string>;
  pinned: boolean;
};
async function command(
  cwd: string,
  argv: string[],
  signal: AbortSignal,
  timeoutMs = 30000,
  input?: string,
) {
  const r = await execute({
    argv,
    signal,
    cwd,
    env: githubEnv,
    input,
    timeoutMs,
    maxBytes: 8 * 1024 * 1024,
  });
  if (r.code !== 0) throw Error("Command failed");
  return r.stdout;
}
async function inspect(
  home: string,
  url: string,
  signal: AbortSignal,
  progress: (stage: Stage) => void,
  toolchain?: string,
): Promise<Snapshot> {
  if (url.startsWith("local-run:")) {
    const id = url.slice(10);
    if (!readRun(home, id)?.local)
      throw new Compatibility("Choose the local repository again.");
    url = await readFile(join(runDirectory(home, id), "local-path"), "utf8");
  }
  const localPath =
    isAbsolute(url) && !/[\p{Cc}\p{Cf}]/u.test(url) ? url : undefined;
  const name = localPath
    ? "local/" +
      basename(localPath)
        .replace(/[^a-zA-Z0-9._-]/g, "_")
        .slice(0, 100)
    : githubName(url);
  if (!name)
    throw new Compatibility(
      "Paste a GitHub repository URL such as https://github.com/owner/project.",
    );
  const dir = await mkdtemp(join(home, "quick-"));
  const pinned = name.toLowerCase() === suggested.toLowerCase();
  const repo = pinned
    ? join(home, "cache/installed/fork/installed/target.git")
    : join(dir, "repo.git");
  let message = localPath
    ? "Select the absolute path of a readable Git repository with a committed HEAD."
    : "GitHub could not open this repository. Check the URL and GitHub CLI access.";
  try {
    if (!pinned) {
      if (!localPath) {
        const size = Number(
          await command(
            dir,
            [
              "gh",
              "api",
              "--hostname",
              "github.com",
              "repos/" + name,
              "--jq",
              ".size",
            ],
            signal,
          ),
        );
        if (size > 512000)
          throw new Compatibility(
            "This repository exceeds the 500 MB repository limit.",
          );
      }
      progress("Source checkout");
      await command(
        dir,
        [...git, "init", "--bare", "--template=", "repo.git"],
        signal,
      );
      await command(
        repo,
        [
          ...git,
          ...(localPath ? ["-c", "protocol.file.allow=always"] : []),
          "fetch",
          "--no-tags",
          "--depth=1",
          localPath ?? "https://github.com/" + name + ".git",
          "HEAD",
        ],
        signal,
        60000,
      );
    } else {
      message =
        "Could not prepare date-fns. Check Docker and the nibbles toolchain.";
      progress("Source checkout");
      if (toolchain && !(await stat(repo).catch(() => undefined)))
        await prepare(join(home, "cache"), toolchain, { signal });
    }
    const sha = pinned
      ? forkBase
      : (
          await command(repo, [...git, "rev-parse", "FETCH_HEAD"], signal)
        ).trim();
    if (!/^[a-f0-9]{40}$/.test(sha)) throw Error();
    const tree = await command(
      repo,
      [...git, "ls-tree", "-r", "-l", "-z", sha],
      signal,
    );
    const paths = new Set<string>();
    let total = 0;
    for (const row of tree.split("\0")) {
      if (!row) continue;
      const idx = row.indexOf("\t"),
        path = row.slice(idx + 1),
        [mode, , , bytes] = row.slice(0, idx).split(/\s+/);
      if (!/^100(644|755)$/.test(mode)) continue;
      total += Number(bytes);
      if (!/[\p{Cc}\\]/u.test(path) && !path.startsWith("-")) paths.add(path);
    }
    if (total > 256 * 1024 * 1024 || paths.size > 50000)
      throw new Compatibility(
        "The source snapshot exceeds the repository limit of 256 MB or 50,000 files.",
      );
    progress("Test framework and files");
    if (!paths.has("package.json"))
      throw new Compatibility(
        "No root package.json found. Choose a JavaScript or TypeScript project using Vitest or Jest.",
      );
    message = "Could not read the root package.json.";
    const pkg = JSON.parse(
      await command(repo, [...git, "show", sha + ":package.json"], signal),
    );
    const { deps, ...details } = discover([...paths], pkg);
    if (pinned)
      details.tests = details.tests.filter((p) =>
        /^pkgs\/(core|tz|utc|docs)\/(src\/.*\btests?\.ts|test\/edge\/.*\.test\.ts)$/.test(
          p,
        ),
      );
    message = "Could not prepare the source snapshot.";
    await command(
      repo,
      [...git, "archive", "--format=tar", "-o", join(dir, "source.tar"), sha],
      signal,
    );
    if ((await stat(join(dir, "source.tar"))).size > 300 * 1024 * 1024)
      throw Error();
    progress("Docker");
    message = "Start Docker and try again.";
    await command(
      dir,
      ["docker", "info", "--format", "{{.ServerVersion}}"],
      signal,
    );
    return {
      dir,
      repo,
      paths,
      deps,
      pinned,
      project: {
        name,
        sha,
        id: randomUUID(),
        ...details,
        ...(localPath ? { localPath } : {}),
      },
    };
  } catch (e) {
    await rm(dir, { recursive: true, force: true });
    throw e instanceof Compatibility ? e : new Compatibility(message);
  }
}

export type Change = ReturnType<typeof boundaries>[number];
export type DraftTest = { file: string; block: string; title: string };
export type RepositoryLab = {
  queue: AsyncGenerator<Change>;
  test(change: Change): Promise<NonNullable<TrialResult["mutation"]>>;
  context(
    change: Change,
  ): Promise<
    | { file: string; tests: string; source: string; bindings: string[] }
    | undefined
  >;
  verify(
    change: Change,
    draft: DraftTest,
  ): Promise<"verified" | "original failed" | "mutation escaped">;
};
export type Investigation = {
  workflow: (lab: RepositoryLab) => Promise<void>;
  baseline: (base: TrialResult) => void;
};
async function* candidates(
  s: Snapshot,
  file: string | null,
  signal: AbortSignal,
  links: Map<string, string[]>,
) {
  const read = (path: string) =>
    command(s.repo, [...git, "show", s.project.sha + ":" + path], signal, 5000);
  const seen = new Set<string>();
  async function* scan(path: string) {
    if (seen.has(path)) return;
    seen.add(path);
    signal.throwIfAborted();
    try {
      const source = await read(path);
      if (source.length > 300000) return;
      yield* boundaries(path, source);
    } catch {
      signal.throwIfAborted();
    }
  }
  for (const test of file ? [file] : s.project.tests) {
    signal.throwIfAborted();
    const source = await read(test).catch(() => "");
    for (const path of related(test, source, s.paths)) {
      const matches = links.get(path) ?? [];
      matches.push(test);
      links.set(path, matches);
      yield* scan(path);
    }
  }
  if (file === null)
    for (const path of s.paths) {
      if (
        /\.[cm]?[jt]sx?$/.test(path) &&
        !/(^|[./])(__tests__|spec|tests?|fixtures|node_modules|dist|vendor|build|coverage|examples|e2e|playwright|cypress)([./]|$)/.test(
          path,
        ) &&
        !path.endsWith(".d.ts")
      )
        yield* scan(path);
    }
}

// No repository commands, Git credentials or source files are available in the install container.
const install =
  "set -eu; cat > package.json; npm install --ignore-scripts --no-audit --no-fund --legacy-peer-deps --fetch-retries=1 --registry=https://registry.npmjs.org --cache=/tmp/npm >/dev/null; sha256sum package-lock.json";
const harness = String.raw`
const fs=require("node:fs"), cp=require("node:child_process");
const {framework,mode,tests,change,pinned,draft}=JSON.parse(fs.readFileSync(0,"utf8"));
cp.execFileSync("tar",["--no-same-owner","-xf","/source.tar"]);
if(fs.existsSync("node_modules"))process.exit(3);
if(pinned)fs.symlinkSync("/deps/node_modules","node_modules","dir");else{fs.mkdirSync("node_modules");for(const name of fs.readdirSync("/deps/node_modules"))fs.symlinkSync("/deps/node_modules/"+name,"node_modules/"+name);}
if(pinned){
 for(const pkg of ["core","tz","dev","docs","utc"]){
 const dir="pkgs/"+pkg;
 if(fs.existsSync("/deps/"+dir+"/node_modules"))cp.execFileSync("cp",["-a","/deps/"+dir+"/node_modules",dir+"/node_modules"]);
 }
 fs.writeFileSync("/tmp/nibbles.mjs","export default {test:{include:['pkgs/*/src/**/test.ts','pkgs/*/src/**/tests.ts','pkgs/tz/test/edge/*.test.ts'],isolate:false,pool:'forks'}}");
}
if(draft){
 if(!tests.includes(draft.file)||!fs.lstatSync(draft.file).isFile())process.exit(7);
 fs.appendFileSync(draft.file,draft.block);
}
if(change){
 const {file,offset,before,after}=change;
 const src=fs.readFileSync(file,"utf8");
 if(src.slice(offset,offset+before.length)!==before)process.exit(4);
 fs.writeFileSync(file,src.slice(0,offset)+after+src.slice(offset+before.length));
}
const vitest=framework==="Vitest";
const bin=vitest?"vitest":"jest";
const report="/tmp/out.json";
const args=vitest?["run","--maxWorkers=2","--reporter=json","--outputFile="+report,...(pinned?["--config","/tmp/nibbles.mjs"]:[]),...(mode?["--mode",mode]:[]),...tests.map(t=>"./"+t)]:["--runInBand","--json","--outputFile="+report,"--runTestsByPath",...tests];
const proc=cp.spawnSync("/deps/node_modules/.bin/"+bin,args,{stdio:"ignore",timeout:75000});
if(!fs.existsSync(report)||fs.statSync(report).size>16000000)process.exit(5);
const r=JSON.parse(fs.readFileSync(report,"utf8"));
const results=r.testResults??[];
const names=[...new Set(results.map(x=>x.name.replace(/^\/work\//,"")))];
const attempted=names.filter(n=>tests.includes(n)).length;

if(!attempted || names.length!==attempted || !r.numTotalTests)process.exit(6);
const failedTests=[];
for(const suite of results){
 for(const t of suite.assertionResults??[]){
  if(t.status==="failed" && failedTests.length<5000){
   const name= t.fullName || [...(t.ancestorTitles??[]),t.title].join(" › ");
   failedTests.push({file:suite.name.replace(/^\/work\//,""),name:String(name).slice(0,300)});
  }
 }
}
const failures=results.flatMap(x=>x.assertionResults??[]).filter(x=>x.status==="failed");
const assertion=failures.some(t=>t.failureMessages?.some(m=>/AssertionError|expect\(|Expected:|toBe\(|toEqual\(/i.test(m)));
const clean=attempted===tests.length && proc.status===0 && r.success && r.numFailedTests===0 && r.numPassedTests>0;
const proposed=draft ? results.filter(x=>x.name.replace(/^\/work\//,"")===draft.file).flatMap(x=>x.assertionResults??[]).filter(t=>t.title===draft.title) : [];
const proposal=proposed.length!==1?"absent":proposed[0].status==="passed"?"passed":proposed[0].status==="failed"&&proposed[0].failureMessages?.some(m=>/AssertionError|expect\(|Expected:|toEqual\(/i.test(m))?"assertion":"other";
console.log(JSON.stringify({proposal,failedTests,passed:r.numPassedTests,failed:r.numFailedTests,skipped:r.numPendingTests??0,suites:attempted,clean,detected:proc.status===1&&assertion&&r.numFailedTests>0}));
`;
export async function trial(
  home: string,
  s: Snapshot,
  file: string | null,
  signal: AbortSignal,
  progress: (stage: Stage) => void,
  agent?: Investigation,
): Promise<TrialResult> {
  const start = Date.now(),
    { project, pinned, dir } = s;
  const tests = file ? [file] : project.tests;
  if (file !== null && !project.tests.includes(file))
    throw new Compatibility("Choose a discovered test file.");
  if (JSON.stringify(tests).length > 90000)
    throw new Compatibility(
      "Too many paths for one test run. Select one file.",
    );
  const user = pinned ? dockerUser() : "node";
  const [uid, gid] = user === "node" ? ["1000", "1000"] : user.split(":");
  const owner = resources(home, randomUUID());
  const { volume } = owner;
  const deps = pinned
    ? "type=bind,src=" + join(home, "cache/installed/target")
    : "type=volume,src=" + volume;
  const cleanup = (...args: string[]) =>
    execute({
      cwd: home,
      argv: ["docker", ...args],
      env: minimalEnv(),
      timeoutMs: 10000,
    }).catch(() => {});
  async function container(args: string[], input: string) {
    const name = owner.container;
    try {
      return await command(
        dir,
        [
          "docker",
          "run",
          "--name",
          name,
          "-i",
          "--user",
          user,
          ...dockerFlags,
          ...args,
        ],
        signal,
        180000,
        input,
      );
    } finally {
      await cleanup("rm", "-f", name);
    }
  }
  if (agent) await owner.record();
  let message =
    "Dependency installation failed. Check Docker, network access and npm registry compatibility.";
  try {
    let dependencyHash: string | undefined;
    if (!pinned) {
      const lock = await container(
        [
          "--mount",
          deps + ",dst=/home/node",
          "-w",
          "/home/node",
          image,
          "sh",
          "-c",
          install,
        ],
        JSON.stringify({
          name: "nibbles-quick",
          private: true,
          dependencies: s.deps,
        }),
      );
      dependencyHash = lock.trim().split(/\s+/)[0];
      if (!/^[a-f0-9]{64}$/.test(dependencyHash)) throw Error();
    }
    progress("Baseline tests");
    message =
      "The test runner could not produce a report. Check framework configuration, dependencies and test selection.";
    signal.throwIfAborted();
    const run = async (change?: Change, draft?: DraftTest) => {
      const raw = await container(
        [
          "--network",
          "none",
          "--tmpfs",
          `/work:exec,uid=${uid},gid=${gid},size=768m`,
          "-w",
          "/work",
          "--mount",
          deps + ",dst=/deps,readonly",
          "--mount",
          "type=bind,src=" +
            join(dir, "source.tar") +
            ",dst=/source.tar,readonly",
          "-e",
          "CI=true",
          "-e",
          "TZ=UTC",
          "-e",
          "HOME=/tmp",
          image,
          "node",
          "-e",
          harness,
        ],
        JSON.stringify({
          framework: project.framework,
          mode: project.mode,
          pinned,
          tests,
          draft,
          change,
        }),
      );
      const r = JSON.parse(raw);
      if (
        ![r.passed, r.failed, r.skipped, r.suites].every(
          (n) => Number.isSafeInteger(n) && n >= 0,
        )
      )
        throw Error();
      if (
        !Array.isArray(r.failedTests) ||
        r.failedTests.length > Math.min(r.failed, 5000)
      )
        throw Error();
      const allowed = new Set(tests);
      r.failedTests = r.failedTests.map(
        ({ name, file }: import("../src/setup/project").FailedTest) => {
          if (
            !allowed.has(file) ||
            typeof name !== "string" ||
            name.length > 300
          )
            throw Error();
          return { file, name: name.replace(/[\p{Cc}\p{Cf}]/gu, " ").trim() };
        },
      );
      return r as {
        proposal: string;
        failedTests: import("../src/setup/project").FailedTest[];
        passed: number;
        failed: number;
        skipped: number;
        suites: number;
        clean: boolean;
        detected: boolean;
      };
    };
    const base = await run();
    const { passed, failed, skipped, suites } = base;
    const result: TrialResult = {
      dependencyHash,
      file,
      passed,
      failed,
      skipped,
      suites,
      clean: base.clean,
      elapsed: 0,
    };
    agent?.baseline(result);
    if (base.clean && agent) {
      const links = new Map<string, string[]>();
      const queue = candidates(s, file, signal, links);
      const read = (path: string) =>
        command(
          s.repo,
          [...git, "show", s.project.sha + ":" + path],
          signal,
          5000,
        );
      const lab: RepositoryLab = {
        queue,
        async context(change) {
          for (const path of links.get(change.file) ?? []) {
            const tests = await read(path);
            let bindings: string[];
            try {
              bindings = testBindings(path, tests, change.file);
            } catch {
              continue;
            }
            if (!bindings.length) continue;
            return {
              file: path,
              source: await read(change.file),
              tests,
              bindings,
            };
          }
        },
        async verify(change, draft) {
          if (!tests.includes(draft.file)) throw Error();
          const original = await run(undefined, draft);
          if (
            !original.clean ||
            original.suites !== suites ||
            original.skipped !== skipped ||
            original.passed !== passed + 1 ||
            original.proposal !== "passed"
          )
            return "original failed";
          const mutated = await run(change, draft);
          return mutated.suites === suites &&
            mutated.skipped === skipped &&
            mutated.passed === passed &&
            mutated.failed === 1 &&
            mutated.detected &&
            mutated.proposal === "assertion"
            ? "verified"
            : "mutation escaped";
        },
        async test(change) {
          signal.throwIfAborted();
          progress("Mutation check");
          const { file, line, before, after } = change;
          const next = await run(change).catch(() => undefined);
          signal.throwIfAborted();
          const outcome =
            next &&
            next.suites === suites &&
            next.passed + next.failed === passed &&
            next.skipped === skipped
              ? next.clean
                ? "Survived"
                : next.detected
                  ? "Detected"
                  : "Inconclusive"
              : "Inconclusive";
          return {
            file,
            line,
            before,
            after,
            outcome,
            failed: next?.failed ?? 0,
            failedTests: next?.failedTests,
          };
        },
      };
      await agent.workflow(lab);
    }
    result.elapsed = Date.now() - start;
    return result;
  } catch (e) {
    throw e instanceof Compatibility ? e : new Compatibility(message);
  } finally {
    if (agent) await owner.release();
    else if (!pinned) await cleanup("volume", "rm", "-f", volume);
  }
}

export function quickChecks(
  home: string,
  toolchain?: string,
  control?: (
    id: string,
    command: "launch" | "stop",
    signal: AbortSignal,
    authorized?: () => boolean,
  ) => Promise<unknown>,
): ProjectApi & { dispose: () => Promise<void> } {
  let snapshot: Snapshot | undefined,
    busy = false,
    expiry: Timer | undefined;
  let current: Stage = "Repository access",
    job: string | undefined;
  const progress = (stage: Stage) => {
    current = stage;
  };
  async function clear() {
    const old = snapshot;
    snapshot = undefined;
    clearTimeout(expiry);
    if (old) await rm(old.dir, { recursive: true, force: true });
  }
  const api: ProjectApi = async (request, abort, authorized) => {
    if (request.action === "failures")
      return readFailures(home, request.id, request.index);
    if (request.action === "runs") return { runs: listRuns(home) };
    if (request.action === "run" || request.action === "stop") {
      if (request.action === "stop") await control?.(request.id, "stop", abort);
      const run = readRun(home, request.id);
      return run ? { run } : { error: "Could not load this run." };
    }
    if (request.action === "launch" && readRun(home, request.id))
      return { started: request.id };
    if (request.action === "progress")
      return { stage: job === request.job ? current : null };
    if (request.action === "repositories") {
      try {
        const lines = await command(
          home,
          [
            "gh",
            "api",
            "--hostname",
            "github.com",
            "user/repos?per_page=100&sort=pushed",
            "--jq",
            ".[].full_name",
          ],
          abort,
        );
        return {
          repositories: lines
            .trim()
            .split("\n")
            .filter((n) => githubName(n) === n),
        };
      } catch {
        return {
          error: "Could not list repositories. Check GitHub CLI access.",
        };
      }
    }
    if (request.action === "permission" || request.action === "analysis") {
      if (!snapshot || request.id !== snapshot.project.id)
        return { error: "Checkout expired. Select the repository again." };
      if (snapshot.project.localPath)
        return { error: "Not applicable to local checkouts." };
      const { name, sha } = snapshot.project;
      try {
        const gh = async (endpoint: string, field: string) =>
          (
            await command(
              home,
              [
                "gh",
                "api",
                "--hostname",
                "github.com",
                endpoint,
                "--jq",
                field,
              ],
              abort,
              12000,
            )
          ).trim();
        if (request.action === "permission") {
          return {
            passed:
              !!request.login &&
              (await gh("user", ".login")) === request.login &&
              (await gh(
                "repos/" + name,
                ".permissions.push and (.archived | not)",
              )) === "true",
          };
        }
        // Never send private repository names or contents to public SonarCloud.
        if (
          !snapshot.pinned &&
          (await gh("repos/" + name, ".visibility")) !== "public"
        )
          return {
            error: "Public SonarQube lookup skipped for a private repository.",
          };
        const key = snapshot.pinned
          ? target.sonarProject
          : name.replace("/", "_");
        const data = (await get(
          "project_analyses/search?project=" +
            encodeURIComponent(key) +
            "&ps=1",
          abort,
          fetch,
        )) as { analyses?: { revision?: string }[] };
        return { passed: data.analyses?.[0]?.revision === sha };
      } catch {
        return {
          error:
            request.action === "permission"
              ? "Could not verify GitHub write permission."
              : "No accessible SonarQube analysis found for this repository.",
        };
      }
    }
    if (busy)
      return {
        error: "Another repository check is in progress. Try again shortly.",
      };
    busy = true;
    job = "job" in request ? request.job : undefined;
    progress(
      request.action === "discover" ? "Repository access" : "Dependencies",
    );
    clearTimeout(expiry);
    const signal = AbortSignal.any([
      abort,
      AbortSignal.timeout(request.action === "discover" ? 90000 : 300000),
    ]);
    try {
      if (request.action === "discover") {
        await clear();
        snapshot = await inspect(
          home,
          request.url,
          signal,
          progress,
          toolchain,
        );
        return { project: snapshot.project };
      }
      if (!snapshot || snapshot.project.id !== request.id)
        return { error: "This checkout expired. Set up the repository again." };
      if (request.action === "launch") {
        if (!control) return { error: "A live runner is required." };
        const { id, file, preset } = request;
        const dir = runDirectory(home, id);
        const data = {
          project: snapshot.project,
          pinned: snapshot.pinned,
          deps: snapshot.deps,
          paths: [...snapshot.paths],
          preset,
          file,
        };
        const source = snapshot.dir;
        if (snapshot.project.localPath)
          await writeFile(
            join(source, "local-path"),
            snapshot.project.localPath,
            { mode: 0o600 },
          );
        await writeFile(join(source, "job.json"), JSON.stringify(data), {
          mode: 0o600,
        });
        await rename(source, dir);
        snapshot.dir = dir;
        try {
          signal.throwIfAborted();
          if (authorized && !authorized()) throw Error("Expired launch");
          await control(id, "launch", signal, authorized);
        } catch {
          if (!readRun(home, id)) {
            await rename(dir, source);
            snapshot.dir = source;
            return {
              error:
                "The runner could not accept this shift. Check for an active run and retry.",
            };
          }
        }
        snapshot = undefined;
        return { started: id };
      }
      if (request.action !== "baseline") throw Error();
      return {
        result: await trial(home, snapshot, request.file, signal, progress),
      };
    } catch (e) {
      return {
        stage: current,
        error: signal.aborted
          ? "Check stopped or timed out. Try a smaller scope."
          : e instanceof Compatibility
            ? e.message
            : "Repository check unavailable.",
      };
    } finally {
      job = undefined;
      busy = false;
      clearTimeout(expiry);
      expiry = setTimeout(() => void clear(), 900000);
      expiry.unref();
    }
  };
  return Object.assign(api, { dispose: clear });
}
