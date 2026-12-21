import { test, expect } from "bun:test";
import { serial } from "./queue";

test("a slower save cannot overwrite the next draft", async () => {
  const first = Promise.withResolvers<void>();
  const calls: number[] = [];
  const queue = serial(async (n: number) => {
    calls.push(n);
    if (n === 1) await first.promise;
    return n;
  });
  const one = queue(1);
  const two = queue(2);
  await Promise.resolve();
  expect(calls).toEqual([1]);
  first.resolve();
  expect(await one).toBe(1);
  expect(await two).toBe(2);
  expect(calls).toEqual([1, 2]);
});

test("one rejected write does not poison the next queued save", async () => {
  const save = serial(async (value: string) => {
    if (!value) throw new Error("missing");
    return value;
  });
  const failed = save("");
  const next = save("retry");
  await expect(failed).rejects.toThrow("missing");
  expect(await next).toBe("retry");
});
