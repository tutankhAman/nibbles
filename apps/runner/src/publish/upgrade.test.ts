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

test.each([11, 12])(
  "an abandoned preflight from v%i is recoverable without altering its evidence",
  (version) => {
    const root = mkdtempSync(join(import.meta.dir, ".upgrade-"));
    const plan = {
      ...trialPlan("isLeapYear"),
      mode: "shift",
      output: "draft",
      prLimit: 1,
    };
    const change = {
      key: "a".repeat(64),
      round: 0,
      head: "b".repeat(40),
      parent: plan.target.baseSha,
      changeRef: "c".repeat(64),
      studyRef: "d".repeat(64),
    };
    try {
      const old = openVault(root, migrations.slice(0, version));
      const q = new Queue(old.db);
      const { shiftId } = q.start("old", plan, 10, true);
      const lease = q.move(shiftId, "prepared", 11);
      const book = new Publications(q);
      const pinned = book.pin(lease, change, 12);
      const original =
        version === 11
          ? book.mark(lease, pinned, 13, { state: "blocked" })
          : pinned;
      q.act("end", shiftId, "end", lease.revision, 14);
      q.move(shiftId, "finish", 15);
      const events = q.events(shiftId);
      old.close();
      const next = openVault(root, migrations);
      try {
        const updated = new Queue(next.db);
        const fresh = new Publications(updated);
        const retry = updated.start("new", plan, 20, true);
        const active = updated.move(retry.shiftId, "prepared", 21);
        expect(fresh.pin(active, change, 22).state).toBe("prepared");
        expect(fresh.entries(shiftId)).toEqual([original]);
        expect(updated.events(shiftId)).toEqual(events);
      } finally {
        next.close();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
