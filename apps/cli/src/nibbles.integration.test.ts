import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

function invoke(args: string[], key = "") {
  const root = mkdtempSync(join(tmpdir(), "nibbles-cli-"));
  try {
    const result = Bun.spawnSync(
      [
        process.execPath,
        "--no-env-file",
        join(import.meta.dir, "nibbles.ts"),
        ...args,
      ],
      {
        cwd: root,
        env: { NIBBLES_HOME: root, OMEGA_MODEL_API_KEY: key },
        timeout: 5000,
      },
    );
    expect(readdirSync(root)).toEqual([]);
    return {
      code: result.exitCode,
      out: result.stdout.toString(),
      err: result.stderr.toString(),
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("the actual CLI shows help without initializing a run", () => {
  const { code, out, err } = invoke(["--help"]);
  expect(code).toBe(0);
  expect(out).toContain("trial --live");
  expect(out).toContain("replay");
  expect(err).toBe("");
});
test("a key never implies consent, and live users must supply a key", () => {
  const missing = invoke(["trial", "--live", "--json"]);
  expect(missing.code).toBe(1);
  expect(JSON.parse(missing.out)).toMatchObject({
    error: "Missing model credential",
    step: "arguments",
  });
  expect(missing.err).toBe("");
  const optOut = invoke(["trial"], "never-show-this");
  expect(optOut.code).toBe(1);
  expect(optOut.err).toContain("Trial requires --live");
  expect(optOut.err).not.toContain("never-show-this");
  expect(optOut.out).toBe("");
});
