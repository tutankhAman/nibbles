import {
  launchKey,
  problem,
  type LaunchReadiness,
  type LaunchSettings,
} from "../launch/model";
import type { ConnectApi } from "./api";
type Requests = Pick<ConnectApi, "preflight" | "start">;
const READINESS_TTL = 120_000;

export function authorization(
  client: Requests,
  publish: (readiness: LaunchReadiness | null) => void,
  now: () => number = Date.now,
) {
  let disposed = false;
  let checking: AbortController | undefined;
  let starting: AbortController | undefined;
  let passed: { key: string; at: number } | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;

  const idempotencyKeys = new Map<string, string>();

  function invalidate() {
    const previous = checking;
    checking = undefined;
    passed = undefined;
    clearTimeout(expiry);
    expiry = undefined;
    previous?.abort();
  }

  function reset() {
    if (disposed) return;
    invalidate();
    publish(null);
  }

  async function check(settings: LaunchSettings): Promise<void> {
    if (disposed || starting) return;
    invalidate();
    const key = launchKey(settings);
    if (
      problem(settings) ||
      settings.timezones.length !== 1 ||
      settings.timezones[0] !== "UTC" ||
      settings.regionalModules !== undefined
    ) {
      publish({ key, status: "failed" });
      return;
    }
    const controller = new AbortController();
    checking = controller;
    publish({ key, status: "running" });

    let result: LaunchReadiness;
    try {
      result = await client.preflight(settings, controller.signal);
    } catch {
      result = { key, status: "failed" };
    }

    if (disposed || checking !== controller) return;
    checking = undefined;

    if (result.key !== key || result.status !== "passed") {
      publish(
        result.key === key && result.status === "failed"
          ? result
          : { key, status: "failed" },
      );
      return;
    }

    const pass = { key, at: now() };
    passed = pass;
    expiry = setTimeout(() => {
      if (passed === pass) reset();
    }, READINESS_TTL);

    publish(result);
  }

  async function start(settings: LaunchSettings) {
    if (disposed) throw new Error("Authorization disposed");
    if (starting) throw new Error("Start already in flight");

    const key = launchKey(settings);
    if (!passed || passed.key !== key) {
      throw new Error("Matching passed preflight required");
    }

    const elapsed = now() - passed.at;
    if (!Number.isFinite(elapsed) || elapsed < 0 || elapsed >= READINESS_TTL) {
      reset();
      throw new Error("Preflight expired");
    }

    const uniqueKey = idempotencyKeys.get(key) ?? crypto.randomUUID();
    idempotencyKeys.set(key, uniqueKey);

    const controller = new AbortController();
    starting = controller;
    const pass = passed;

    try {
      const receipt = await client.start(
        settings,
        uniqueKey,
        controller.signal,
      );
      controller.signal.throwIfAborted();
      idempotencyKeys.delete(key);
      if (passed === pass) reset();
      return receipt;
    } finally {
      starting = undefined;
    }
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    invalidate();
    starting?.abort();
    idempotencyKeys.clear();
  }

  return { check, reset, start, dispose };
}
