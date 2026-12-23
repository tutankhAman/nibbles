import { describe, expect, test } from "bun:test";
import { initialDraft, presetFor } from "../setup/model";
import { dashboardApi } from "./api";

const id = "123e4567-e89b-42d3-a456-426614174000";
const mutationId = "b".repeat(64);
const key = "request-key";
const timestamp = "2026-01-02T03:04:05.000Z";
const shift = `/v1/shifts/${id}`;

function fixture(data: unknown = { timestamp }, status = 200) {
  const s = new AbortController().signal;
  const calls: { path: string; init: RequestInit }[] = [];
  const api = dashboardApi("https://dashboard.invalid", {
    async fetch(path: string, init: RequestInit) {
      calls.push({ path, init });
      return Response.json(data, { status });
    },
  });

  function request(
    path: string,
    query: Record<string, string> = {},
    body?: unknown,
  ) {
    expect(calls).toHaveLength(1);
    const call = calls.shift()!;
    expect(call.path.startsWith("/v1/")).toBe(true);
    const url = new URL(call.path, "https://dashboard.invalid");
    expect(url.pathname).toBe(path);
    expect([...url.searchParams].sort()).toEqual(Object.entries(query).sort());
    expect(url.hash).toBe("");
    expect(call.init.method ?? "GET").toBe(body === undefined ? "GET" : "POST");
    expect(call.init.signal).toBe(s);
    if (body === undefined) {
      expect(call.init.body == null).toBe(true);
    } else {
      expect(new Headers(call.init.headers).get("content-type")).toMatch(
        /^application\/json\b/i,
      );
      expect(JSON.parse(String(call.init.body))).toEqual(body);
    }
  }
  return { api, s, request };
}

describe("dashboardApi", () => {
  test("reads health, current status, shift status and history without parsing ISO dates", async () => {
    const data = { id, timestamp, nested: [{ createdAt: timestamp }] };
    const { api, s, request } = fixture(data);
    expect<unknown>(await api.health(s)).toEqual(data);
    request("/v1/health");
    expect<unknown>(await api.status(undefined, s)).toEqual(data);
    request("/v1/status");
    expect<unknown>(await api.status(id, s)).toEqual(data);
    request(shift);
    expect<unknown>(await api.history(10, 25, s)).toEqual(data);
    request("/v1/shifts", { offset: "10", limit: "25" });
  });

  test("reads reports, event pages and mutation proofs", async () => {
    const { api, s, request } = fixture();
    expect<unknown>(await api.report(id, s)).toEqual({ timestamp });
    request(`${shift}/report`);
    expect<unknown>(await api.events(id, 12, 40, s)).toEqual({ timestamp });
    request(`${shift}/log`, { after: "12", limit: "40" });
    expect<unknown>(await api.proof(id, 3, mutationId, s)).toEqual({
      timestamp,
    });
    request(`${shift}/proof/3/${mutationId}`);
  });

  test("sends finding pagination and only supplied filters", async () => {
    const { api, s, request } = fixture();
    const page = { offset: 0, limit: 20 };
    await api.findings(id, page, s);
    request(`${shift}/findings`, { offset: "0", limit: "20" });
    await api.findings(id, { ...page, metric: "verified" }, s);
    request(`${shift}/findings`, {
      offset: "0",
      limit: "20",
      metric: "verified",
    });
  });

  test("unwraps markdown text", async () => {
    const text = "# Shift report\n";
    const version = { shiftId: id, revision: 3, cursor: 77 };
    const { api, s, request } = fixture({ ...version, text });
    const result: string = await api.markdown(version, s);
    for (const response of [
      { text },
      { ...version, shiftId: `${id}-other`, text },
      { ...version, cursor: 78, text },
      { ...version, revision: 4, text },
      { ...version, text: 42 },
    ]) {
      const invalid = fixture(response);
      await expect(invalid.api.markdown(version, invalid.s)).rejects.toThrow();
    }
    expect(result).toBe(text);
    request(`${shift}/markdown`);
  });

  for (const op of ["pause", "resume", "end"] as const) {
    test(`posts ${op} with revision and idempotency key`, async () => {
      const { api, s, request } = fixture();
      expect<unknown>(await api.control(id, op, 7, key, s)).toEqual({
        timestamp,
      });
      request(`${shift}/commands`, {}, { op, key, revision: 7 });
    });
  }

  test("posts setup actions and starts a shift", async () => {
    const { api, s, request } = fixture();
    const draft = initialDraft;
    const settings = presetFor(draft);
    const setup = "/v1/setup";
    expect<unknown>(await api.connect.load(s)).toEqual({ timestamp });
    request(setup, {}, { action: "load" });
    await api.connect.onboarding!(
      {
        command: "save",
        input: { kind: "openai", model: "test", key: "fixture-secret" },
      },
      s,
    );
    request(
      setup,
      {},
      {
        action: "onboarding",
        command: "save",
        input: { kind: "openai", model: "test", key: "fixture-secret" },
      },
    );
    await api.connect.account(s);
    request(setup, {}, { action: "account" });
    await api.connect.save(draft, s);
    request(setup, {}, { action: "save", draft });
    await api.connect.check("runner", draft, s);
    request(setup, {}, { action: "check", id: "runner", draft });
    await api.connect.preflight(settings, s);
    request(setup, {}, { action: "preflight", settings });
    await api.connect.start(settings, key, s);
    request("/v1/shifts", {}, { key, settings });
  });

  test("returns the actual conflict receipt for mutations", async () => {
    const receipt = {
      kind: "conflict",
      shiftId: id,
      state: "running",
      revision: 8,
    };
    const { api, s, request } = fixture(receipt, 409);
    expect<unknown>(await api.control(id, "pause", 7, key, s)).toEqual(receipt);
    request(`${shift}/commands`, {}, { op: "pause", key, revision: 7 });
    const settings = presetFor(initialDraft);
    expect<unknown>(await api.connect.start(settings, key, s)).toEqual(receipt);
    request("/v1/shifts", {}, { key, settings });
  });

  test("rejects unsuccessful reads and non-conflict mutations without leaking details", async () => {
    for (const status of [400, 409, 500]) {
      const { api, s } = fixture({ message: "private server detail" }, status);
      const result =
        status === 409 ? api.health(s) : api.control(id, "end", 7, key, s);
      const error: unknown = await result.catch((reason: unknown) => reason);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBeTruthy();
      expect((error as Error).message).not.toContain("private server detail");
    }
  });
});
