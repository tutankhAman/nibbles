import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import {
  existsSync,
  readdirSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execute, minimalEnv, type Command, type Execute } from "./execute";
import * as git from "./git";
import { forkBase } from "../../../contracts/src";

let base: string;
let install: git.Installation;
beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "git-test-")));
  const root = join(base, "private install");
  mkdirSync(root, { mode: 0o700 });
  install = {
    root,
    gitDir: join(root, "target.git"),
    targetDir: join(root, "target"),
    toolsDir: join(root, "tools"),
  };
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

test("fetch initializes only an empty private root and retains the verified pin", async () => {
  expect(git.targetSha).toBe("a9739fb3e5384a810e90d7376446f6d84ecc5029");
  expect(git.origin).toBe("https://github.com/tutankhAman/date-fns.git");
  const calls: string[][] = [];
  const exec: Execute = async ({ argv }) => {
    calls.push(argv);
    if (argv.includes("init")) mkdirSync(install.gitDir);
    return ok(argv.includes("--is-bare-repository") ? "true" : git.targetSha);
  };
  await git.fetchTarget(install, { exec });
  expect(calls).toEqual(
    [
      ["init", "--bare", "--template="],
      ["fetch", "--no-tags", "--depth=1", git.origin, git.targetSha],
      ["update-ref", "refs/heads/main", git.targetSha],
      ["rev-parse", "--is-bare-repository"],
      ["rev-parse", "--verify", `${git.targetSha}^{commit}`],
    ].map((args) => [...prefix, "--git-dir", install.gitDir, ...args]),
  );
});

test("offline or occupied installations never start a fetch", async () => {
  let calls = 0;
  const exec: Execute = async () => {
    calls++;
    return ok();
  };
  await expect(
    git.fetchTarget(install, { exec, offline: true }),
  ).rejects.toThrow(/^Git offline$/);
  writeFileSync(install.targetDir, "operator");
  await expect(git.fetchTarget(install, { exec })).rejects.toThrow(
    /^Invalid Git installation$/,
  );
  expect(calls).toBe(0);
});

const beforeBlob = "1ef705723ca7dc455b1be128cade941e70428c63";
const afterBlob = "0dd562dae2e8e8a835a6c4eadb0d907e260b353e";
const delta = `:100644 100644 ${beforeBlob} ${afterBlob} M\0.github/workflows/browser_tests.yaml\0`;

function forkFixture(overrides: Record<string, string> = {}) {
  mkdirSync(install.gitDir);
  const calls: string[][] = [];
  const responses: Record<string, string> = {
    "--is-bare-repository": "true",
    [`${git.targetSha}^{commit}`]: git.targetSha,
    "refs/heads/main": forkBase + "\trefs/heads/main\n",
    [`${forkBase}^{commit}`]: forkBase,
    [`${forkBase}^1`]: git.targetSha,
    "--": delta,
    ...overrides,
  };
  const exec: Execute = async ({ argv }) => {
    calls.push(argv);
    return ok(responses[argv.at(-1)!]);
  };
  return { calls, exec };
}

test("offline fork publication rechecks cached B without fetching or trusting FETCH_HEAD", async () => {
  const { calls, exec } = forkFixture();
  await git.verifyForkBase(install, { exec, offline: true });
  expect(calls.map((argv) => argv.at(-1))).toEqual([
    "--is-bare-repository",
    `${git.targetSha}^{commit}`,
    `${forkBase}^{commit}`,
    `${forkBase}^1`,
    "--",
  ]);
  expect(calls.some((argv) => argv.includes("fetch"))).toBeFalse();
});

test.each([
  ["drift", "refs/heads/main", git.targetSha + "\trefs/heads/main"],
  ["missing branch", "refs/heads/main", ""],
  ["other branch", "refs/heads/main", forkBase + "\trefs/heads/other"],
  [
    "ambiguous refs",
    "refs/heads/main",
    forkBase + "\trefs/heads/main\n" + forkBase + "\trefs/heads/other",
  ],
  ["wrong parent", `${forkBase}^1`, forkBase],
  ["wrong path", "--", delta.replace("browser_tests", "other")],
  ["old mode", "--", delta.replace(":100644", ":100755")],
  ["new mode", "--", delta.replace(" 100644", " 100755")],
  ["old blob", "--", delta.replace(beforeBlob, afterBlob)],
  ["new blob", "--", delta.replace(afterBlob, beforeBlob)],
  ["extra file", "--", delta + delta.replace("browser_tests", "extra")],
  ["trailing bytes", "--", delta + "\n"],
])("fork rejects %s", async (_, key, value) => {
  const { exec } = forkFixture({ [key]: value });
  await expect(git.verifyForkBase(install, { exec })).rejects.toThrow(
    /^Fork base verification failed$/,
  );
});

