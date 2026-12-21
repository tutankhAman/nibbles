import { z } from "zod";
import { planSchema, workAt } from "../../../contracts/src";
import { hash } from "../../../contracts/src/identity";
import type { Snapshot } from "./registry";

export const scheduleSql = `
ALTER TABLE shifts ADD COLUMN schedule TEXT CHECK(schedule IS NULL OR json_valid(schedule));
CREATE TRIGGER preserve_schedule BEFORE UPDATE OF schedule ON shifts WHEN OLD.schedule IS NOT NULL
 BEGIN SELECT RAISE(ABORT,'Immutable schedule'); END;
`;

export const scheduleSchema = z.strictObject({
  ref: hash,
  order: planSchema.shape.modules,
});
export type Schedule = z.infer<typeof scheduleSchema>;
type Scheduled = Pick<Snapshot, "plan" | "schedule">;

export function validSchedule({ plan, schedule }: Scheduled) {
  if (!schedule) return true;
  const allowed = new Set(plan.modules);
  return (
    plan.mode === "shift" &&
    allowed.size === schedule.order.length &&
    schedule.order.every((name) => allowed.has(name))
  );
}

export function scheduledWork({ plan, schedule }: Scheduled, slot: number) {
  return workAt(plan, slot, schedule?.order);
}
