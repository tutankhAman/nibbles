import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { digest } from "../../../contracts/src";
import {
  cleanupOwned,
  image,
  minimalEnv,
  type Command,
  type Execute,
} from "./index";

const owner = "a".repeat(64);
const worker = "nibbles-lab-00000000-0000-4000-8000-000000000001";
const preparation = "nibbles-00000000-0000-4000-8000-000000000002";
const imageId = "sha256:" + "f".repeat(64);
const id = "1".repeat(64);
const otherId = "2".repeat(64);
let root: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "nibbles-worker-")));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
const error = { code: 1, stdout: "", stderr: "private" };
function metadata(container = id, name = worker) {
  return [container, "/" + name, imageId, image, owner, digest(root), name];
}
function docker(records = [metadata()]) {
  const commands: Command[] = [];
  const active = new Map(records.map((row) => [row[0], row]));
  const removed: string[] = [];
  const exec: Execute = async (command) => {
    commands.push(command);
    const { argv } = command;
    const id = argv.at(-1)!;
    if (argv[1] === "image") return ok(imageId + "\n");
    if (argv[2] === "ls") return ok([...active.keys()].join("\n") + "\n");
    if (argv[2] === "inspect") return ok(JSON.stringify(active.get(id)));
    if (argv.includes("rm")) {
      removed.push(id);
      active.delete(id);
      return ok(id + "\n");
    }
    return error;
  };
  return { exec, commands, active, removed };
}

test("scope lookup to the supplied owner; inspect only identity fields and remove full IDs", async () => {
  const { exec, commands, removed } = docker([
    metadata(),
    metadata(otherId, preparation),
  ]);
  writeFileSync(join(root, "operator"), "keep");
  expect(await cleanupOwned(root, owner, { exec })).toBe(2);
  expect(removed).toEqual([id, otherId]);
  expect(commands.filter((c) => c.argv[2] === "ls")).toHaveLength(2);
  for (const c of commands) {
    expect(c.cwd).toBe(root);
    expect(c.env).toEqual(minimalEnv());
    expect(c.timeoutMs).toBeLessThanOrEqual(5000);
    expect(c.maxBytes).toBeLessThanOrEqual(8192);
    expect(c.argv[0]).toBe("docker");
    if (c.argv[2] === "ls") {
      expect(c.argv).toContain("--no-trunc");
      expect(c.argv).toContain("--all");
      expect(c.argv).toContain("label=io.nibbles.owner=" + owner);
      expect(c.argv).toContain("label=io.nibbles.scope=" + digest(root));
    }
    if (c.argv[1] === "image") expect(c.argv.at(-1)).toBe(image);
    if (c.argv[1] === "container" && c.argv[2] === "inspect") {
      const format = c.argv[c.argv.indexOf("--format") + 1];
      for (const key of [
        ".Id",
        ".Name",
        ".Image",
        ".Config.Image",
        "io.nibbles.owner",
        "io.nibbles.scope",
        "io.nibbles.worker",
      ])
        expect(format).toContain(key);
      expect(format).not.toContain("Env");
    }
  }
  expect(readFileSync(join(root, "operator"), "utf8")).toBe("keep");
  expect(await cleanupOwned(root, owner, { exec })).toBe(0);
});

test("a single malformed identity blocks deletion of the whole batch", async () => {
  for (const [index, value] of [
    [0, otherId],
    [1, "/nibbles-private"],
    [2, "sha256:" + "b".repeat(64)],
    [3, "node:latest"],
    [4, "b".repeat(64)],
    [5, "c".repeat(64)],
    [6, preparation],
  ] as const) {
    const fixture = docker([metadata(otherId, preparation), metadata()]);
    fixture.active.get(id)![index] = value;
    await expect(cleanupOwned(root, owner, fixture)).rejects.toThrow(
      /^Worker cleanup failed$/,
    );
    expect(fixture.removed).toEqual([]);
  }
  const forged = metadata(id, "nibbles-lab-secret");
  const fixture = docker([forged]);
  await expect(cleanupOwned(root, owner, fixture)).rejects.toThrow();
  expect(fixture.removed).toEqual([]);
});

test("checks final state on races with --rm and hides Docker failures", async () => {
  for (const race of ["disappeared", "survived", "inspect failed", "clean"]) {
    const fixture = docker();
    let removals = 0;
    const exec: Execute = async (c) => {
      if (
        c.argv[1] === "container" &&
        c.argv[2] === "inspect" &&
        race === "disappeared"
      ) {
        fixture.active.clear();
        return error;
      }
      if (
        c.argv[1] === "container" &&
        c.argv[2] === "inspect" &&
        race === "inspect failed"
      )
        return error;
      if (c.argv.includes("rm") && race === "survived") {
        removals++;
        return ok();
      }
      if (c.argv.includes("rm") && race === "clean") {
        fixture.active.clear();
        return error;
      }
      return fixture.exec(c);
    };
    const result = cleanupOwned(root, owner, { exec });
    if (race === "disappeared" || race === "clean")
      expect(await result).toBe(0);
    else await expect(result).rejects.toThrow(/^Worker cleanup failed$/);
    if (race === "survived") {
      expect(removals).toBe(1);
      expect(fixture.commands.filter((c) => c.argv[2] === "ls")).toHaveLength(
        6,
      );
    }
  }
});