test("offline fork publication fails closed without cached B", async () => {
  const { calls, exec } = forkFixture({ [`${forkBase}^{commit}`]: "" });
  await expect(
    git.verifyForkBase(install, { exec, offline: true }),
  ).rejects.toThrow(/^Fork base verification failed$/);
  expect(calls.some((argv) => argv.includes("fetch"))).toBeFalse();
});

async function local(cwd: string, ...args: string[]) {
  const { PATH } = minimalEnv();
  const env = {
    PATH,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_ALLOW_PROTOCOL: "file",
  };
  const result = await execute({
    cwd,
    argv: [...prefix, ...args],
    env,
    timeoutMs: 5000,
  });
  expect(result.code).toBe(0);
  return result.stdout.trim();
}

async function fixture() {
  const source = join(base, "source");
  mkdirSync(source);
  await local(source, "init", "--template=");
  writeFileSync(join(source, "tracked"), "clean");
  await local(source, "add", "tracked");
  await local(
    source,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "-m",
    "initial",
  );
  const sha = await local(source, "rev-parse", "HEAD");
  const exec: Execute = async (c) => {
    expect(c.env.GIT_ALLOW_PROTOCOL).toBe("https");
    const argv = c.argv.map((arg) =>
      arg === git.origin ? source : arg.replace(git.targetSha, sha),
    );
    const result = await execute({
      ...c,
      argv,
      env: { ...c.env, GIT_ALLOW_PROTOCOL: "file" },
    });
    return { ...result, stdout: result.stdout.replace(sha, git.targetSha) };
  };
  await git.fetchTarget(install, { exec });
  return { exec, sha };
}

test("real detached worktrees are fresh after exceptions and abort", async () => {
  const { exec, sha } = await fixture();
  const controller = new AbortController();
  const failure = new Error("callback failed");
  let first = "";
  await expect(
    git.withWorktree(
      install,
      async (dir) => {
        first = dir;
        expect(await local(dir, "rev-parse", "HEAD")).toBe(sha);
        expect(await local(dir, "branch", "--show-current")).toBe("");
        writeFileSync(join(dir, "tracked"), "edited");
        writeFileSync(join(dir, "untracked"), "extra");
        expect(await local(dir, "diff")).toContain("+edited");
        controller.abort();
        throw failure;
      },
      { exec, signal: controller.signal },
    ),
  ).rejects.toBe(failure);
  expect(existsSync(first)).toBe(false);
  const second = await git.withWorktree(
    install,
    async (dir) => {
      expect(await local(dir, "status", "--porcelain")).toBe("");
      expect(await Bun.file(join(dir, "tracked")).text()).toBe("clean");
      return dir;
    },
    { exec, offline: true },
  );
  expect(second).not.toBe(first);
  expect(existsSync(second)).toBe(false);
  expect(
    await local(install.gitDir, "worktree", "list", "--porcelain"),
  ).not.toContain("detached");
});

test("failed checkout still attempts only scoped removal and preserves failure", async () => {
  mkdirSync(install.gitDir);
  const calls: string[][] = [];
  const exec: Execute = async ({ argv }) => {
    if (!argv.includes("worktree"))
      return ok(argv.includes("--is-bare-repository") ? "true" : git.targetSha);
    calls.push(argv.slice(argv.indexOf("worktree")));
    if (argv.includes("remove")) throw new Error("cleanup");
    return { code: 1, stdout: "", stderr: base };
  };
  await expect(
    git.withWorktree(
      install,
      async () => {
        throw new Error("unexpected callback");
      },
      { exec },
    ),
  ).rejects.toThrow(/^Git command failed$/);
  const dir = calls[0][3];
  expect(dir.startsWith(install.root + "/")).toBe(true);
  expect(calls).toEqual([
    ["worktree", "add", "--detach", dir, git.targetSha],
    ["worktree", "remove", "--force", dir],
  ]);
  expect(readdirSync(install.root)).toEqual(["target.git"]);
});

