import { expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { reviewedSamples } from "../../sample-data";
import type { Route } from "../routes";
import type { Dashboard } from "./api";
import type { createSession } from "./session";
import { Workspace } from "./workspace";

const [current, prior] = reviewedSamples();
const home = { view: "home", sample: false } as const;
const noop = () => {};
function render(
  route: Route = home,
  latest: typeof current | null = current,
  history = false,
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  client.setQueryData(["snapshot", "latest"], latest);
  if (history) client.setQueryData(["snapshot", prior.status.shiftId], prior);
  client.setQueryData(["draft"], {
    draft: null,
    account: null,
    checkout: false,
  });
  client.setQueryData(["history"], {
    pages: [[current.status, prior.status]],
    pageParams: [0],
  });
  const api = { connect: {} } as Dashboard;
  const session = {} as ReturnType<typeof createSession>;
  try {
    return renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <Workspace
          route={route}
          api={api}
          session={session}
          onRoute={noop}
          onBack={noop}
          onLogout={noop}
          onSample={noop}
        />
      </QueryClientProvider>,
    );
  } finally {
    client.clear();
  }
}

test("Home prioritizes existing CLI work over setup", () => {
  const html = render();
  expect(html).toContain("View report");
  expect(html).toContain(current.report.plan.target.repo);
  expect(html).toContain("CLI");
  expect(html).not.toContain("Sample workspace");
  expect(html).not.toContain("Pairing code");
});
test("empty Home lets the operator start setup or visit a read-only sample", () => {
  const html = render(home, null);
  expect(html).toContain("Connect repository");
  expect(html).toContain("Explore sample report");
});
test("a pinned shift never falls back to the latest report", () => {
  const route = {
    sample: false,
    view: "shift",
    shiftId: prior.status.shiftId,
  } as const;
  expect(render(route)).not.toContain("Export log");
  const html = render(route, current, true);
  expect(html).toContain("Export log");
  expect(html).toContain(prior.status.shiftId);
  expect(html).not.toContain(current.status.shiftId);
});
test("sample URLs cannot reach the operator workspace", () => {
  const html = render(
    { sample: true, view: "report", shiftId: prior.status.shiftId },
    current,
    true,
  );
  expect(html).not.toContain("Export report");
  expect(html).not.toContain("Done reviewing");
});
test("history lists the operator’s shifts", () => {
  const html = render({ sample: false, view: "history" });
  expect(html).toContain("Shift history");
  expect(html.match(/class="shift-row"/g)).toHaveLength(2);
});
test("settings remain available while the runner reconnects", () => {
  expect(render({ sample: false, view: "settings" }, null)).toContain(
    "Loading your saved settings",
  );
});
