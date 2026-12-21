import type { FindingRow, FindingsPage, FindingsQuery } from "./schema";

export function filterRows(
  rows: readonly FindingRow[],
  query: FindingsQuery,
): Pick<FindingsPage, "offset" | "total" | "items"> {
  const { offset, limit, module, metric, outcome, review } = query;

  const items: FindingRow[] = [];
  let total = 0;

  for (const row of rows) {
    if (module !== undefined && row.module !== module) continue;
    if (review !== undefined && row.review !== review) continue;
    if (outcome !== undefined && row.outcome !== outcome) continue;
    if (metric === "gaps" && row.outcome !== "Survived") continue;
    if (metric === "verified" && row.verdict !== "verified") continue;
    if (metric === "review" && row.review !== "attention") continue;

    if (total >= offset && items.length < limit) items.push(row);
    total++;
  }

  return { offset, total, items };
}
