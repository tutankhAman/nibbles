import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { openRunner } from "../../runner/src/service";
import { remote } from "./remote";

test("CLI keyed retries preserve implicit revisions through a pause, resume and stop", async () => {
  const home = mkdtempSync(join(import.meta.dir, ".retry-"));
  const service = await openRunner(home, {
    async reap() {
      return 0;
    },
    async prepare() {
      return async (work, drain) => {
        const signal = AbortSignal.any([drain, work.options.signal!]);
        if (!signal.aborted)
          await new Promise<void>((done) =>
            signal.addEventListener("abort", () => done(), { once: true }),
          );
        return null;
      };
    },
    async save() {
      throw Error("No study expected");
    },
  });
  async function invoke(argv: string[], code = 0) {
    const lines: string[] = [];
    const result = await remote([...argv, "--json"], {
      dataRoot: home,
      out: (s) => lines.push(s),
      progress: () => {},
    });
    expect(result).toBe(code);
    expect(lines).toHaveLength(1);
    return JSON.parse(lines[0]);
  }
  try {
    const { shiftId: id } = await invoke(["start", "--live"]);
    for (const [action, after] of [
      ["pause", "paused"],
      ["resume", "running"],
      ["end", "partial"],
    ]) {
      const args = [action, id, "--key", "implicit." + action];
      const result = await invoke(args);
      expect(result.kind).toBe("accepted");
      expect((await invoke(["status", id])).state).toBe(after);
      expect(await invoke(args)).toEqual(result);
      expect(
        (await invoke([...args, "--revision", "1"], 1)).error,
      ).toBeDefined();
    }
    const stale = ["end", id, "--key", "stale", "--revision", "1"];
    const conflict = await invoke(stale, 1);
    expect(conflict.kind).toBe("conflict");
    expect(await invoke(stale, 1)).toEqual(conflict);
    expect(
      (await invoke(["events", id])).filter(
        (e: { kind: string }) => e.kind === "command",
      ),
    ).toHaveLength(4);
  } finally {
    await service.close();
    rmSync(home, { recursive: true, force: true });
  }
});
