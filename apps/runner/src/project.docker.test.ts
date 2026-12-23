import { test, expect } from "bun:test";
import { join, resolve } from "node:path";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { trial, type Snapshot } from "../../web/server/quick";
import { prepareRepositoryProposal } from "../../../packages/adapters/src/engineer/propose";

// Opt in with a local Docker engine. Installs only the fixture's pinned test runner.
test.skipIf(process.env.NIBBLES_PROJECT_DOCKER !== "1")(
  "real Vitest distinguishes a verified regression from an ineffective assertion",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "nibbles-lab-"));
    try {
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: dir }).toString().trim();
      git("init", "-q", "--template=");
      const code = "export function valid(x){return x < 5;}\n";
      const tests =
        'import {it,expect} from "vitest"; import {valid} from "./valid.js"; it("inside",()=>expect(valid(1)).toBe(true));\n';
      writeFileSync(join(dir, "valid.js"), code);
      writeFileSync(join(dir, "valid.test.js"), tests);
      git("add", "valid.js", "valid.test.js");
      git(
        "-c",
        "user.name=fixture",
        "-c",
        "user.email=fixture@localhost",
        "-c",
        "commit.gpgSign=false",
        "commit",
        "--no-verify",
        "-qm",
        "fixture",
      );
      git("archive", "HEAD", "-o", "source.tar");
      const snapshot: Snapshot = {
        dir,
        repo: dir,
        paths: new Set(["valid.test.js", "valid.js"]),
        pinned: false,
        deps: { vitest: "4.0.18" },
        project: {
          id: crypto.randomUUID(),
          name: "demo/tools",
          sha: git("rev-parse", "HEAD"),
          tests: ["valid.test.js"],
          language: "JavaScript",
          framework: "Vitest",
          manager: "npm",
          sources: 1,
        },
      };
      const results: string[] = [];
      await trial(
        resolve(dir),
        snapshot,
        null,
        AbortSignal.timeout(160000),
        () => {},
        {
          baseline(b) {
            results.push(b.clean ? "baseline passed" : "failed");
          },
          async workflow(lab) {
            for await (const change of lab.queue) {
              results.push((await lab.test(change)).outcome);
              const ctx = await lab.context(change);
              if (!ctx) throw Error();
              for (const x of [5, 1]) {
                const send = prepareRepositoryProposal(
                  { ...ctx, ...change },
                  {
                    exec: async () => ({
                      code: 0,
                      stderr: "",
                      stdout: JSON.stringify({
                        effective_model: "gpt-6.3-astra",
                        provider: "openai_codex",
                        schema_version: 1,
                        exit_code: 0,
                        exit_classification: "success",
                        model_steps: 1,
                        outcome: { status: "completed" },
                        stop_reason: "end_turn",
                        sandbox_degraded: false,
                        tools: {
                          calls: 0,
                          successes: 0,
                          errors: 0,
                          denials: 0,
                        },
                        permissions: {
                          mode: "fail-on-ask",
                          auto_approved: 0,
                          denied: 0,
                        },
                        effective_restrictions: {
                          deny_patterns: ["*"],
                          max_model_requests: 1,
                          max_output_tokens: 2048,
                          no_subagents: true,
                          no_memory_auto_save: true,
                        },
                        usage: {
                          turn: { input_tokens: 10, output_tokens: 10 },
                        },
                        structured_output: {
                          title: "upper bound",
                          binding: 0,
                          argsJson: JSON.stringify([x]),
                          expectedJson: String(x < 5),
                          result: "value",
                        },
                      }),
                    }),
                  },
                );
                results.push(
                  await lab.verify(change, {
                    ...(await send()),
                    file: ctx.file,
                  }),
                );
              }
            }
          },
        },
      );
      expect(results).toEqual([
        "baseline passed",
        "Survived",
        "verified",
        "mutation escaped",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  180000,
);
