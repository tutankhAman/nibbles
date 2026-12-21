import { eventSchema } from "../../../packages/contracts/src";
import { publicError, RunnerError } from "../../runner/src/rpc/protocol";

export type ShiftIo = {
  out(line: string): void;
  progress(line: string): void;
  signal?: AbortSignal;
};

export function parseShiftArgs(
  args: readonly string[],
  command: "logs" | "report",
): { shiftId: string; rest: string[]; json: boolean } {
  const argv = args.filter((arg) => arg !== "--json");
  const [name, shiftId, ...rest] = argv;

  if (
    args.length - argv.length > 1 ||
    name !== command ||
    !eventSchema.shape.shiftId.safeParse(shiftId).success
  )
    throw new RunnerError("invalid");

  return { shiftId, rest, json: argv.length !== args.length };
}

export async function abortable<T>(
  signal: AbortSignal,
  operation: () => Promise<T>,
): Promise<T> {
  signal.throwIfAborted();

  let onAbort: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    onAbort = () => reject(new RunnerError("failed"));
    signal.addEventListener("abort", onAbort, { once: true });
  });

  try {
    const pending = Promise.resolve().then(() => {
      signal.throwIfAborted();
      return operation();
    });
    const result = await Promise.race([pending, cancelled]);
    signal.throwIfAborted();
    return result;
  } finally {
    signal.removeEventListener("abort", onAbort!);
  }
}

export function failure(io: ShiftIo, error: unknown, json: boolean): 1 {
  const message = io.signal?.aborted
    ? "Operation aborted"
    : publicError(error).message;

  if (json) io.out(JSON.stringify({ error: message }));
  else io.progress(`Nibbles · ${message}`);
  return 1;
}
