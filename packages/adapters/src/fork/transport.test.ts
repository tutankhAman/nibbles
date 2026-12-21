import { expect, mock, test } from "bun:test";
import type { Command } from "../host";
import { publication } from "./identity";
import { digest, target } from "../../../contracts/src";
import { forkApi } from "./transport";

const id = publication([digest("mutation")], target.baseSha);
const draft = {
  branch: id.branch,
  title: "Test the upper bound in isWithinInterval",
  body: id.marker + "\n\nEvidence",
};
const ok = {
  code: 0,
  stderr: "",
  stdout: 'HTTP/2.0 200 OK\nDate: Mon\r\n\r\n{"n":5}',
};
const denied = {
  code: 1,
  stdout: "HTTP/2.0 401 Unauthorized\n\nprivate",
  stderr: "private",
};
const failure = { ...denied, stdout: "HTTP/2.0 502 Bad Gateway\n\nprivate" };
function init() {
  const exec = mock(async (_cmd: Command) => ok);
  const sleep = mock(async (_ms: number) => {});
  const transport = mock(async (_url: string, _opt: RequestInit) =>
    Response.json({ p: 1 }),
  );
  const controller = new AbortController();
  const api = forkApi("/test/vault", controller.signal, {
    exec,
    sleep,
    transport,
  });
  return { exec, api, sleep, transport, controller };
}

test("read the selected fork via noninteractive gh with no application credentials", async () => {
  const { exec, api } = init();
  for (const path of [
    "",
    "branches/main",
    "branches/main/protection",
    "pulls/123",
    "actions/runs?event=pull_request&branch=nibbles%2F" +
      id.key +
      "&per_page=100",
    "commits/" + "a".repeat(40) + "/check-runs?filter=all&per_page=100",
  ]) {
    expect(await api.github(path)).toEqual({ n: 5 });
    const cmd = exec.mock.calls.at(-1)![0];
    expect(cmd.argv[0]).toBe("gh");
    expect(cmd.argv).toContain("github.com");
    expect(cmd.argv).toContain("GET");
    expect(cmd.argv).toContain(
      "repos/tutankhAman/date-fns" + (path ? "/" + path : ""),
    );
    expect(cmd.input).toBeUndefined();
    expect(cmd.env.GH_PROMPT_DISABLED).toBe("1");
    expect(cmd.env.GH_TOKEN).toBeUndefined();
    expect(cmd.env.OMEGA_MODEL_API_KEY).toBeUndefined();
    expect(cmd.cwd).toBe("/test/vault");
    expect(cmd.timeoutMs).toBeLessThanOrEqual(15000);
  }
  expect(await api.viewer()).toEqual({ n: 5 });
  expect(exec.mock.calls.at(-1)![0].argv).toContain("user");
});

test("reject redirects, path substitution, credential scopes and undocumented endpoints locally", async () => {
  const { exec, transport, api } = init();
  for (const path of [
    "--input",
    "https://evil",
    "//user",
    "pulls/../../user",
    "pulls/%2e%2e/user",
    "pulls/{branch}",
    "actions/secrets",
    "anything#fragment",
    "pulls/\n",
    "pulls/1?x= @file",
  ]) {
    await expect(api.github(path)).rejects.toThrow("Unsupported");
    await expect(api.sonar(path)).rejects.toThrow("Unsupported");
  }
  expect(exec).not.toHaveBeenCalled();
  expect(transport).not.toHaveBeenCalled();
});

test("two transient read retries, then open a circuit for the next read", async () => {
  const { exec, sleep, api } = init();
  exec.mockResolvedValue(failure);
  await expect(api.github("pulls/1")).rejects.toThrow(/^Remote unavailable$/);
  await expect(api.github("pulls/2")).rejects.toThrow(/^Remote unavailable$/);
  expect(exec).toHaveBeenCalledTimes(3);
  expect(sleep).toHaveBeenCalledTimes(2);
  expect(sleep.mock.calls[0][0]).toBeLessThan(sleep.mock.calls[1][0]);
});