test("checkout failure after registration leaves no linked worktree", async () => {
  const { exec } = await fixture();
  const failAdd: Execute = async (c) => {
    const result = await exec(c);
    if (c.argv.includes("add") && result.code === 0)
      throw new Error("Command aborted");
    return result;
  };
  await expect(
    git.withWorktree(
      install,
      async () => {
        throw new Error("unexpected callback");
      },
      { exec: failAdd },
    ),
  ).rejects.toThrow(/^Command aborted$/);
  expect(readdirSync(install.root)).toEqual(["target.git"]);
  expect(
    await local(install.gitDir, "worktree", "list", "--porcelain"),
  ).not.toContain("detached");
});

test("never sends a swapped symlink to worktree remove", async () => {
  const { exec } = await fixture();
  let removed = false;
  await expect(
    git.withWorktree(
      install,
      async (dir) => {
        rmSync(dir, { recursive: true });
        symlinkSync(base, dir);
      },
      {
        exec: (c) => {
          if (c.argv.includes("remove")) removed = true;
          return exec(c);
        },
      },
    ),
  ).rejects.toThrow(/^Invalid Git installation$/);
  expect(removed).toBe(false);
  expect(existsSync(join(base, "source", "tracked"))).toBe(true);
});

const ok = (stdout = "") => ({ stdout, stderr: "", code: 0 });
const prefix = [
  "git",
  "-c",
  "credential.helper=",
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "core.autocrlf=false",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.attributesfile=/dev/null",
];

test("offline verification checks bare status and exact commit with isolated Git", async () => {
  mkdirSync(install.gitDir);
  const signal = new AbortController().signal;
  const calls: string[][] = [];
  const exec: Execute = async (c) => {
    expect(c.cwd).toBe(install.root);
    expect(c.signal).toBe(signal);
    expect(c.timeoutMs).toBeGreaterThan(0);
    const { PATH, LANG, TMPDIR } = minimalEnv();
    expect(c.env).toEqual({
      PATH,
      LANG,
      TMPDIR,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_NO_REPLACE_OBJECTS: "1",
      GIT_TERMINAL_PROMPT: "0",
      GIT_ALLOW_PROTOCOL: "https",
      GIT_NO_LAZY_FETCH: "1",
    });
    calls.push(c.argv);
    return ok(calls.length === 1 ? "true\n" : git.targetSha + "\n");
  };
  await git.verifyTarget(install, { exec, signal, offline: true });
  const rev = [...prefix, "--git-dir", install.gitDir, "rev-parse"];
  expect(calls).toEqual([
    [...rev, "--is-bare-repository"],
    [...rev, "--verify", `${git.targetSha}^{commit}`],
  ]);
});

test("rejects invalid caches before invoking Git", async () => {
  let calls = 0;
  const exec: Execute = async () => {
    calls++;
    return ok();
  };
  const reject = async (gitDir: string) =>
    expect(git.verifyTarget({ ...install, gitDir }, { exec })).rejects.toThrow(
      /^Invalid Git installation$/,
    );
  await reject(base);
  await reject(install.root);
  await reject(install.gitDir);
  symlinkSync(base, install.gitDir);
  await reject(install.gitDir);
  rmSync(install.gitDir);
  writeFileSync(install.gitDir, "gitdir: outside");
  await reject(install.gitDir);
  expect(calls).toBe(0);
});

test("rejects redirected metadata before starting Git", async () => {
  mkdirSync(install.gitDir);
  const exec: Execute = async () => {
    throw new Error("unexpected command");
  };
  for (const name of [
    "commondir",
    "config",
    "objects/info/alternates",
    "objects/pack",
  ]) {
    const path = join(install.gitDir, name);
    mkdirSync(join(path, ".."), { recursive: true });
    if (name === "objects/pack") symlinkSync(base, path);
    else
      writeFileSync(
        path,
        name === "config" ? `[include]\npath = ${base}` : base,
      );
    await expect(git.verifyTarget(install, { exec })).rejects.toThrow(
      /^Invalid Git installation$/,
    );
    rmSync(path);
  }
});

