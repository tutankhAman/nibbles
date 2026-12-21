import { digest } from "../../../contracts/src";
import { execute, minimalEnv, type Execute } from "./execute";
import { isMountPath } from "./mount";

export async function dockerDaemon(
  cwd: string,
  exec: Execute = execute,
  signal?: AbortSignal,
) {
  async function probe(argv: string[], stop?: AbortSignal) {
    stop?.throwIfAborted();
    try {
      const result = await exec({
        argv,
        cwd,
        signal: stop,
        env: minimalEnv(),
        maxBytes: 4096,
        timeoutMs: 5000,
      });
      stop?.throwIfAborted();
      if (result.code === 0) return result.stdout.replace(/\r?\n$/, "");
    } catch {
      stop?.throwIfAborted();
    }
    throw Error("Docker daemon unavailable");
  }

  const endpoint = await probe(
    ["docker", "context", "inspect", "--format", "{{.Endpoints.docker.Host}}"],
    signal,
  );
  const socket = endpoint.slice("unix://".length);
  if (
    !endpoint.startsWith("unix:///") ||
    !isMountPath(socket) ||
    socket === "/" ||
    /[?#]/.test(socket)
  )
    throw Error("Local Docker socket required");

  const pinned = ["docker", "--host", endpoint];
  async function identity(stop?: AbortSignal) {
    const value = await probe([...pinned, "info", "--format", "{{.ID}}"], stop);
    if (!/^[a-zA-Z0-9:-]{16,128}$/.test(value))
      throw Error("Docker daemon unavailable");
    return digest(value);
  }
  const id = await identity(signal);
  async function verify(stop?: AbortSignal) {
    if (id !== (await identity(stop)))
      throw Error("Original Docker daemon required");
  }

  const run: Execute = async (command) => {
    const [program, ...args] = command.argv;
    if (program !== "docker") return exec(command);
    // The same socket can point to a new daemon after a restart.
    if (args[0] === "run" || args[0] === "rm") await verify(command.signal);
    return exec({ ...command, argv: [...pinned, ...args] });
  };
  return { id, exec: run, verify };
}
