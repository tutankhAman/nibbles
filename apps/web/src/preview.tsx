import { useLayoutEffect, useState } from "react";
import { SampleWorkspace } from "./reader";
import { pathFor, readLocation, type Route } from "./routes";
import type { Sample } from "./sample";
import { Brand } from "./shell";

type Entry = {
  previous?: string;
  summary?: boolean;
  scrollY?: number;
  mutationId?: string;
};

type Page = {
  route: Route | null;
  summary: boolean;
  movement: "initial" | "advance" | "query" | "restore";
  entry: Entry;
};

function currentRoute(): Route | null {
  const path = location.hash.slice(1) || "/sample";
  if (path !== "/sample" && !path.startsWith("/sample/")) return null;
  if (path.includes("#") || path.includes("\\")) return null;
  const url = new URL(location.href);
  const separator = path.indexOf("?");
  const pathname = separator < 0 ? path : path.slice(0, separator);
  url.hash = "";
  url.pathname = pathname;
  url.search = separator < 0 ? "" : path.slice(separator);
  if (url.pathname !== pathname) return null;
  const route = readLocation(url);
  return route?.sample ? route : null;
}

function currentPage(movement: Page["movement"]): Page {
  const route = currentRoute();
  const entry: Entry = history.state ?? {};
  return {
    route,
    summary: route?.view === "home" && entry.summary === true,
    movement,
    entry,
  };
}

function savePosition(route: Route | null) {
  const focused = document.activeElement;
  const mutationId =
    route?.view === "findings" &&
    focused instanceof HTMLButtonElement &&
    focused.matches("button[data-mutation-id]")
      ? focused.dataset.mutationId
      : undefined;
  history.replaceState(
    { ...history.state, scrollY: window.scrollY, mutationId },
    "",
  );
}

function focusHeading() {
  const heading = document.querySelector<HTMLElement>(
    "#workspace h1, section[aria-label='Sample unavailable'] h1",
  );
  if (!heading) return;
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
}

export function Preview({ samples }: { samples: readonly Sample[] }) {
  const [page, setPage] = useState(() => currentPage("initial"));

  useLayoutEffect(() => {
    const restoration = history.scrollRestoration;
    history.scrollRestoration = "manual";
    const pop = () => setPage(currentPage("restore"));
    function skip(event: MouseEvent) {
      if (!(event.target instanceof Element)) return;
      if (!event.target.closest('a[href="#workspace"]')) return;
      event.preventDefault();
      document.getElementById("workspace")?.focus();
    }
    window.addEventListener("popstate", pop);
    document.addEventListener("click", skip);
    return () => {
      history.scrollRestoration = restoration;
      window.removeEventListener("popstate", pop);
      document.removeEventListener("click", skip);
    };
  }, []);

  useLayoutEffect(() => {
    if (page.movement === "initial" || page.movement === "query") return;
    const saved = page.movement === "restore" ? page.entry : undefined;
    window.scrollTo({ top: saved?.scrollY ?? 0, left: 0, behavior: "instant" });
    if (page.route?.view === "findings" && saved?.mutationId) {
      const rows = document.querySelectorAll<HTMLButtonElement>(
        "button[data-mutation-id]",
      );
      for (const row of rows) {
        if (row.dataset.mutationId === saved.mutationId) {
          row.focus({ preventScroll: true });
          return;
        }
      }
    }
    focusHeading();
  }, [page]);

  function navigate(route: Route, summary = false) {
    if (!route.sample) return;
    const path = pathFor(route);
    const previous =
      page.route && !page.summary ? pathFor(page.route) : undefined;
    if (previous === path && !summary) return;
    const queryOnly =
      page.route?.view === "findings" &&
      route.view === "findings" &&
      page.route.shiftId === route.shiftId &&
      page.route.query.offset === route.query.offset &&
      page.route.query.limit === route.query.limit;
    savePosition(page.route);
    const entry: Entry = { previous, summary };
    history.pushState(entry, "", `#${path}`);
    setPage({
      route,
      summary,
      entry,
      movement: queryOnly ? "query" : "advance",
    });
  }

  function back(fallback: Route) {
    if (fallback.sample && page.entry.previous === pathFor(fallback)) {
      savePosition(page.route);
      history.back();
      return;
    }
    navigate(fallback);
  }

  const home: Route = { sample: true, view: "home" };
  if (!page.summary) {
    return (
      <SampleWorkspace
        samples={samples}
        route={page.route}
        onRoute={navigate}
        onBack={back}
        onExit={() => navigate(home, true)}
      />
    );
  }

  const draft =
    samples.find(({ report }) => report.plan.output !== "local") ?? samples[0];
  return (
    <div className="shell">
      <a className="skip-link" href="#workspace">
        Skip to workspace
      </a>
      <header className="shell-header">
        <Brand />
      </header>
      <main className="shell-main" id="workspace" tabIndex={-1}>
        <section className="ov-card sample-settings preview-start">
          <h1>Read-only sample</h1>
          <p>
            Explore two recorded shifts offline. Open a finding to compare the
            test patch with its verification results.
          </p>
          <p>This file can’t connect to an account or change a repository.</p>
          <div className="preview-actions">
            {draft && (
              <button
                className="shell-pill"
                type="button"
                onClick={() =>
                  navigate({
                    sample: true,
                    view: "report",
                    shiftId: draft.status.shiftId,
                  })
                }
              >
                Explore sample report
              </button>
            )}
            <button
              className="shell-pill"
              type="button"
              onClick={() => navigate(home)}
            >
              Return home
            </button>
          </div>
        </section>
      </main>
    </div>
  );
}
