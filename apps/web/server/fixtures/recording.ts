import { readFileSync } from "node:fs";
import { join } from "node:path";
import { timeline } from "../../../../packages/contracts/src/timeline";

const file = join(import.meta.dir, "../../../../examples/draft/events.jsonl");

export const recording = readFileSync(file, "utf8")
  .trimEnd()
  .split("\n")
  .map((line) => timeline.parse(JSON.parse(line)));
export const shiftId = recording[0].shiftId;
