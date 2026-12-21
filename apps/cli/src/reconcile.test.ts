import { expect, mock, test } from "bun:test";
import { dirname } from "node:path";
import { deliver } from "../../runner/src/publish/delivery";
import { sandbox } from "../../runner/src/publish/sandbox";
import { snapshots } from "./snapshots";
import { reconcile } from "./reconcile";

async function fixture() {
  const { work, change, remote, vault, shiftId, identity, queue } =
    await sandbox();
  remote.push.mockRejectedValueOnce(Error("Unknown"));
  expect((await deliver(work, change, remote)).state).toBe("uncertain");
  queue.move(shiftId, "user", 1500);
  queue.ledger.recover(shiftId, 1510);
  queue.move(shiftId, "finish", 1520);
  const lines: string[] = [];
  const io = {
    dataRoot: dirname(vault.root),
    signal: new AbortController().signal,
    out: (v: string) => lines.push(v),
    progress: (v: string) => lines.push(v),
  };
  const github = mock(async (path: string): Promise<unknown> =>
    path.startsWith("git/")
      ? [
          {
            ref: "refs/heads/" + identity.branch,
            object: { sha: change.head, type: "commit" },
          },
        ]
      : [],
  );
  const run = async (...args: string[]) => {
    lines.length = 0;
    const code = await reconcile(["reconcile", shiftId, ...args], io, () => ({
      github,
    }));
    return { code, text: lines.join("\n") };
  };
  return { io, lines, vault, github, run, shiftId };
}
test("explicit reconciliation requires an idle vault and leaves a fresh backup restorable", async () => {
  const { lines, io, run, vault, github, shiftId } = await fixture();
  expect((await run()).text).toContain("Stop the runner");
  expect(github).not.toHaveBeenCalled();
  vault.close();
  await snapshots(["backup", "--json"], io);
  expect(JSON.parse(lines.at(-1)!).restorable).toBe(false);
  expect((await run("--json", "--json")).code).toBe(1);
  expect((await run("--live")).code).toBe(1);
  expect(github).not.toHaveBeenCalled();
  expect(await run("--json")).toEqual({
    code: 0,
    text: JSON.stringify({ shiftId, confirmed: 1, held: 0 }),
  });
  expect((await run()).text).toContain("0 confirmed");
  expect(github).toHaveBeenCalledTimes(2);
  await snapshots(["backup", "--json"], io);
  expect(JSON.parse(lines.at(-1)!).restorable).toBe(true);
});
test("unreachable or cancelled GitHub reads do not release held operations or expose secrets", async () => {
  const { run, vault, github, shiftId, io } = await fixture();
  vault.close();
  github.mockRejectedValueOnce(Error("secret"));
  const first = await run("--json");
  expect(first.code).toBe(1);
  expect(JSON.parse(first.text)).toEqual({ shiftId, confirmed: 0, held: 1 });
  expect((await run("--bogus")).text).not.toContain(io.dataRoot);
  const original = io.signal;
  io.signal = AbortSignal.abort();
  expect((await run()).code).toBe(1);
  io.signal = original;
  expect((await run()).code).toBe(0);
});
