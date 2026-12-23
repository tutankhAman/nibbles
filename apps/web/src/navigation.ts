import type { FindingsQuery } from "../../runner/src/report";
import type { Route } from "./routes";
import type { Destination } from "./shell";

export const active = {
  home: "home",
  project: "shifts",
  history: "shifts",
  shift: "shifts",
  findings: "findings",
  proof: "findings",
  report: "reports",
  settings: "settings",
} satisfies Record<Route["view"], Destination>;

export function defaultQuery(): FindingsQuery {
  return { offset: 0, limit: 25 };
}

export function navigation(
  shiftId: string,
  query: FindingsQuery,
  go: (route: Route) => void,
  sample: boolean,
) {
  const onQuery = (next: FindingsQuery) =>
    go({ sample, view: "findings", shiftId, query: next });
  const onFindings = (metric?: FindingsQuery["metric"]) =>
    onQuery(metric ? { ...defaultQuery(), metric } : defaultQuery());
  const onReport = (id = shiftId) =>
    go({ sample, view: "report", shiftId: id });
  const onOpen = (id: string) => go({ sample, view: "shift", shiftId: id });
  const onHistory = () => go({ sample, view: "history" });
  const onProof = (slot: number, mutationId: string) =>
    go({ sample, view: "proof", shiftId, slot, mutationId, query });
  function onNavigate(id: Destination) {
    switch (id) {
      case "shifts":
        return onHistory();
      case "findings":
        return onFindings();
      case "reports":
        return onReport();
      default:
        return go({ sample, view: id });
    }
  }
  return {
    onQuery,
    onFindings,
    onReport,
    onOpen,
    onHistory,
    onProof,
    onNavigate,
  };
}

export type Actions = ReturnType<typeof navigation>;
