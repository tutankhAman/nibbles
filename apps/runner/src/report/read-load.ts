import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseJson } from "../rpc/protocol";
import { forecast } from "./forecast";

function read(path: string, max: number) {
  const st = lstatSync(path);
  if (!st.isFile() || st.size === 0 || st.size > max)
    throw Error("Unexpected load file");
  return new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(path));
}
function* lines(text: string) {
  if (!text.endsWith("\n")) throw Error("Truncated timeline");
  for (const row of text.slice(0, -1).split("\n")) {
    if (row.length > 16384) throw Error("Invalid event length");
    const event = parseJson(row);
    if (JSON.stringify(event) !== row) throw Error("Noncanonical export");
    yield event;
  }
}
export function readLoad(folder: string, seconds: number) {
  const status = parseJson(read(join(folder, "status.json"), 2 * 1024 * 1024));
  const events = read(join(folder, "events.jsonl"), 32 * 1024 * 1024);
  return forecast(status, lines(events), seconds);
}
if (import.meta.main) {
  const [dir, duration, ...extra] = process.argv.slice(2);
  try {
    if (!dir || !/^[1-9]\d{0,4}$/.test(duration ?? "") || extra.length)
      throw Error();
    console.log(JSON.stringify(readLoad(dir, Number(duration)), null, 2));
  } catch {
    console.error(
      "Expected a consistent local rehearsal export and a duration in seconds.",
    );
    process.exitCode = 2;
  }
}
