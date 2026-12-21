import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { openVault } from "../../../../packages/storage/src/vault";
import { Publications } from "../../../../packages/storage/src/shifts/publications";
import { Queue } from "../../../../packages/storage/src/shifts/queue";
import { trialPlan } from "../../../../packages/contracts/src";
import { migrations } from "../scope";

test("install the publication journal without changing an existing local-only shift", () => {
  const root = mkdtempSync(join(import.meta.dir, ".upgrade-"));
  try {
    const old = openVault(root, migrations.slice(0, 10));
    const queue = new Queue(old.db);
    const { shiftId } = queue.start("x", trialPlan("isLeapYear"), 1);
    const before = queue.status();
    expect(() => new Publications(queue).entries(shiftId)).toThrow();
    old.close();
    const v = openVault(root, migrations);
    try {
      const next = new Queue(v.db);
      expect(next.status()).toEqual(before);
      expect(new Publications(next).entries(shiftId)).toEqual([]);
    } finally {
      v.close();
    }
  } finally {
    rmSync(root, { recursive: true });
  }
});
