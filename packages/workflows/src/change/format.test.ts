import { test, expect, afterEach } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { join } from "node:path";
import {
  dockerUser,
  image,
  type Command,
  type Execute,
} from "../../../adapters/src/host";
import { digest } from "../../../contracts/src";
import { format } from "./format";

const owner = digest("owner");
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});
function fixture() {
  const root = realpathSync(mkdtempSync(join(import.meta.dir, ".fmt-")));
  roots.push(root);
  const install = {
    root,
    targetDir: join(root, "target"),
    gitDir: join(root, "target.git"),
    toolsDir: join(root, "tools"),
  };
  mkdirSync(join(install.targetDir, "node_modules"), { recursive: true });
  const calls: Command[] = [];
  const invoke = (exec: Execute, signal?: AbortSignal) =>
    format(install, "isWithinInterval", "candidate", "config", {
      owner,
      exec: async (command) => {
        calls.push(command);
        return exec(command);
      },
      signal,
    });
  return { install, calls, invoke };
}
const result = { stdout: "formatted", stderr: "", code: 0 };
test("only pinned dependencies are mounted read only in the networkless owned formatter", async () => {
  const { install, calls, invoke } = fixture();
  expect(await invoke(async () => result)).toBe("formatted");
  expect(calls).toHaveLength(1);
  const { argv, input } = calls[0];
  for (const flag of [
    "--pull=never",
    "--read-only",
    "--security-opt=no-new-privileges",
    "--tmpfs",
    "--rm",
    image,
    "io.nibbles.owner=" + owner,
  ])
    expect(argv).toContain(flag);
  expect(argv[argv.indexOf("--network") + 1]).toBe("none");
  expect(argv[argv.indexOf("--user") + 1]).toBe(dockerUser());
  expect(argv.filter((x) => x.startsWith("type=bind"))).toEqual([
    "type=bind,src=" +
      install.targetDir +
      "/node_modules,dst=/target/node_modules,readonly",
  ]);
  expect(argv.join(" ")).not.toContain("candidate");
  expect(JSON.parse(input!)).toMatchObject({
    source: "candidate",
    config: "config",
  });
});
test("a cancelled formatter cleans only its own worker on the bound daemon", async () => {
  const { calls, invoke } = fixture();
  const controller = new AbortController();
  await expect(
    invoke(async ({ argv }) => {
      if (argv[1] === "run") {
        controller.abort();
        throw Error("private");
      }
      return { ...result, stdout: "" };
    }, controller.signal),
  ).rejects.toThrow("Formatting failed");
  expect(calls).toHaveLength(2);
  expect(calls[1].argv.slice(0, 3)).toEqual(["docker", "container", "ls"]);
  const first = calls[0].argv;
  expect(calls[1].argv).toContain(
    "label=io.nibbles.worker=" + first[first.indexOf("--name") + 1],
  );
});
test("formatting stops on a failed command, symlinked modules or aborted operation", async () => {
  const { install, calls, invoke } = fixture();
  await expect(invoke(async () => ({ ...result, code: 1 }))).rejects.toThrow();
  await expect(
    invoke(async () => result, AbortSignal.abort()),
  ).rejects.toThrow();
  const path = join(install.targetDir, "node_modules");
  rmSync(path, { recursive: true });
  symlinkSync(install.root, path);
  await expect(invoke(async () => result)).rejects.toThrow();
  expect(calls).toHaveLength(1);
});