test("rejects non-bare, mismatched and failed verification without diagnostics", async () => {
  mkdirSync(install.gitDir);
  for (const first of [
    ok("false"),
    ok("true"),
    { code: 1, stdout: "", stderr: base },
  ]) {
    let n = 0;
    const exec: Execute = async () => (n++ === 0 ? first : ok("0".repeat(40)));
    await expect(git.verifyTarget(install, { exec })).rejects.toThrow(
      /^Git (verification|command) failed$/,
    );
  }
});

test("each recovery owner gets a fresh checkout without touching stale or standalone work", async () => {
  const { exec } = await fixture();
  const owner = "b".repeat(64);
  await expect(
    git.withWorktree(install, async () => undefined, { exec, owner: "../bad" }),
  ).rejects.toThrow();
  await git.withWorktree(
    install,
    async (standalone) => {
      writeFileSync(join(standalone, "tracked"), "operator");
      await git.withWorktree(
        install,
        async (old) => {
          expect(old).toStartWith(
            join(install.root, ".quarantine-worktree-" + owner + "-"),
          );
          writeFileSync(join(old, "tracked"), "interrupted");
          await git.withWorktree(
            install,
            async (fresh) => {
              expect(fresh).not.toBe(old);
              expect(await Bun.file(join(fresh, "tracked")).text()).toBe(
                "clean",
              );
            },
            { exec, owner: "d".repeat(64) },
          );
          expect(await Bun.file(join(old, "tracked")).text()).toBe(
            "interrupted",
          );
        },
        { exec, owner },
      );
      expect(await Bun.file(join(standalone, "tracked")).text()).toBe(
        "operator",
      );
    },
    { exec },
  );
});

test("SIGKILL leaves a private checkout that a new owner never executes, reuses or deletes", async () => {
  const { exec, sha } = await fixture();
  const owner = "1".repeat(64);
  const directory = join(install.root, "trial-operator");
  mkdirSync(directory);
  writeFileSync(join(directory, "note"), "keep");
  const source = `
    import {writeFileSync,writeSync} from "node:fs";
    import {withWorktree,targetSha} from ${JSON.stringify(import.meta.resolve("./git"))};
    import {execute} from ${JSON.stringify(import.meta.resolve("./execute"))};
    const sha=${JSON.stringify(sha)};
    const exec=async cmd=>{
      if(cmd.argv.includes("fetch"))throw Error("no network");
      const argv=cmd.argv.map(arg=>arg.replace(targetSha,sha));
      const result=await execute({...cmd,argv});
      return {...result,stdout:result.stdout.replace(sha,targetSha)};
    };
    await withWorktree(${JSON.stringify(install)},async dir=>{
      writeFileSync(dir+"/tracked","abandoned");
      writeSync(1,dir);
      process.kill(process.pid,"SIGKILL");
    },{owner:${JSON.stringify(owner)},offline:true,exec});
  `;
  const child = Bun.spawnSync([process.execPath, "-e", source], {
    env: { PATH: process.env.PATH },
    cwd: install.root,
    stdout: "pipe",
    stderr: "pipe",
    timeout: 5000,
  });
  expect(child.signalCode).toBe("SIGKILL");
  const stale = child.stdout.toString();
  expect(stale).toStartWith(
    join(install.root, ".quarantine-worktree-" + owner + "-"),
  );
  const fresh = await git.withWorktree(
    install,
    async (dir) => {
      expect(dir).not.toBe(stale);
      expect(await local(dir, "status", "--porcelain")).toBe("");
      expect(await Bun.file(join(dir, "tracked")).text()).toBe("clean");
      return dir;
    },
    { owner: "2".repeat(64), offline: true, exec },
  );
  expect(existsSync(fresh)).toBe(false);
  expect(await Bun.file(join(stale, "tracked")).text()).toBe("abandoned");
  expect(await Bun.file(join(directory, "note")).text()).toBe("keep");
});

