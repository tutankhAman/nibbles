import { z } from "zod";
import { target } from "../../../contracts/src";
import {
  analysis,
  get,
  metrics,
  missing,
  parseMeasures,
  type Signals,
  type Transport,
} from "../signals";

const root = "pkgs/core/src";
const component = target.sonarProject + ":" + root;
const size = 500;
const tree = z.object({
  paging: z.object({
    pageIndex: z.int().positive(),
    pageSize: z.literal(size),
    total: z.int().nonnegative().max(5000),
  }),
  baseComponent: z.object({
    key: z.literal(component),
    path: z.literal(root),
    qualifier: z.literal("DIR"),
  }),
  components: z
    .array(
      z.object({
        path: z.string().startsWith(root + "/"),
        key: z.string(),
        qualifier: z.literal("FIL"),
        measures: z.unknown(),
      }),
    )
    .max(size),
});

async function files(
  modules: string[],
  signal: AbortSignal | undefined,
  transport: Transport,
) {
  const requested = new Map(
    modules.map((name) => [root + "/" + name + "/index.ts", name]),
  );
  const found = new Map<string, Signals>();
  const seen = new Set<string>();
  const query = new URLSearchParams({
    component,
    qualifiers: "FIL",
    strategy: "leaves",
    s: "path",
    metricKeys: metrics.join(","),
    ps: String(size),
  });
  let total: number | undefined;
  for (let page = 1; total === undefined || seen.size < total; page++) {
    const data = await get(
      "measures/component_tree?" + query + "&p=" + page,
      signal,
      transport,
      4 * 1024 * 1024,
    );
    const { paging, components } = tree.parse(data);
    total ??= paging.total;
    if (
      paging.pageIndex !== page ||
      paging.total !== total ||
      components.length !== Math.min(size, total - seen.size)
    )
      throw Error("Incomplete Sonar tree");
    for (const file of components) {
      if (
        seen.has(file.path) ||
        file.key !== target.sonarProject + ":" + file.path
      )
        throw Error("Invalid Sonar file");
      seen.add(file.path);
      const name = requested.get(file.path);
      if (name)
        found.set(name, {
          ...parseMeasures({ component: file }, file.path, file.key),
          status: "available",
          revision: target.baseSha,
        });
    }
  }
  return found;
}

export async function readTree(
  modules: string[],
  signal?: AbortSignal,
  transport: Transport = fetch,
) {
  const latest = async () => {
    const data = await get(
      "project_analyses/search?project=" + target.sonarProject + "&ps=1",
      signal,
      transport,
    );
    return analysis.parse(data).analyses[0];
  };
  const rows = (revision: string | null, found?: Map<string, Signals>) =>
    new Map<string, Signals>(
      modules.map((name) => [
        name,
        found?.get(name) ?? {
          ...missing,
          revision,
          status: revision === null ? "unavailable" : "stale",
        },
      ]),
    );
  try {
    const before = await latest();
    if (before.revision !== target.baseSha) return rows(before.revision);
    const found = await files(modules, signal, transport);
    const after = await latest();
    signal?.throwIfAborted();
    if (before.key !== after.key || before.revision !== after.revision)
      return rows(after.revision);
    return rows(null, found);
  } catch {
    signal?.throwIfAborted();
    return rows(null);
  }
}