test("transient reads retry. denied, malformed and rate-limited responses stop", async () => {
  const { exec, sleep, api } = init();
  exec.mockResolvedValueOnce(failure);
  expect(await api.github("branches/main")).toEqual({ n: 5 });
  expect(sleep).toHaveBeenCalledTimes(1);
  for (const err of [
    denied,
    { ...ok, stdout: "HTTP/2.0 200 OK\n\nprivate" },
    { ...ok, stdout: "HTTP/2.0 302 Redirect\n\n{}" },
    { ...ok, stdout: "bad" },
  ]) {
    const ctx = init();
    ctx.exec.mockResolvedValue(err);
    await expect(ctx.api.github("pulls/1")).rejects.toThrow(
      /^Remote unavailable$/,
    );
    expect(ctx.exec).toHaveBeenCalledTimes(1);
  }
  const limited = init();
  limited.exec.mockResolvedValueOnce({
    ...denied,
    stdout: "HTTP/2.0 403 Too fast\nRetry-After: 90\n\nprivate",
  });
  await expect(limited.api.viewer()).rejects.toThrow(/^Remote unavailable$/);
  await expect(limited.api.github("branches/main")).rejects.toThrow(
    /^Remote unavailable$/,
  );
  expect(limited.exec).toHaveBeenCalledTimes(1);
});

test("only the pinned fork accepts a draft from its reserved namespace. never retry lost writes", async () => {
  const { exec, api, sleep } = init();
  exec.mockResolvedValueOnce({
    ...ok,
    stdout: 'HTTP/2.0 201 Created\n\n{"number":3}',
  });
  expect(await api.create(draft)).toEqual({ number: 3 });
  const { argv, input } = exec.mock.calls[0][0];
  expect(argv).toContain("repos/tutankhAman/date-fns/pulls");
  expect(argv).toContain("POST");
  expect(argv).toContain("--input");
  expect(argv.join(" ")).not.toContain(draft.title);
  expect(JSON.parse(input!)).toEqual({
    head: draft.branch,
    base: target.branch,
    title: draft.title,
    body: draft.body,
    draft: true,
    maintainer_can_modify: false,
  });
  for (const change of [
    { branch: "main" },
    { branch: "nibbles/other" },
    { body: "missing marker" },
    { title: "" },
    { body: id.marker + "\n" + id.marker },
    { body: id.marker + "\n" + "x".repeat(66000) },
  ])
    await expect(api.create({ ...draft, ...change })).rejects.toThrow(
      "Unsupported",
    );
  expect(exec).toHaveBeenCalledTimes(1);
  exec.mockRejectedValueOnce(Error("private"));
  await expect(api.create(draft)).rejects.toThrow(/^Remote unavailable$/);
  expect(exec).toHaveBeenCalledTimes(2);
  expect(sleep).not.toHaveBeenCalled();
});

test("Sonar reads have bounded public access and independent backoff", async () => {
  const { api, transport, exec, sleep } = init();
  const suffix = "project_pull_requests/list?project=" + target.sonarProject;
  transport.mockResolvedValueOnce(new Response("", { status: 503 }));
  expect(await api.sonar(suffix)).toEqual({ p: 1 });
  expect(transport.mock.calls[0][0]).toBe(
    "https://sonarcloud.io/api/" + suffix,
  );
  expect(transport.mock.calls[0][1]).toMatchObject({
    credentials: "omit",
    redirect: "error",
  });
  expect(sleep).toHaveBeenCalledTimes(1);
  transport.mockResolvedValueOnce(
    new Response("", { status: 429, headers: { "Retry-After": "120" } }),
  );
  for (const _i of [1, 2])
    await expect(api.sonar(suffix)).rejects.toThrow(/^Remote unavailable$/);
  expect(transport).toHaveBeenCalledTimes(3);
  expect(await api.github("pulls/1")).toEqual({ n: 5 });
  expect(exec).toHaveBeenCalledTimes(1);
});
test("cancelled or failed transports never return raw text or issue another write", async () => {
  const { api, controller, exec, transport } = init();
  controller.abort("private");
  await expect(api.github("pulls/1")).rejects.toThrow(/^Remote unavailable$/);
  await expect(
    api.sonar("project_pull_requests/list?project=" + target.sonarProject),
  ).rejects.toThrow(/^Remote unavailable$/);
  await expect(api.create(draft)).rejects.toThrow(/^Remote unavailable$/);
  expect(exec).not.toHaveBeenCalled();
  expect(transport).not.toHaveBeenCalled();
});