test("overlapping preparations cannot borrow another fetch's verified revision", async () => {
  const { exec, calls } = forkFixture();
  const waiting = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const verify = (tip: string) =>
    git.verifyForkBase(install, {
      exec: async (command) => {
        const result = await exec(command);
        if (command.argv.includes("ls-remote") && tip === git.targetSha) {
          waiting.resolve();
          await resume.promise;
        }
        // A shared FETCH_HEAD points at the good fetch for both readers.
        if (command.argv.includes("FETCH_HEAD^{commit}")) return ok(forkBase);
        return command.argv.includes("ls-remote")
          ? ok(tip + "\trefs/heads/main\n")
          : result;
      },
    });
  const drifted = verify(git.targetSha);
  await waiting.promise;
  try {
    await verify(forkBase);
  } finally {
    resume.resolve();
  }
  await expect(drifted).rejects.toThrow("Fork base verification failed");
  expect(
    calls.some((argv) => argv.includes("FETCH_HEAD^{commit}")),
  ).toBeFalse();
});

const advertised = forkBase + "\trefs/heads/main\n";
const dns = "Could not resolve host: github.com";
const skipWait = async () => {};
function inaccessible(reason: string, url = git.origin + "/") {
  return {
    code: 128,
    stdout: "",
    stderr: `fatal: unable to access '${url}': ${reason}\n`,
  };
}

test("a 21.4 second disconnect clears before the last pinned fork read", async () => {
  let elapsed = 0;
  const waits: number[] = [];
  const reads: number[] = [];
  await git.verifyForkTip(install, {
    exec: async () => {
      reads.push(elapsed);
      return elapsed < 21400 ? inaccessible(dns) : ok(advertised);
    },
    waitForRetry: async (ms) => {
      elapsed += ms;
    },
    onRetry: (attempt, ms) => {
      expect(attempt).toBe(reads.length === 1 ? 2 : 3);
      waits.push(ms);
    },
  });
  expect(waits[0]).toBeGreaterThanOrEqual(7500);
  expect(waits[0]).toBeLessThan(8000);
  expect(waits[1]).toBeGreaterThanOrEqual(15000);
  expect(waits[1]).toBeLessThan(16000);
  expect(reads).toEqual([0, waits[0], waits[0] + waits[1]]);
});

test("fork tip retries opt in, wait, record each attempt, then repeat only ls-remote", async () => {
  const signal = new AbortController().signal;
  const order: string[] = [];
  let reads = 0;
  let lastRead = 0;
  await git.verifyForkTip(install, {
    signal,
    exec: async (command) => {
      expect(command.argv).toEqual([
        ...prefix,
        "--git-dir",
        install.gitDir,
        "ls-remote",
        "--exit-code",
        "--refs",
        git.origin,
        "refs/heads/main",
      ]);
      expect(command.signal).toBe(signal);
      expect(command.timeoutMs).toBe(120_000);
      order.push("read " + ++reads);
      lastRead = performance.now();
      return reads === 3 ? ok(advertised) : inaccessible(dns);
    },
    onRetry: async (...args) => {
      expect(args[0]).toBe(reads === 1 ? 2 : 3);
      expect(args[1]).toBeGreaterThanOrEqual(reads === 1 ? 7500 : 15000);
      expect(args[1]).toBeLessThan(reads === 1 ? 8000 : 16000);
      expect(performance.now() - lastRead).toBeGreaterThanOrEqual(args[1] - 10);
      await Promise.resolve();
      order.push("record " + args[0]);
    },
  });
  expect(order).toEqual(["read 1", "record 2", "read 2", "record 3", "read 3"]);
}, 35_000);

test("fork tip distinguishes three transient results after both recorded waits", async () => {
  const onRetry = mock((_attempt: number, _delayMs: number) => {});
  const waits: number[] = [];
  const failures = [
    inaccessible(dns),
    inaccessible("The requested URL returned error: 503"),
    inaccessible("Recv failure: Connection reset by peer"),
  ];
  const exec = mock(async () => failures.shift()!);
  const pending = git.verifyForkTip(install, {
    exec,
    onRetry,
    waitForRetry: async (ms) => {
      waits.push(ms);
    },
  });
  await expect(pending).rejects.toThrow(/^Git command failed$/);
  await expect(pending).rejects.toHaveProperty(
    "constructor.name",
    "ForkReadUnavailable",
  );
  await expect(pending).rejects.toBeInstanceOf(git.ForkReadUnavailable);
  expect(exec).toHaveBeenCalledTimes(3);
  expect(waits).toHaveLength(2);
  expect(onRetry.mock.calls).toEqual([
    [2, waits[0]],
    [3, waits[1]],
  ]);
});

