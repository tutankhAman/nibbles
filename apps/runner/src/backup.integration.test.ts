import { test, expect } from "bun:test";
import { mkdtempSync, rmSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { trialPlan } from "../../../packages/contracts/src";
import { openVault, restoreBackup } from "../../../packages/storage/src/vault";
import { Queue } from "../../../packages/storage/src/shifts/queue";
import { Engine, type Machine } from "./engine";
import { migrations } from "./scope";

test.each(["before-backup", "after-backup"] as const)(
  "restart finishes the pending backup after failure %s",
  async (point) => {
    const home = mkdtempSync(join(import.meta.dir, ".pending-"));
    const root = join(home, "state");
    let preflights = 0;
    const runtime: Machine = {
      async reap() {
        return 0;
      },
      async prepare() {
        preflights++;
        throw Error("stopped during preflight");
      },
      async save() {
        throw Error("not expected");
      },
    };
    const v = openVault(root, migrations, {
      boundary(at) {
        if (at === point) throw Error("simulated disk failure");
      },
    });
    const first = new Engine(v, runtime);
    let id: string;
    try {
      await first.boot();
      id = first.start("s", trialPlan("isLeapYear")).shiftId;
      await first.idle();
      expect(first.queue.get(id).state).toBe("failed");
      expect(first.ready).toBeFalse();
    } finally {
      await first.close();
      v.close();
    }
    try {
      for (let i = 0; i < 2; i++) {
        const next = openVault(root, migrations);
        const e = new Engine(next, runtime);
        try {
          await e.boot();
          expect(e.ready).toBeTrue();
          expect(e.queue.active()).toBeNull();
          expect(e.queue.get(id).state).toBe("failed");
        } finally {
          await e.close();
          next.close();
        }
        const dir = join(root, "backups");
        const names = readdirSync(dir).filter((n) => !n.startsWith("."));
        expect(names).toHaveLength(point === "before-backup" ? 1 : 2);
        const dest = join(home, "copy-" + i);
        restoreBackup(join(dir, names[0]), dest);
        const copy = openVault(dest, migrations);
        try {
          expect(new Queue(copy.db).get(id).reason).toBe("preflight");
        } finally {
          copy.close();
        }
      }
      expect(preflights).toBe(1);
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  },
);
