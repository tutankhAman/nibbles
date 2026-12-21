import { z } from "zod";
import { target } from "../../../contracts/src";
import { execute, minimalEnv, type Execute, type Result } from "../host";
import { get, type Transport } from "../signals";
import { branchSchema } from "./identity";

const repo = "repos/" + target.owner + "/" + target.repo;
const responseMax = 4 * 1024 * 1024;
const draftSchema = z
  .strictObject({
    branch: branchSchema,
    title: z
      .string()
      .min(1)
      .max(120)
      .regex(/^[a-zA-Z0-9 .,'()_-]+$/),
    body: z.string().max(60000),
  })
  .refine(({ branch, body }) => {
    const marker = "<!-- nibbles:" + branch.slice(8) + " -->";
    return (
      body.split("\n").includes(marker) &&
      body.split("<!-- nibbles:").length === 2
    );
  });
export type Draft = z.infer<typeof draftSchema>;
export type Reader = (suffix: string) => Promise<unknown>;
export type ForkApi = ReturnType<typeof forkApi>;

const githubRoutes = [
  /^$/,
  /^branches\/main(?:\/protection)?$/,
  /^pulls\/[1-9]\d*(?:\/files\?per_page=100)?$/,
  /^pulls\?state=all&head=tutankhAman%3Anibbles%2F[a-f0-9]{64}&per_page=100$/,
  /^git\/matching-refs\/heads\/nibbles\/[a-f0-9]{64}$/,
  /^actions\/runs\?event=pull_request&branch=nibbles%2F[a-f0-9]{64}&per_page=100$/,
  /^actions\/runs\/\d+\/attempts\/\d+\/jobs\?per_page=100$/,
  /^commits\/[a-f0-9]{40}(?:\/check-runs\?filter=all&per_page=100|\/pulls\?per_page=100)?$/,
];
const sonarRoutes = [
  /^project_pull_requests\/list\?project=tutankhAman_date-fns$/,
  /^issues\/search\?componentKeys=tutankhAman_date-fns&pullRequest=[1-9]\d*&resolved=false&ps=100$/,
];
function allow(path: string, routes: RegExp[]) {
  if (path.length > 300 || !routes.some((route) => route.test(path)))
    throw Error("Unsupported request");
}

function unavailable(): never {
  throw Error("Remote unavailable");
}

type Options = {
  exec?: Execute;
  transport?: Transport;
  sleep?: (ms: number) => Promise<void>;
};
class Backoff {
  private until = 0;
  constructor(
    private signal: AbortSignal | undefined,
    private sleep: (ms: number) => Promise<void>,
  ) {}
  async perform(
    task: () => Promise<unknown>,
    writing = false,
  ): Promise<unknown> {
    for (let i = 0; ; i++) {
      if (this.signal?.aborted || Date.now() < this.until) unavailable();
      try {
        const value = await task();
        this.signal?.throwIfAborted();
        return value;
      } catch (error) {
        if (writing || !(error instanceof Transient) || this.signal?.aborted)
          unavailable();
        if (i >= 2) {
          this.until = Date.now() + 30000;
          unavailable();
        }
        await this.sleep(150 * 2 ** i + Math.random() * 100);
      }
    }
  }
  check(status: number, retry: string | null, reset: string | null) {
    if (retry || status === 429 || (status === 403 && reset)) {
      const delay =
        Number(retry) * 1000 ||
        Date.parse(retry ?? "") - Date.now() ||
        Number(reset) * 1000 - Date.now();
      this.until =
        Date.now() + Math.max(60000, Number.isFinite(delay) ? delay : 0);
      unavailable();
    }
    if (status >= 500) throw new Transient();
  }
}
class Transient extends Error {}

function decode(result: Result, backoff: Backoff, post: boolean): unknown {
  const split = /\r?\n\r?\n/.exec(result.stdout);
  if (!split) unavailable();
  const headers = result.stdout.slice(0, split.index);
  const status = Number(/^HTTP\/[\d.]+ (\d{3})\b/.exec(headers)?.[1]);
  const value = (key: string) =>
    headers
      .split(/\r?\n/)
      .find((h) => h.toLowerCase().startsWith(key + ":"))
      ?.split(": ")
      .slice(1)
      .join(": ") || null;
  backoff.check(status, value("retry-after"), value("x-ratelimit-reset"));
  if (result.code !== 0 || status !== (post ? 201 : 200)) unavailable();
  return JSON.parse(result.stdout.slice(split.index + split[0].length));
}

export function forkEnv() {
  return {
    ...minimalEnv(),
    GH_HOST: "github.com",
    GH_PROMPT_DISABLED: "1",
    GH_NO_UPDATE_NOTIFIER: "1",
    GH_NO_EXTENSION_UPDATE_NOTIFIER: "1",
    NO_COLOR: "1",
  };
}

export function forkApi(
  cwd: string,
  signal?: AbortSignal,
  { exec = execute, transport = fetch, sleep = Bun.sleep }: Options = {},
) {
  const gh = new Backoff(signal, sleep),
    cloud = new Backoff(signal, sleep);
  function request(path: string, body?: Draft) {
    return gh.perform(async () => {
      const argv = [
        "gh",
        "api",
        "--hostname",
        "github.com",
        "--method",
        body ? "POST" : "GET",
        "--include",
        path,
      ];
      if (body) argv.push("--input", "-");
      const input = body
        ? JSON.stringify({
            title: body.title,
            body: body.body,
            head: body.branch,
            base: target.branch,
            draft: true,
            maintainer_can_modify: false,
          })
        : undefined;
      const result = await exec({
        argv,
        cwd,
        env: forkEnv(),
        input,
        signal,
        timeoutMs: 15000,
        maxBytes: responseMax,
      }).catch(() => {
        throw new Transient();
      });
      return decode(result, gh, !!body);
    }, !!body);
  }
  const read: Transport = async (url, options) => {
    const response = await transport(url, options).catch(() => {
      throw new Transient();
    });
    try {
      cloud.check(response.status, response.headers.get("Retry-After"), null);
    } catch (error) {
      void response.body?.cancel().catch(() => {});
      throw error;
    }
    return response;
  };
  return {
    viewer: () => request("user"),
    async github(path: string) {
      allow(path, githubRoutes);
      return request(path ? repo + "/" + path : repo);
    },
    async sonar(path: string) {
      allow(path, sonarRoutes);
      return cloud.perform(() => get(path, signal, read, responseMax));
    },
    async create(input: Draft) {
      const parsed = draftSchema.safeParse(input);
      if (!parsed.success) throw Error("Unsupported draft");
      return request(repo + "/pulls", parsed.data);
    },
  };
}
