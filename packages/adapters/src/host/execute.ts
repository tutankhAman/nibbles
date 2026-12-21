import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

export type Command = {
  argv: string[];
  cwd: string;
  env: Record<string, string>;
  input?: string;
  timeoutMs: number;
  signal?: AbortSignal;
  maxBytes?: number;
};
export type Result = { stdout: string; stderr: string; code: number };
export type Execute = (c: Command) => Promise<Result>;

export function minimalEnv(): Record<string, string> {
  const { PATH = "", HOME = "", LANG = "", TMPDIR = "" } = process.env;
  return { PATH, HOME, LANG, TMPDIR };
}

export const execute: Execute = async ({
  argv,
  cwd,
  env,
  input,
  signal,
  timeoutMs,
  maxBytes = 2 * 1024 * 1024,
}) => {
  if (signal?.aborted) throw new Error("Command aborted");
  if (
    !Number.isSafeInteger(maxBytes) ||
    maxBytes < 0 ||
    !Number.isFinite(timeoutMs) ||
    timeoutMs <= 0 ||
    timeoutMs > 2_147_483_647
  )
    throw new Error("Invalid command limits");
  let child: ChildProcessWithoutNullStreams;
  try {
    child = spawn(argv[0], argv.slice(1), { cwd, env, detached: true });
  } catch {
    throw new Error("Command failed");
  }
  return new Promise<Result>((resolve, reject) => {
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let finished = false;
    const abort = () => stop("Command aborted");
    const timer = setTimeout(() => stop("Command timed out"), timeoutMs);
    signal?.addEventListener("abort", abort);

    function finish() {
      finished = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }

    function stop(message: string) {
      if (finished) return;
      finish();
      if (child.pid) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          // The group may already have exited while output was buffered.
        }
      }
      reject(new Error(message));
    }

    function collect(target: Buffer[], chunk: Buffer) {
      if (finished) return;
      maxBytes -= chunk.byteLength;
      if (maxBytes < 0) return stop("Command output limit exceeded");
      target.push(chunk);
    }

    child.on("error", () => stop("Command failed"));
    child.stdout.on("data", (chunk) => collect(stdout, chunk));
    child.stderr.on("data", (chunk) => collect(stderr, chunk));
    child.on("close", (code) => {
      if (finished) return;
      finish();
      if (code === null) return reject(new Error("Command failed"));
      resolve({
        stdout: Buffer.concat(stdout).toString(),
        stderr: Buffer.concat(stderr).toString(),
        code,
      });
    });
    child.stdin.on("error", () => {
      /* A child may exit without reading stdin. */
    });
    child.stdin.end(input);
  });
};
