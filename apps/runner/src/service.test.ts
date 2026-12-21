import { test, expect } from "bun:test";
import {
  mkdtempSync,
  rmSync,
  existsSync,
  readdirSync,
  readFileSync,
} from "node:fs";
import { join } from "node:path";
import { trialPlan } from "../../../packages/contracts/src";
import { sendRunner } from "./rpc";
import { openRunner, foreground } from "./service";
import type { Machine } from "./engine";
const plan = trialPlan("isLeapYear");
test("simultaneous loopback clients cannot double start or suppress a pending stop", async () => {
  const home = mkdtempSync(join(import.meta.dir, ".rpc-"));
  let jobs = 0;
  const wait = Promise.withResolvers<void>();
  const machine: Machine = {
    reap: async () => 0,
    save: async () => {},
    async prepare(_, signal) {
      jobs++;
      await Promise.race([
        wait.promise,
        new Promise<void>((r) =>
          signal.addEventListener("abort", () => r(), { once: true }),
        ),
      ]);
      signal.throwIfAborted();
      throw Error();
    },
  };
  const server = await openRunner(home, machine);
  try {
    await expect(openRunner(home, machine)).rejects.toThrow("already in use");
    expect(await sendRunner(home, { op: "health" })).toEqual({
      live: true,
      ready: true,
      pid: process.pid,
    });
    expect(await sendRunner(home, { op: "status" })).toBeNull();
    const results = await Promise.all(
      ["a", "b"].map((key) => sendRunner(home, { op: "start", key, plan })),
    );
    expect(results.map((r) => r.kind).sort()).toEqual(["accepted", "existing"]);
    expect(jobs).toBe(1);
    const { shiftId } = results[0];
    expect(results[1].shiftId).toBe(shiftId);
    expect(
      await sendRunner(home, { op: "history", limit: 1, offset: 0 }),
    ).toHaveLength(1);
    const action = { op: "end", key: "stop", revision: 1, shiftId } as const;
    const stop = await sendRunner(home, action);
    expect(stop.state).toBe("draining");
    expect(await sendRunner(home, action)).toEqual(stop);
    expect(await sendRunner(home, { op: "status", shiftId })).toMatchObject({
      state: "partial",
      reason: "user",
    });
    const events = await sendRunner(home, {
      op: "events",
      shiftId,
      after: 0,
      limit: 20,
    });
    expect(events.map((e) => e.seq)).toEqual([1, 2, 3]);
    await expect(
      sendRunner(home, {
        op: "start",
        plan: { ...plan, mode: "shift", output: "draft", prLimit: 1 },
        key: "draft",
      }),
    ).rejects.toThrow("Invalid");
    const descriptor = join(home, "runner.json");
    const secret = JSON.parse(readFileSync(descriptor, "utf8")).token;
    expect(JSON.stringify(events)).not.toContain(secret);
    await server.close();
    expect(existsSync(descriptor)).toBeFalse();
    const next = await openRunner(home, machine);
    try {
      expect(JSON.parse(readFileSync(descriptor, "utf8")).token).not.toBe(
        secret,
      );
      expect((await sendRunner(home, { op: "status" }))?.state).toBe("partial");
    } finally {
      await next.close();
    }
  } finally {
    wait.resolve();
    await server.close();
    rmSync(home, { recursive: true, force: true });
  }
});
test("the foreground runner rejects missing keys and extra options then closes only its own lock", async () => {
  const root = mkdtempSync(join(import.meta.dir, ".fg-"));
  const controller = new AbortController();
  const ready = Promise.withResolvers<void>();
  const lines: string[] = [];
  const io = {
    signal: controller.signal,
    dataRoot: root,
    toolchain: root,
    out: (s: string) => {
      lines.push(s);
      ready.resolve();
    },
    progress: (s: string) => {
      lines.push(s);
    },
  };
  try {
    expect(await foreground(["runner"], io)).toBe(1);
    expect(lines.at(-1)).toContain("Missing model");
    expect(
      await foreground(["runner", "--live"], {
        ...io,
        apiKey: "never-show-me",
      }),
    ).toBe(1);
    expect(readdirSync(root)).toBeEmpty();
    const done = foreground(["runner"], { ...io, apiKey: "never-show-me" });
    await ready.promise;
    expect(lines.at(-1)).toContain(String(process.pid));
    expect(
      await foreground(["runner"], { ...io, apiKey: "never-show-me" }),
    ).toBe(1);
    expect(lines.at(-1)).toContain("already in use");
    expect(lines.join("")).not.toContain("never-show-me");
    controller.abort();
    expect(await done).toBe(0);
    expect(existsSync(join(root, "runner.json"))).toBeFalse();
  } finally {
    controller.abort();
    rmSync(root, { recursive: true, force: true });
  }
});
