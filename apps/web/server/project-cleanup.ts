import { readdir, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  execute,
  minimalEnv,
} from "../../../packages/adapters/src/host/execute";

// Only runner-owned work uses this journal. A dashboard's preflight may
// legitimately be running when another process starts the runner.
const prefix = ".docker-nibbles-quick-";
export async function recoverContainers(home: string) {
  for (const file of await readdir(home)) {
    if (
      !file.startsWith(prefix) ||
      !/^[a-f0-9-]{36}$/.test(file.slice(prefix.length))
    )
      continue;
    await resources(home, file.slice(prefix.length)).release();
  }
}
export function resources(home: string, id: string) {
  const marker = join(home, prefix + id);
  const volume = "nibbles-quick-" + id;
  const container = volume + "-runner";
  async function remove(args: string[], absent: string) {
    const result = await execute({
      cwd: home,
      argv: ["docker", ...args],
      env: minimalEnv(),
      timeoutMs: 10000,
    });
    if (result.code !== 0 && !result.stderr.includes(absent))
      throw Error("Docker cleanup pending");
  }
  return {
    volume,
    container,
    record: () => writeFile(marker, "", { flag: "wx", mode: 0o600 }),
    async release() {
      await remove(["rm", "-f", container], "No such container");
      await remove(["volume", "rm", "-f", volume], "no such volume");
      await rm(marker, { force: true });
    },
  };
}
