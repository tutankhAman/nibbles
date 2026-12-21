import { expect, mock, test } from "bun:test";
import { digest } from "../../../contracts/src";
import { dockerDaemon } from "./daemon";
import { minimalEnv, type Command } from "./execute";

const endpoint = "unix:///Users/demo/.docker/run/docker.sock";
const id = "4443116c-da54-4a85-904e-078b868c2131";
const base = { cwd: "/cache", env: minimalEnv(), timeoutMs: 500, maxBytes: 32 };
const success = (stdout: string) => ({ code: 0, stdout, stderr: "" });

function fixture() {
  const server = { endpoint, id };
  const exec = mock(async ({ argv }: Command) => {
    if (argv[1] === "context") return success(server.endpoint + "\n");
    if (argv.includes("info")) return success(server.id + "\r\n");
    return success("done");
  });
  return { exec, server };
}

test("preflight pins the active local endpoint for all Docker commands, leaving Git alone", async () => {
  const { exec, server } = fixture();
  const controller = new AbortController();
  const daemon = await dockerDaemon(base.cwd, exec, controller.signal);
  expect(daemon.id).toBe(digest(id));
  const probe = {
    ...base,
    maxBytes: 4096,
    timeoutMs: 5000,
    signal: controller.signal,
  };
  expect(exec.mock.calls[0][0]).toEqual({
    ...probe,
    argv: [
      "docker",
      "context",
      "inspect",
      "--format",
      "{{.Endpoints.docker.Host}}",
    ],
  });
  expect(exec.mock.calls[1][0]).toEqual({
    ...probe,
    argv: ["docker", "--host", endpoint, "info", "--format", "{{.ID}}"],
  });
  server.endpoint = "unix:///var/run/docker.sock";
  controller.abort(); // A cleanup command carries its own deadline.
  for (const args of [
    ["container", "ls"],
    ["run", "--rm", "image"],
    ["rm", "-f", "container"],
  ]) {
    const command = {
      ...base,
      argv: ["docker", ...args],
      input: "request",
      signal: new AbortController().signal,
    };
    expect(await daemon.exec(command)).toEqual(success("done"));
    expect(exec.mock.calls.at(-1)?.[0]).toEqual({
      ...command,
      argv: ["docker", "--host", endpoint, ...args],
    });
  }
  const git = { ...base, argv: ["git", "version"] };
  await daemon.exec(git);
  expect(exec.mock.calls.at(-1)?.[0]).toBe(git);
});

test("a replacement daemon at the pinned socket cannot launch or remove a worker", async () => {
  const { exec, server } = fixture();
  const daemon = await dockerDaemon(base.cwd, exec);
  server.id = "4cc14871-d323-414f-9456-feaf550cdc0b";
  await expect(daemon.verify()).rejects.toThrow(
    "Original Docker daemon required",
  );
  for (const action of ["run", "rm"]) {
    await expect(
      daemon.exec({ ...base, argv: ["docker", action] }),
    ).rejects.toThrow("Original Docker daemon required");
    expect(exec.mock.calls.some(([{ argv }]) => argv.includes(action))).toBe(
      false,
    );
  }
});

test("local Linux and legacy Docker IDs can bind", async () => {
  const { exec, server } = fixture();
  server.endpoint = "unix:///var/run/docker.sock";
  server.id = "ABCD:EFGH:IJKL:MNOP:QRST:UVWX:YZ23:ABCD:EFGH:IJKL:MNOP:QRST";
  const daemon = await dockerDaemon(base.cwd, exec);
  await daemon.verify();
  expect(daemon.id).toBe(digest(server.id));
});

test.each([
  "",
  "tcp://server:2375",
  "ssh://secret@host",
  "unix://host/tmp/file",
  "unix:///",
  "unix:///tmp/../other",
  "unix:///tmp/docker.sock?secret",
  "unix:///tmp/a\nunix:///tmp/b",
])("invalid endpoint %j stops before an identity probe", async (invalid) => {
  const { exec, server } = fixture();
  server.endpoint = invalid;
  await expect(dockerDaemon(base.cwd, exec)).rejects.toThrow(
    /^Local Docker socket required$/,
  );
  expect(exec).toHaveBeenCalledTimes(1);
});

test.each(["", "<no value>", "unknown", id + "\n" + id, "x".repeat(129)])(
  "malformed daemon IDs fail closed",
  async (value) => {
    const { exec, server } = fixture();
    server.id = value;
    await expect(dockerDaemon(base.cwd, exec)).rejects.toThrow(
      /^Docker daemon unavailable$/,
    );
  },
);

test("context and info diagnostics never escape preflight", async () => {
  const { exec } = fixture();
  exec.mockRejectedValueOnce(Error("secret"));
  await expect(dockerDaemon(base.cwd, exec)).rejects.toThrow(
    /^Docker daemon unavailable$/,
  );
  exec
    .mockResolvedValueOnce(success(endpoint))
    .mockResolvedValueOnce({ code: 1, stdout: id, stderr: "secret" });
  await expect(dockerDaemon(base.cwd, exec)).rejects.toThrow(
    /^Docker daemon unavailable$/,
  );
});

test("cancellation wins even when a probe succeeds, and no later command starts", async () => {
  const { exec } = fixture();
  const controller = new AbortController();
  exec.mockImplementationOnce(async () => {
    controller.abort(Error("cancelled"));
    return success(endpoint);
  });
  await expect(dockerDaemon(base.cwd, exec, controller.signal)).rejects.toThrow(
    "cancelled",
  );
  await expect(dockerDaemon(base.cwd, exec, controller.signal)).rejects.toThrow(
    "cancelled",
  );
  expect(exec).toHaveBeenCalledTimes(1);
});
