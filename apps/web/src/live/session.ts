import { followEvents } from "../stream";

export function createSession(
  request: (path: string, init: RequestInit) => Promise<Response>,
  expired?: () => void,
  storage?: {
    remember: (proof: string) => void;
    forget: (proof: string) => void;
  },
) {
  let current: { csrf: string } | undefined;
  let pairing: object | undefined;

  const policy = {
    credentials: "same-origin",
    mode: "same-origin",
    redirect: "error",
    cache: "no-store",
  } as const;

  function credential() {
    if (!current) throw new Error();
    return current;
  }

  function invalidate(session: { csrf: string }) {
    if (current !== session) return;
    current = undefined;
    storage?.forget(session.csrf);
    expired?.();
  }

  async function pair(code: string, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    if (
      pairing ||
      current ||
      typeof code !== "string" ||
      !/^[a-f0-9]{32}$/.test(code)
    )
      throw new Error();
    const attempt = {};
    pairing = attempt;
    try {
      const response = await request("/v1/pair", {
        ...policy,
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
        signal,
      });
      signal.throwIfAborted();
      if (response.status !== 200 || pairing !== attempt) throw new Error();
      const data: unknown = await response.json();
      signal.throwIfAborted();
      if (
        pairing !== attempt ||
        !data ||
        typeof data !== "object" ||
        Array.isArray(data) ||
        Object.keys(data).length !== 1 ||
        !Object.hasOwn(data, "csrf") ||
        !("csrf" in data) ||
        typeof data.csrf !== "string" ||
        !/^[a-f0-9]{64}$/.test(data.csrf)
      )
        throw new Error();
      current = { csrf: data.csrf };
      storage?.remember(current.csrf);
    } finally {
      if (pairing === attempt) pairing = undefined;
    }
  }

  async function resume(csrf: string, signal: AbortSignal) {
    if (pairing || current || !/^[a-f0-9]{64}$/.test(csrf)) return false;
    const attempt = {};
    pairing = attempt;
    try {
      const response = await request("/v1/session", {
        ...policy,
        method: "GET",
        headers: { "X-Nibbles-CSRF": csrf },
        signal,
      });
      signal.throwIfAborted();
      if (pairing !== attempt) return false;
      if (response.status !== 204) {
        if (response.status === 401 || response.status === 403)
          storage?.forget(csrf);
        return false;
      }
      current = { csrf };
      storage?.remember(csrf);
      return true;
    } finally {
      if (pairing === attempt) pairing = undefined;
    }
  }

  async function fetch(path: string, init: RequestInit): Promise<Response> {
    const session = credential();
    const signal = init.signal;
    signal?.throwIfAborted();
    const headers = new Headers(init.headers);
    if (typeof path !== "string" || headers.has("X-Nibbles-CSRF"))
      throw new Error();
    const pathname = path.split("?", 1)[0]!;
    if (
      !/^\/v1\/[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)*$/.test(pathname) ||
      pathname === "/v1/pair" ||
      pathname.split("/").some((part) => part === "." || part === "..") ||
      /[^\x21-\x7e]|[#\\]/.test(path) ||
      /%(?![\da-fA-F]{2})/.test(path)
    )
      throw new Error();
    headers.set("X-Nibbles-CSRF", session.csrf);
    if (typeof init.body === "string")
      headers.set("Content-Type", "application/json");
    const response = await request(path, { ...init, ...policy, headers });
    signal?.throwIfAborted();
    if (response.status === 401 || response.status === 403) invalidate(session);
    return response;
  }

  async function logout(signal: AbortSignal): Promise<void> {
    pairing = undefined;
    const session = credential();
    current = undefined;
    storage?.forget(session.csrf);
    signal.throwIfAborted();
    const response = await request("/v1/logout", {
      ...policy,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Nibbles-CSRF": session.csrf,
      },
      body: "{}",
      signal,
    });
    signal.throwIfAborted();
    if (!response.ok) throw new Error();
  }

  async function follow(
    shiftId: string,
    after: number,
    signal: AbortSignal,
    onCommit: (cursor: number) => void,
  ) {
    const session = credential();
    if (signal.aborted) return { reason: "aborted" as const, cursor: after };
    const result = await followEvents({
      shiftId,
      after,
      csrf: session.csrf,
      signal,
      request,
      onCommit,
    });
    if (signal.aborted)
      return { reason: "aborted" as const, cursor: result.cursor };
    if (result.reason === "expired") invalidate(session);
    return result;
  }

  return {
    pair,
    resume,
    fetch,
    logout,
    paired: () => current !== undefined,
    follow,
  };
}
