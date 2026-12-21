import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { digest, moduleName, type Mutation } from "../../../contracts/src";
import { z } from "zod";
import type { Installation } from "../host";
import { observe, type Observation } from "./observations";
import { applyMutation, parseMutations } from "./mutations";
import { runSandbox, type Options } from "./sandbox";
export { applyMutation } from "./mutations";
export type { Observation } from "./observations";

const seed = 1729;
const date = z.int().min(-8640000000000000).max(8639999999999999);
const interval = z
  .strictObject({ start: date, end: date })
  .refine(({ start, end }) => start <= end);
const propertyReport = z
  .strictObject({
    seed: z.literal(seed),
    failed: z.boolean(),
    numRuns: z.int().min(1).max(100),
    counterexample: interval.nullable(),
  })
  .refine(({ failed, numRuns, counterexample }) =>
    failed
      ? counterexample !== null
      : counterexample === null && numRuns === 100,
  );
export type Sample = Omit<z.infer<typeof propertyReport>, "seed"> & {
  reportDigest: string;
};

type TestOptions = {
  mutation?: Mutation;
  testSource?: string;
  title?: string;
  quality?: boolean;
};
function addedLine(original: string, title?: string, testSource?: string) {
  if (title === undefined && testSource === undefined) return undefined;
  if (
    typeof title !== "string" ||
    !title.trim() ||
    /[\0\r\n\u2028\u2029]/.test(title) ||
    typeof testSource !== "string" ||
    !testSource.startsWith(original)
  )
    throw Error("Invalid test addition");
  return blockLine(original, testSource.slice(original.length));
}
function blockLine(original: string, block: string) {
  if (
    !block.trim() ||
    !block.isWellFormed() ||
    block.includes("\0") ||
    Buffer.byteLength(block) >= 32 * 1024
  )
    throw Error("Invalid test addition");
  const leading = block.slice(0, block.search(/\S/));
  if (
    original &&
    !/[\r\n\u2028\u2029]$/.test(original) &&
    !/[\r\n\u2028\u2029]/.test(leading)
  )
    throw Error("Invalid test addition");
  return (original + leading).split(/\r\n|[\r\n\u2028\u2029]/).length;
}
function suites(core: string, path = "src"): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(join(core, path), { withFileTypes: true })) {
    const file = `${path}/${entry.name}`;
    if (entry.isSymbolicLink()) throw Error();
    if (entry.isDirectory()) files.push(...suites(core, file));
    else if (entry.isFile() && entry.name === "test.ts") files.push(file);
  }
  return files;
}
function failure(outcome: "timeout" | "failed", raw: string): Observation {
  return {
    outcome,
    detail: outcome === "timeout" ? "Tests timed out" : "Quality checks failed",
    reportDigest: digest(raw),
    passed: 0,
    failed: 0,
    skipped: 0,
  };
}
export class Lab {
  private files?: string[];
  constructor(
    private readonly install: Installation,
    private readonly options: Options = {},
  ) {}
  private inputs(module: string, readTests = false) {
    try {
      moduleName.parse(module);
    } catch {
      throw Error("Invalid module");
    }
    try {
      let dir = this.install.targetDir;
      if (!lstatSync(dir).isDirectory()) throw Error();
      for (const part of ["pkgs", "core", "src", module]) {
        dir = join(dir, part);
        if (!lstatSync(dir).isDirectory()) throw Error();
      }
      const index = join(dir, "index.ts"),
        tests = join(dir, "test.ts");
      if (!lstatSync(index).isFile() || !lstatSync(tests).isFile())
        throw Error();
      return {
        source: readFileSync(index, "utf8"),
        original: readTests ? readFileSync(tests, "utf8") : "",
      };
    } catch {
      throw Error("Invalid lab files");
    }
  }
  async test(module: string, options: TestOptions = {}): Promise<Observation> {
    if (!options || typeof options !== "object" || Array.isArray(options))
      throw Error("Invalid test options");
    const { mutation, testSource, title, quality = false } = options;
    const { source, original } = this.inputs(module, testSource !== undefined);
    if (
      typeof quality !== "boolean" ||
      (mutation !== undefined && mutation?.module !== module)
    )
      throw Error("Invalid test options");
    const firstAddedLine = addedLine(original, title, testSource);
    const changed = mutation && applyMutation(source, mutation);
    try {
      this.files ??= suites(join(this.install.targetDir, "pkgs/core"));
    } catch {
      throw Error("Invalid lab files");
    }
    const { stdout, code } = await runSandbox(this.install, this.options, {
      kind: "test",
      module,
      source: changed,
      testSource,
      quality,
    }).catch((error: unknown) => {
      if (error instanceof Error && error.message === "Sandbox timed out")
        return { code: 124, stdout: "" };
      throw error;
    });
    if (code === 124) return failure("timeout", stdout);
    if (code === 3) return failure("failed", stdout);
    return observe(stdout, code, {
      module,
      files: this.files,
      title,
      firstAddedLine,
      lastAddedLine: testSource?.trimEnd().split(/\r\n|[\r\n\u2028\u2029]/)
        .length,
    });
  }
  private async sample(module: string, source?: string): Promise<Sample> {
    const { code, stdout } = await runSandbox(this.install, this.options, {
      kind: "property",
      module,
      source,
    });
    try {
      if (code !== 0) throw Error();
      const { failed, numRuns, counterexample } = propertyReport.parse(
        JSON.parse(stdout),
      );
      return { failed, numRuns, counterexample, reportDigest: digest(stdout) };
    } catch {
      throw Error("Invalid property report");
    }
  }
  async property(
    mutation: Mutation,
  ): Promise<{ seed: typeof seed; original: Sample; mutant: Sample }> {
    if (mutation?.module !== "isWithinInterval")
      throw Error("Invalid property module");
    const { module } = mutation;
    const changed = applyMutation(this.inputs(module).source, mutation);
    const original = await this.sample(module);
    const mutant = await this.sample(module, changed);
    return { seed, original, mutant };
  }
  async scan(module: string) {
    const { source } = this.inputs(module);
    const result = await runSandbox(this.install, this.options, {
      kind: "scan",
      module,
    });
    if (result.code !== 0) throw Error("Scan failed");
    return parseMutations(result.stdout, module, source);
  }
}
