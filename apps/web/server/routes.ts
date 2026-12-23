import { Elysia } from "elysia";
import { RunnerError } from "../../runner/src/rpc/protocol";
import { noQuery, page, proof, shift, write } from "./actions";
import { EventStreams, type EventReader } from "./events";
import { eventCursor } from "./event-wire";
import type { Sessions } from "./session";

export type DashboardBridge = {
  dispatch(
    input: unknown,
    signal: AbortSignal,
    active: () => boolean,
  ): Promise<unknown>;
  reader(shiftId: string): EventReader;
};

export function failure(status: number, error: string) {
  return Response.json({ error }, { status });
}

function conflict(value: unknown) {
  return (
    typeof value === "object" &&
    value !== null &&
    "kind" in value &&
    value.kind === "conflict"
  );
}

const raw = { parse: "none" } as const;

export function createApi(
  sessions: Sessions,
  bridge: DashboardBridge,
  onProbe?: (request: Request) => void,
) {
  const streams = new EventStreams();
  // Eden decodes the response body. A transport Response is not its data type.
  const account = async ({ request }: { request: Request }): Promise<unknown> =>
    (await sessions.route(request)) ?? failure(400, "invalid");

  async function authenticated(
    request: Request,
    run: (active: () => boolean) => Response | Promise<Response>,
  ) {
    try {
      const lease = sessions.authorize(request);
      if (lease instanceof Response) return lease;
      return await run(lease.active);
    } catch (error) {
      return error instanceof RunnerError && error.code === "invalid"
        ? failure(400, "invalid")
        : failure(503, "unavailable");
    }
  }

  function execute(
    request: Request,
    build: (active: () => boolean) => unknown,
    paged = false,
  ): Promise<unknown> {
    return authenticated(request, async (active) => {
      if (!paged) noQuery(request);
      const action = await build(active);
      if (!active()) return failure(401, "unauthorized");
      const result = await bridge.dispatch(action, request.signal, active);
      if (!active()) return failure(401, "unauthorized");
      return Response.json(result, { status: conflict(result) ? 409 : 200 });
    });
  }

  return new Elysia({ strictPath: true })
    .onError(({ code }): unknown =>
      code === "NOT_FOUND"
        ? failure(404, "not_found")
        : failure(503, "unavailable"),
    )
    .post("/v1/pair", account, raw)
    .get("/v1/session", account)
    .post("/v1/logout", account, raw)
    .get("/v1/health", ({ request }) =>
      execute(request, () => ({ op: "health" })),
    )
    .get("/v1/status", ({ request }) =>
      execute(request, () => ({ op: "status" })),
    )
    .get("/v1/shifts", ({ request }) =>
      execute(
        request,
        () => ({ op: "history", ...page(request, "history") }),
        true,
      ),
    )
    .get("/v1/shifts/:id", ({ request, params }) =>
      execute(request, () => ({ op: "status", shiftId: shift(params.id) })),
    )
    .get("/v1/shifts/:id/log", ({ request, params }) =>
      execute(
        request,
        () => ({
          op: "events",
          shiftId: shift(params.id),
          ...page(request, "events"),
        }),
        true,
      ),
    )
    .get("/v1/shifts/:id/events", ({ request, params }) =>
      authenticated(request, (active) => {
        const id = shift(params.id);
        if (eventCursor(request) === undefined) return failure(400, "invalid");
        return streams.response(request, id, bridge.reader(id), active);
      }),
    )
    .get("/v1/shifts/:id/report", ({ request, params }) =>
      execute(request, () => ({ op: "report", shiftId: shift(params.id) })),
    )
    .get("/v1/shifts/:id/findings", ({ request, params }) =>
      execute(
        request,
        () => ({
          op: "findings",
          shiftId: shift(params.id),
          query: page(request, "findings"),
        }),
        true,
      ),
    )
    .get("/v1/shifts/:id/proof/:slot/:mutationId", ({ request, params }) =>
      execute(request, () => proof(params.id, params.slot, params.mutationId)),
    )
    .get("/v1/shifts/:id/markdown", ({ request, params }) =>
      execute(request, () => ({ op: "markdown", shiftId: shift(params.id) })),
    )
    .post(
      "/v1/shifts",
      ({ request }) => execute(request, () => write(request, "start")),
      raw,
    )
    .post(
      "/v1/shifts/:id/commands",
      ({ request, params }) =>
        execute(request, () => write(request, "command", params.id)),
      raw,
    )
    .post(
      "/v1/setup",
      ({ request }) =>
        execute(request, async (active) => {
          const action = await write(request, "setup");
          const type = action.body?.action;
          if (
            (type === "check" ||
              type === "preflight" ||
              type === "onboarding" ||
              type === "discover" ||
              type === "launch" ||
              type === "repositories") &&
            active()
          )
            onProbe?.(request);
          return action;
        }),
      raw,
    );
}

export type DashboardApi = ReturnType<typeof createApi>;
