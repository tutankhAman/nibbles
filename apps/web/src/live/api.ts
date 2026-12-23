import { sameVersion } from "./download";
import type { Report } from "../../../runner/src/report";
import { treaty } from "@elysiajs/eden";
import type { DashboardApi } from "../../server/routes";
import type { Reply, RequestData } from "../../../runner/src/rpc/protocol";
import type { FindingsQuery } from "../../../runner/src/report";
import type { ConnectApi } from "../connect/api";

type Result<Op extends RequestData["op"]> = Reply<
  Extract<RequestData, { op: Op }>
>;

async function read<T>(
  call: PromiseLike<{ status: number; data: unknown; error: unknown }>,
  allowConflict = false,
): Promise<T> {
  const { status, data, error } = await call;
  if (status === 200) return data as T;
  if (
    allowConflict &&
    status === 409 &&
    typeof error === "object" &&
    error !== null &&
    "value" in error
  ) {
    return error.value as T;
  }
  throw new Error(`Dashboard request failed (${status})`);
}

export function dashboardApi(
  origin: string,
  session: { fetch(path: string, init: RequestInit): Promise<Response> },
) {
  const expectedOrigin = new URL(origin).origin;
  const api = treaty<DashboardApi>(origin, {
    parseDate: false,
    fetcher: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input, origin);
      if (url.origin !== expectedOrigin)
        throw new Error("Unexpected dashboard origin");
      return session.fetch(url.pathname + url.search, init ?? {});
    }) as typeof fetch,
  }).v1;

  const connect: ConnectApi = {
    onboarding(command, signal) {
      return read(
        api.setup.post(
          { action: "onboarding", ...command },
          { fetch: { signal } },
        ),
      );
    },
    project(request, signal) {
      return read(api.setup.post(request, { fetch: { signal } }));
    },
    load(signal) {
      return read(api.setup.post({ action: "load" }, { fetch: { signal } }));
    },
    account(signal) {
      return read(api.setup.post({ action: "account" }, { fetch: { signal } }));
    },
    save(draft, signal) {
      return read(
        api.setup.post({ action: "save", draft }, { fetch: { signal } }),
      );
    },
    check(id, draft, signal) {
      return read(
        api.setup.post({ action: "check", id, draft }, { fetch: { signal } }),
      );
    },
    preflight(settings, signal) {
      return read(
        api.setup.post(
          { action: "preflight", settings },
          { fetch: { signal } },
        ),
      );
    },
    start(settings, key, signal) {
      return read(
        api.shifts.post({ settings, key }, { fetch: { signal } }),
        true,
      );
    },
  };

  return {
    connect,
    health(signal: AbortSignal) {
      return read<Result<"health">>(api.health.get({ fetch: { signal } }));
    },
    status(id: string | undefined, signal: AbortSignal) {
      return read<Result<"status">>(
        id === undefined
          ? api.status.get({ fetch: { signal } })
          : api.shifts({ id }).get({ fetch: { signal } }),
      );
    },
    history(offset: number, limit: number, signal: AbortSignal) {
      return read<Result<"history">>(
        api.shifts.get({ query: { offset, limit }, fetch: { signal } }),
      );
    },
    report(id: string, signal: AbortSignal) {
      return read<Result<"report">>(
        api.shifts({ id }).report.get({ fetch: { signal } }),
      );
    },
    events(id: string, after: number, limit: number, signal: AbortSignal) {
      return read<Result<"events">>(
        api
          .shifts({ id })
          .log.get({ query: { after, limit }, fetch: { signal } }),
      );
    },
    findings(id: string, query: FindingsQuery, signal: AbortSignal) {
      return read<Result<"findings">>(
        api.shifts({ id }).findings.get({ query, fetch: { signal } }),
      );
    },
    proof(id: string, slot: number, mutationId: string, signal: AbortSignal) {
      return read<Result<"proof">>(
        api
          .shifts({ id })
          .proof({ slot })({ mutationId })
          .get({ fetch: { signal } }),
      );
    },
    async markdown(
      displayed: Pick<Report, "shiftId" | "revision" | "cursor">,
      signal: AbortSignal,
    ) {
      const response = await read<typeof displayed & { text: string }>(
        api
          .shifts({ id: displayed.shiftId })
          .markdown.get({ fetch: { signal } }),
      );
      if (
        !sameVersion(response, displayed) ||
        typeof response.text !== "string"
      ) {
        throw new Error("Invalid or outdated report export.");
      }
      return response.text;
    },
    control(
      id: string,
      op: "pause" | "resume" | "end",
      revision: number,
      key: string,
      signal: AbortSignal,
    ) {
      return read<Result<"start">>(
        api
          .shifts({ id })
          .commands.post({ op, key, revision }, { fetch: { signal } }),
        true,
      );
    },
  };
}

export type Dashboard = ReturnType<typeof dashboardApi>;
