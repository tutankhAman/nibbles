import { expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("built status --json boots without Omega, dashboard, or provider libraries", () => {
  const temp = mkdtempSync(join(realpathSync(tmpdir()), "cli-boot-"));
  try {
    mkdirSync(join(temp, "node_modules"));
    symlinkSync(
      realpathSync(join(import.meta.dir, "../../../node_modules/zod")),
      join(temp, "node_modules/zod"),
      "dir",
    );

    const build = Bun.spawnSync(
      [
        process.execPath,
        "build",
        join(import.meta.dir, "handoff.ts"),
        join(import.meta.dir, "nibbles.ts"),
        "--packages",
        "external",
        "--target=bun",
        "--splitting",
        "--outdir",
        temp,
      ],
      { env: {}, stdout: "pipe", stderr: "pipe", timeout: 10_000 },
    );
    expect(build.success, build.stderr.toString()).toBe(true);

    const status = Bun.spawnSync(
      [
        process.execPath,
        "--no-env-file",
        "--no-install",
        join(temp, "nibbles.js"),
        "status",
        "--json",
      ],
      {
        cwd: temp,
        env: { NIBBLES_HOME: join(temp, "missing"), HOME: temp },
        stdout: "pipe",
        stderr: "pipe",
        timeout: 10_000,
      },
    );
    expect(status.exitCode).toBe(1);
    expect(status.stderr.toString()).toBe("");
    expect(JSON.parse(status.stdout.toString())).toEqual({
      error: "Runner unavailable",
    });
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}, 20_000);
