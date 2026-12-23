import { expect, test } from "bun:test";
import { navigation, active } from "./navigation";
import type { Route } from "./routes";

type Destination = "home" | "shifts" | "findings" | "reports" | "settings";

const destinations: Record<Route["view"], Destination> = {
  home: "home",
  history: "shifts",
  project: "shifts",
  shift: "shifts",
  findings: "findings",
  proof: "findings",
  report: "reports",
  settings: "settings",
};

test("active maps every view to its destination", () => {
  for (const view of Object.keys(destinations) as Route["view"][]) {
    expect(active[view]).toBe(destinations[view]);
  }
});

for (const sample of [false, true]) {
  const shiftId = "shift-1";
  const query = { offset: 50, limit: 25, metric: "verified" as const };
  const initial = { offset: 0, limit: 25 };

  test(`navigation destinations (sample=${sample})`, () => {
    const routes: Route[] = [];
    const nav = navigation(
      shiftId,
      query,
      (route) => routes.push(route),
      sample,
    );
    const cases: [Destination, Route][] = [
      ["home", { sample, view: "home" }],
      ["shifts", { sample, view: "history" }],
      ["findings", { sample, view: "findings", shiftId, query: initial }],
      ["reports", { sample, view: "report", shiftId }],
      ["settings", { sample, view: "settings" }],
    ];
    for (const [destination] of cases) nav.onNavigate(destination);
    expect(routes).toStrictEqual(cases.map(([, route]) => route));
  });

  test(`history, recent shift and reports (sample=${sample})`, () => {
    const routes: Route[] = [];
    const nav = navigation(
      shiftId,
      query,
      (route) => routes.push(route),
      sample,
    );
    nav.onHistory();
    nav.onOpen("recent");
    nav.onReport();
    nav.onReport("recent");
    expect(routes).toStrictEqual([
      { sample, view: "history" },
      { sample, view: "shift", shiftId: "recent" },
      { sample, view: "report", shiftId },
      { sample, view: "report", shiftId: "recent" },
    ]);
  });

  test(`findings reset pagination and filtered proof retains query (sample=${sample})`, () => {
    const routes: Route[] = [];
    const nav = navigation(
      shiftId,
      query,
      (route) => routes.push(route),
      sample,
    );
    const next = { offset: 75, limit: 25, metric: "verified" as const };
    nav.onQuery(next);
    nav.onFindings();
    nav.onFindings("verified");
    nav.onProof(3, "mutation-1");
    expect(routes).toStrictEqual([
      { sample, view: "findings", shiftId, query: next },
      { sample, view: "findings", shiftId, query: initial },
      {
        sample,
        view: "findings",
        shiftId,
        query: { ...initial, metric: "verified" },
      },
      {
        sample,
        view: "proof",
        shiftId,
        slot: 3,
        mutationId: "mutation-1",
        query,
      },
    ]);
  });
}
