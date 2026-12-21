import { markdown, reportSchema, textReport } from "../../runner/src/report";
import { RunnerError } from "../../runner/src/rpc/protocol";
import { abortable, failure, parseShiftArgs, type ShiftIo } from "./read-shift";

export async function displayReport(
  args: readonly string[],
  io: ShiftIo,
  read: (shiftId: string, signal: AbortSignal) => Promise<unknown>,
): Promise<number> {
  try {
    const { shiftId, rest, json } = parseShiftArgs(args, "report");
    const md = rest.length === 1 && rest[0] === "--markdown";

    if (rest.length && (!md || json)) throw new RunnerError("invalid");

    const signal = io.signal ?? new AbortController().signal;
    const raw = await abortable(signal, () => read(shiftId, signal));
    const report = reportSchema.parse(raw);

    if (report.shiftId !== shiftId) throw new RunnerError("failed");

    signal.throwIfAborted();
    if (json) io.out(JSON.stringify(report));
    else {
      const rendered = md ? markdown(report) : textReport(report);
      for (const line of rendered.replace(/\n$/, "").split("\n")) {
        signal.throwIfAborted();
        io.out(line);
      }
    }

    return 0;
  } catch (error) {
    return failure(io, error, args.includes("--json"));
  }
}