test("a transient fork read needs a retry observer", async () => {
  const exec = mock(async () => inaccessible(dns));
  const pending = git.verifyForkTip(install, { exec });
  await expect(pending).rejects.toThrow(/^Git command failed$/);
  await expect(pending).rejects.not.toBeInstanceOf(git.ForkReadUnavailable);
  expect(exec).toHaveBeenCalledTimes(1);
});

test("a different final reply cannot signal exhausted fork transport", async () => {
  const failure = inaccessible(dns);
  for (const last of [
    inaccessible("The requested URL returned error: 403"),
    { ...failure, stdout: advertised },
    { ...failure, stderr: failure.stderr + "fatal: Authentication failed\n" },
    { ...failure, code: 1 },
    ok(git.targetSha + "\trefs/heads/main\n"),
    ok(advertised + advertised),
  ]) {
    let reads = 0;
    const pending = git.verifyForkTip(install, {
      exec: async () => (++reads === 3 ? last : failure),
      onRetry: () => {},
      waitForRetry: skipWait,
    });
    await expect(pending).rejects.toThrow(
      last.code === 0 ? /^Invalid Git installation$/ : /^Git command failed$/,
    );
    await expect(pending).rejects.not.toBeInstanceOf(git.ForkReadUnavailable);
    expect(reads).toBe(3);
  }
});

test("a rejected or cancelled third read keeps its original error", async () => {
  for (const cancel of [false, true]) {
    const controller = new AbortController();
    const failure = Error("Git command failed");
    let reads = 0;
    const pending = git.verifyForkTip(install, {
      signal: controller.signal,
      exec: async () => {
        if (++reads === 3) {
          if (!cancel) throw failure;
          controller.abort(failure);
        }
        return inaccessible(dns);
      },
      onRetry: () => {},
      waitForRetry: skipWait,
    });
    await expect(pending).rejects.toBe(failure);
    expect(reads).toBe(3);
  }
});

test("a matching transport error on a fetch is never retried", async () => {
  const onRetry = mock(() => {});
  const exec = mock(async ({ argv }: Command) => {
    if (argv.includes("init")) {
      mkdirSync(install.gitDir);
      return ok();
    }
    expect(argv).toContain("fetch");
    return inaccessible(dns);
  });
  const options = { exec, onRetry };
  await expect(git.fetchTarget(install, options)).rejects.toThrow(
    /^Git command failed$/,
  );
  expect(exec).toHaveBeenCalledTimes(2);
  expect(onRetry).not.toHaveBeenCalled();
});

test("only recognized temporary transport failures retry", async () => {
  await Promise.all(
    [
      inaccessible("Recv failure: Connection reset by peer"),
      inaccessible("Connection timed out"),
      inaccessible("Connection timed out after 1300 milliseconds"),
      inaccessible(
        "Operation timed out after 2000 milliseconds with 0 bytes received",
      ),
      inaccessible(
        "Failed to connect to github.com port 443 after 999 ms: Connection timed out",
      ),
      inaccessible("The requested URL returned error: 502"),
      inaccessible("The requested URL returned error: 503"),
      inaccessible("The requested URL returned error: 504"),
      inaccessible(
        "GnuTLS recv error (-110): The TLS connection was non-properly terminated.",
      ),
      inaccessible(
        "gnutls_handshake() failed: The TLS connection was non-properly terminated.",
      ),
      inaccessible(dns, git.origin),
    ].map(async (failure) => {
      let reads = 0;
      await git.verifyForkTip(install, {
        exec: async () => (++reads === 1 ? failure : ok(advertised)),
        waitForRetry: skipWait,
        onRetry: (attempt) => {
          expect(attempt).toBe(2);
        },
      });
      expect(reads).toBe(2);
    }),
  );
});

