import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { sendRunner } from "../../runner/src/rpc";

test("real CLI clients attach across runner process restarts without implicitly starting a trial", async () => {
  const tmp = mkdtempSync(join(import.meta.dir, ".cli-"));
  const home = join(tmp, "original");
  const base = [
    process.execPath,
    "--no-env-file",
    join(import.meta.dir, "nibbles.ts"),
  ];
  function spawn(args: string[], root = home) {
    return Bun.spawn([...base, ...args], {
      env: { NIBBLES_HOME: root, OMEGA_MODEL_API_KEY: "fake-offline-value" },
      stdout: "pipe",
      stderr: "pipe",
      cwd: tmp,
    });
  }
  async function invoke(args: string[], exit = 0, root = home) {
    const child = spawn([...args, "--json"], root);
    const [code, out, err] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect(code).toBe(exit);
    expect(err).toBe("");
    expect(out).not.toContain("fake-offline-value");
    return JSON.parse(out);
  }
  async function runner(root: string, kill: boolean) {
    const child = spawn(["runner"], root);
    try {
      const line = await child.stdout.getReader().read();
      expect(new TextDecoder().decode(line.value)).toContain(String(child.pid));
      expect(await sendRunner(root, { op: "health" })).toEqual({
        live: true,
        ready: true,
        pid: child.pid,
      });
      expect(await invoke(["status"], 0, root)).toBeNull();
    } finally {
      child.kill(kill ? "SIGKILL" : "SIGTERM");
      await child.exited;
    }
    expect(existsSync(join(root, "runner.json"))).toBe(kill);
  }
  try {
    const { help } = await invoke(["--help"]);
    expect(help.join(" ")).toContain("runner");
    await runner(home, true);
    await runner(home, false);
    expect(await invoke(["health"], 1)).toMatchObject({
      error: "Runner unavailable",
    });
    const { snapshot, restorable } = await invoke(["backup"]);
    expect(restorable).toBeTrue();
    const dest = join(tmp, "new-home");
    expect(await invoke(["restore", snapshot, dest])).toMatchObject({
      runnerStarted: false,
    });
    await runner(dest, false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}, 30000);
