import type { FindingsQuery } from "../../runner/src/report";

export type Route = { sample: boolean } & (
  | { view: "home"; pair?: true }
  | { view: "project"; runId: string }
  | { view: "history" }
  | { view: "settings" }
  | { view: "shift"; shiftId: string }
  | { view: "report"; shiftId: string }
  | { view: "findings"; shiftId: string; query: FindingsQuery }
  | {
      view: "proof";
      shiftId: string;
      slot: number;
      mutationId: string;
      query: FindingsQuery;
    }
);

const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const mutation = /^[0-9a-f]{64}$/;
const moduleName = /^[a-z][A-Za-z0-9]{0,79}$/;
const metrics = ["tested", "gaps", "verified", "review"] as const;
const outcomes = [
  "Killed",
  "Survived",
  "NoCoverage",
  "Timeout",
  "Invalid",
  "Ignored",
  "Mixed",
] as const;
const reviews = ["local", "ready", "pending", "attention", "none"] as const;
const filters = ["module", "metric", "outcome", "review"] as const;
const keys = new Set<string>(["offset", "limit", ...filters]);
const defaultLimit = 25;

function natural(value: string): number | null {
  if (!/^(0|[1-9][0-9]*)$/.test(value)) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : null;
}

function readQuery(params: URLSearchParams): FindingsQuery | null {
  const seen = new Set<string>();
  for (const key of params.keys()) {
    if (!keys.has(key) || seen.has(key)) return null;
    seen.add(key);
  }

  const offset = natural(params.get("offset") ?? "0");
  const limit = natural(params.get("limit") ?? String(defaultLimit));
  if (offset === null || limit === null || limit < 1 || limit > 100)
    return null;

  const query: FindingsQuery = { offset, limit };
  const module = params.get("module");
  if (module !== null) {
    if (!moduleName.test(module) || Object.hasOwn(Object.prototype, module))
      return null;
    query.module = module;
  }
  const metric = metrics.find((value) => value === params.get("metric"));
  const outcome = outcomes.find((value) => value === params.get("outcome"));
  const review = reviews.find((value) => value === params.get("review"));
  if (metric) query.metric = metric;
  else if (params.has("metric")) return null;
  if (outcome) query.outcome = outcome;
  else if (params.has("outcome")) return null;
  if (review) query.review = review;
  else if (params.has("review")) return null;
  return query;
}

function readFindings(
  sample: boolean,
  shiftId: string,
  parts: string[],
  params: URLSearchParams,
): Route | null {
  if (parts.length !== 3 && parts.length !== 5) return null;
  const query = readQuery(params);
  if (!query) return null;
  if (parts.length === 3) return { sample, view: "findings", shiftId, query };
  const slot = natural(parts[3] ?? "");
  const mutationId = parts[4];
  if (slot === null || !mutationId || !mutation.test(mutationId)) return null;
  return { sample, view: "proof", shiftId, slot, mutationId, query };
}

export function readLocation(url: URL): Route | null {
  if (url.hash && url.hash !== "#workspace") return null;
  if (url.pathname === "/pair" && !url.search)
    return { sample: false, view: "home", pair: true };
  const sample =
    url.pathname === "/sample" || url.pathname.startsWith("/sample/");
  const path = sample ? url.pathname.slice(7) : url.pathname;
  if (path === (sample ? "" : "/")) {
    return url.search ? null : { sample, view: "home" };
  }
  if (!path.startsWith("/")) return null;
  const parts = path.slice(1).split("/");
  const [root, shiftId, section] = parts;
  if (parts.length === 1 && !url.search) {
    if (root === "settings") return { sample, view: "settings" };
    if (root === "shifts") return { sample, view: "history" };
  }
  if (
    !sample &&
    root === "runs" &&
    parts.length === 2 &&
    shiftId &&
    uuid.test(shiftId) &&
    !url.search
  )
    return { view: "project", sample: false, runId: shiftId };
  if (root !== "shifts" || !shiftId || !uuid.test(shiftId)) return null;
  if (section === "findings") {
    return readFindings(sample, shiftId, parts, url.searchParams);
  }
  if (url.search) return null;
  if (parts.length === 2) return { sample, view: "shift", shiftId };
  if (parts.length === 3 && section === "report") {
    return { sample, view: "report", shiftId };
  }
  return null;
}

function queryFor(query: FindingsQuery): string {
  const params = new URLSearchParams();
  if (query.offset !== 0) params.set("offset", String(query.offset));
  if (query.limit !== defaultLimit) params.set("limit", String(query.limit));
  for (const key of filters) {
    const value = query[key];
    if (value !== undefined) params.set(key, value);
  }
  const search = params.toString();
  return search ? `?${search}` : "";
}

export function pathFor(route: Route): string {
  const prefix = route.sample ? "/sample" : "";
  switch (route.view) {
    case "home":
      return prefix || (route.pair ? "/pair" : "/");
    case "project":
      return "/runs/" + route.runId;
    case "history":
      return `${prefix}/shifts`;
    case "settings":
      return `${prefix}/settings`;
    case "shift":
      return `${prefix}/shifts/${route.shiftId}`;
    case "report":
      return `${prefix}/shifts/${route.shiftId}/report`;
    case "findings":
    case "proof": {
      const path = `${prefix}/shifts/${route.shiftId}/findings`;
      const proof =
        route.view === "proof" ? `/${route.slot}/${route.mutationId}` : "";
      return path + proof + queryFor(route.query);
    }
  }
}
