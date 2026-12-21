import { expect, test, afterEach } from "bun:test";
import { dirname, join } from "node:path";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { digest, forkBase, target, type Base } from "../../../contracts/src";
import { example } from "../bundle/example";
import { source } from "./fixtures";
import { pipeline } from "./pipeline";
import { prepareChange, verifyChange } from "./index";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { force: true, recursive: true });
});
async function setup(expectedBase: Base = target.baseSha) {
  const { study, patch, originalTest, testSource, test: run } = await example();
  const root = realpathSync(mkdtempSync(join(import.meta.dir, ".pipeline-")));
  roots.push(root);
  const install = {
    root,
    gitDir: join(root, "target.git"),
    targetDir: join(root, "target"),
    toolsDir: join(root, "tools"),
  };
  const path = join(install.targetDir, patch.path);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, originalTest);
  writeFileSync(join(dirname(path), "index.ts"), source);
  const calls: string[] = [];
  const head = "1".repeat(40);
  const options = {
    owner: digest("owner"),
    at: 1_800_000_000_123,
    exec: async () => {
      throw Error("Unexpected use");
    },
  };
  const formatted = testSource.replace("expect(", "expect(\n  ");
  const ports = pipeline({
    async open(_, base) {
      expect(base).toBe(expectedBase);
      return {
        file: async (p: string) =>
          p === patch.path
            ? originalTest
            : p === ".oxfmtrc.json"
              ? "{}"
              : source,
        async commit(record, original, candidate, parent, at) {
          calls.push("commit");
          expect([original, candidate, parent, at]).toEqual([
            originalTest,
            formatted,
            expectedBase,
            options.at,
          ]);
          expect(record.afterDigest).toBe(digest(formatted));
          return head;
        },
        async verify(record, original, candidate, parent, commit) {
          calls.push("verify");
          expect([original, candidate, parent, commit]).toEqual([
            originalTest,
            formatted,
            expectedBase,
            head,
          ]);
          expect(record.afterDigest).toBe(digest(formatted));
        },
      };
    },
    async format(_, module, text, config, opts) {
      calls.push("format");
      expect([module, text, config, opts.exec]).toEqual([
        study.module,
        testSource,
        "{}",
        options.exec,
      ]);
      return formatted;
    },
    lab(_, timezone, opts) {
      expect([timezone, opts.owner, opts.exec]).toEqual([
        study.timezone,
        options.owner,
        options.exec,
      ]);
      return async (module, args) => {
        calls.push("test");
        if (args?.testSource) expect(args.testSource).toBe(formatted);
        return run(module, args);
      };
    },
  });
  return { ports, install, study, options, head, path, calls };
}
test("prepare the formatted candidate before committing and verify the stored change on restart", async () => {
  const { ports, install, study, options, head, calls } = await setup();
  const result = await ports.prepareChange(install, [study], options);
  expect(result.head).toBe(head);
  expect(calls).toEqual(["format", ...Array(6).fill("test"), "commit"]);
  await ports.verifyChange(install, result);
  expect(calls.at(-1)).toBe("verify");
  for (const field of ["beforeDigest", "afterDigest", "head"] as const) {
    const value = field === "head" ? "branch" : digest("tamper");
    await expect(
      ports.verifyChange(install, { ...result, [field]: value }),
    ).rejects.toThrow();
  }
  expect(calls.filter((x) => x === "verify")).toHaveLength(1);
});
test("online publication prepares and verifies against the selected fork base", async () => {
  const { ports, install, study, options, calls } = await setup(forkBase);
  const change = await ports.prepareChange(install, [study], {
    ...options,
    base: forkBase,
  });
  expect(change.base).toBe(forkBase);
  expect(change.parent).toBe(forkBase);
  await ports.verifyChange(install, change);
  expect(calls).toEqual([
    "format",
    ...Array(6).fill("test"),
    "commit",
    "verify",
  ]);
});
test("cross-base and zero parents fail before formatting", async () => {
  for (const base of [target.baseSha, forkBase] as const) {
    const { ports, install, study, options, calls } = await setup(base);
    const other = base === forkBase ? target.baseSha : forkBase;
    for (const parent of [other, "0".repeat(40)]) {
      await expect(
        ports.prepareChange(install, [study], { ...options, base, parent }),
      ).rejects.toThrow("Change validation failed");
    }
    expect(calls).toBeEmpty();
  }
});
test("a stale local file, invalid owner, invalid parent, cancellation or missing pinned Git store stops the pipeline", async () => {
  const { ports, install, path, study, calls, options } = await setup();
  for (const extra of [
    { owner: "invalid" },
    { parent: "main" },
    { at: NaN },
    { signal: AbortSignal.abort() },
  ]) {
    await expect(
      ports.prepareChange(install, [study], { ...options, ...extra }),
    ).rejects.toThrow();
  }
  const change = await ports.prepareChange(install, [study], options);
  calls.length = 0;
  writeFileSync(path, "private");
  await expect(
    ports.prepareChange(install, [study], options),
  ).rejects.toThrow();
  await expect(prepareChange(install, [study], options)).rejects.toThrow();
  await expect(verifyChange(install, change)).rejects.toThrow();
  expect(calls).toBeEmpty();
});