test("rejects untrusted directories, aliases, invalid owner IDs and pre-cancelled requests", async () => {
  const fixture = docker();
  for (const value of [
    "",
    owner + "\n",
    owner.toUpperCase(),
    owner.slice(1),
    "--force",
  ]) {
    await expect(cleanupOwned(root, value, fixture)).rejects.toThrow();
  }
  const alias = join(root, "alias");
  symlinkSync(root, alias);
  await expect(cleanupOwned(alias, owner, fixture)).rejects.toThrow();
  await expect(cleanupOwned("../foreign", owner, fixture)).rejects.toThrow();
  await expect(
    cleanupOwned(root, owner, {
      ...fixture,
      signal: AbortSignal.abort("private"),
    }),
  ).rejects.toThrow(/^Worker cleanup failed$/);
  chmodSync(root, 0o755);
  await expect(cleanupOwned(root, owner, fixture)).rejects.toThrow();
  expect(fixture.commands).toHaveLength(0);
});

test("rejects unexpected Docker replies, too many workers and aborted listings without leaking output", async () => {
  for (const response of [
    error,
    ok("short"),
    ok(id + "\n" + id),
    ok(Array.from({ length: 10 }, (_, i) => String(i).repeat(64)).join("\n")),
  ]) {
    await expect(
      cleanupOwned(root, owner, { exec: async () => response }),
    ).rejects.toThrow(/^Worker cleanup failed$/);
  }
  for (const stage of ["image", "inspect", "transport", "abort"]) {
    const fixture = docker();
    const controller = new AbortController();
    const exec: Execute = async (c) => {
      if (stage === "image" && c.argv[1] === "image") return ok("untrusted");
      if (
        stage === "inspect" &&
        c.argv[1] === "container" &&
        c.argv[2] === "inspect"
      )
        return ok("private");
      if (stage === "transport") throw Error("private");
      if (stage === "abort") controller.abort("private");
      return fixture.exec(c);
    };
    await expect(
      cleanupOwned(root, owner, { exec, signal: controller.signal }),
    ).rejects.toThrow(/^Worker cleanup failed$/);
    expect(fixture.removed).toEqual([]);
  }
});

test("legacy discovery inspects every cache under this owner but never reaps a different cache", async () => {
  const fixture = docker();
  const exec: Execute = async (c) => {
    if (
      c.argv[2] === "ls" &&
      c.argv.includes("label=io.nibbles.scope=" + digest(root))
    )
      return ok();
    return fixture.exec(c);
  };
  fixture.active.get(id)![5] = digest(root + "-other");
  await expect(
    cleanupOwned(root, owner, { exec, legacy: true }),
  ).rejects.toThrow();
  expect(fixture.removed).toBeEmpty();
  fixture.active.get(id)![5] = digest(root);
  expect(await cleanupOwned(root, owner, { exec, legacy: true })).toBe(1);
  expect(fixture.removed).toEqual([id]);
  for (const { argv } of fixture.commands.filter((c) => c.argv[2] === "ls"))
    expect(argv).toContain("label=io.nibbles.owner=" + owner);
});

test.each([0, 1])(
  "a worker still visible during removal disappears on the next inventory after exit %i",
  async (code) => {
    const f = docker();
    let listed = 0;
    const removals: string[] = [];
    const exec: Execute = async (c) => {
      if (c.argv[2] === "ls" && ++listed === 3) f.active.clear();
      if (c.argv[1] === "rm") {
        removals.push(c.argv.at(-1)!);
        return code ? error : ok();
      }
      return f.exec(c);
    };
    expect(await cleanupOwned(root, owner, { exec })).toBe(code ? 0 : 1);
    expect(listed).toBe(3);
    expect(removals).toEqual([id]);
    expect(new Set(f.commands.map((c) => c.signal)).size).toBe(1);
  },
);

test.each(["unknown", "unverified", "invalid", "failure"])(
  "cannot extend a removal check after a reply of type %s",
  async (mode) => {
    const f = docker();
    let listed = 0;
    const exec: Execute = async (c) => {
      if (
        mode === "unverified" &&
        c.argv[1] === "container" &&
        c.argv[2] === "inspect"
      )
        return error;
      if (c.argv[2] === "ls" && ++listed > 1) {
        if (listed > 2) return ok();
        if (mode === "unknown") return ok(otherId);
        if (mode === "unverified") return ok(id);
        if (mode === "invalid") return ok("unexpected-id");
        return error;
      }
      return f.exec(c);
    };
    await expect(cleanupOwned(root, owner, { exec })).rejects.toThrow(
      /^Worker cleanup failed$/,
    );
    expect(f.removed).toEqual(mode === "unverified" ? [] : [id]);
    expect(listed).toBe(2);
  },
);

test("a time limit cancels the inventory wait without a second removal", async () => {
  const f = docker();
  const controller = new AbortController();
  let listed = 0;
  const exec: Execute = async (c) => {
    if (c.argv[2] === "ls" && ++listed === 2) {
      setTimeout(() => controller.abort("private"), 1);
      return ok(id);
    }
    return f.exec(c);
  };
  await expect(
    cleanupOwned(root, owner, { exec, signal: controller.signal }),
  ).rejects.toThrow(/^Worker cleanup failed$/);
  expect(listed).toBe(2);
  expect(f.removed).toEqual([id]);
});