test("failed authentication, local errors, partial output and ambiguous diagnostics never retry", async () => {
  const failure = inaccessible(dns);
  for (const reply of [
    inaccessible("Authentication failed"),
    inaccessible("SSL certificate problem: certificate has expired"),
    inaccessible("SSL connect error"),
    inaccessible("Could not resolve host: elsewhere.invalid"),
    inaccessible("Could not read from remote repository."),
    inaccessible("Connection refused"),
    inaccessible("The requested URL returned error: 401"),
    inaccessible("The requested URL returned error: 403"),
    inaccessible("The requested URL returned error: 429"),
    inaccessible("The requested URL returned error: 500"),
    inaccessible("The requested URL returned error: 5030"),
    { ...failure, code: 2 },
    { ...failure, code: 1 },
    inaccessible(dns, "https://elsewhere.invalid"),
    { ...failure, stderr: failure.stderr + "fatal: Authentication failed\n" },
    { ...failure, stderr: "warning: private\n" + failure.stderr },
    { ...failure, stdout: advertised },
    { ...failure, stdout: " " },
  ]) {
    const exec = mock(async () => reply);
    const onRetry = mock(() => {});
    await expect(git.verifyForkTip(install, { exec, onRetry })).rejects.toThrow(
      /^Git command failed$/,
    );
    expect(exec).toHaveBeenCalledTimes(1);
    expect(onRetry).not.toHaveBeenCalled();
  }
});

test("fork reads never retry drift or invalid evidence, even after a transport retry", async () => {
  for (const value of [
    "",
    git.targetSha + "\trefs/heads/main\n",
    advertised + advertised,
  ]) {
    const exec = mock(async () => ok(value));
    const onRetry = mock(() => {});
    await expect(git.verifyForkTip(install, { exec, onRetry })).rejects.toThrow(
      /^Invalid Git installation$/,
    );
    expect(exec).toHaveBeenCalledTimes(1);
    expect(onRetry).not.toHaveBeenCalled();
  }
  let count = 0;
  await expect(
    git.verifyForkTip(install, {
      waitForRetry: skipWait,
      exec: async () =>
        ++count === 1
          ? inaccessible(dns)
          : ok(git.targetSha + "\trefs/heads/main\n"),
      onRetry: (attempt) => {
        expect(attempt).toBe(2);
      },
    }),
  ).rejects.toThrow(/^Invalid Git installation$/);
  expect(count).toBe(2);
});

test("rejected local commands, including process timeouts, are never retried", async () => {
  const error = Error("Command timed out");
  const exec = mock(async () => {
    throw error;
  });
  const onRetry = mock(() => {});
  await expect(git.verifyForkTip(install, { exec, onRetry })).rejects.toBe(
    error,
  );
  expect(exec).toHaveBeenCalledTimes(1);
  expect(onRetry).not.toHaveBeenCalled();
});

test("offline and pre-aborted fork checks cannot start a read", async () => {
  const exec = mock(async () => inaccessible(dns));
  const onRetry = mock(() => {});
  await expect(
    git.verifyForkTip(install, { exec, onRetry, offline: true }),
  ).rejects.toThrow("Git offline");
  await expect(
    git.verifyForkTip(install, { exec, onRetry, signal: AbortSignal.abort() }),
  ).rejects.toThrow();
  expect(exec).not.toHaveBeenCalled();
  expect(onRetry).not.toHaveBeenCalled();
});

test("an interrupted retry cannot launch another read", async () => {
  await Promise.all(
    ["backoff", "observer", "storage"].map(async (point) => {
      const controller = new AbortController();
      let reads = 0,
        notices = 0;
      const pending = git.verifyForkTip(install, {
        signal: controller.signal,
        waitForRetry: point === "backoff" ? undefined : skipWait,
        exec: async () => {
          reads++;
          if (point === "backoff") setTimeout(() => controller.abort(), 5);
          return inaccessible(dns);
        },
        onRetry: async () => {
          notices++;
          await Promise.resolve();
          if (point === "storage") throw Error("journal unavailable");
          controller.abort();
        },
      });
      await expect(pending).rejects.toThrow(
        point === "storage" ? /journal unavailable/ : /abort/i,
      );
      expect(reads).toBe(1);
      expect(notices).toBe(point === "backoff" ? 0 : 1);
    }),
  );
});
