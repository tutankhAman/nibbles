import { useLayoutEffect, useState } from "react";
import { pathFor, readLocation, type Route } from "./routes";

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

export function routeFromURL(input: URL, offline: boolean): Route | null {
  if (!offline) return readLocation(input);
  const path = input.hash.slice(1) || "/sample";
  if (path !== "/sample" && !path.startsWith("/sample/")) return null;
  if (path.includes("#") || path.includes("\\")) return null;
  const url = new URL(input.href);
  const separator = path.indexOf("?");
  const pathname = separator < 0 ? path : path.slice(0, separator);
  url.hash = "";
  url.pathname = pathname;
  url.search = separator < 0 ? "" : path.slice(separator);
  if (url.pathname !== pathname) return null;
  const route = readLocation(url);
  return route?.sample ? route : null;
}

function currentPage(offline: boolean, movement: Page["movement"]): Page {
  const route = routeFromURL(new URL(location.href), offline);
  const entry: Entry = history.state ?? {};
  return {
    route,
    summary: offline && route?.view === "home" && entry.summary === true,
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
    "#workspace h1, .pair-panel h1, section[aria-label='Sample unavailable'] h1",
  );
  if (!heading) return;
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
}

export function usePage(offline: boolean) {
  const [page, setPage] = useState(() => currentPage(offline, "initial"));

  useLayoutEffect(() => {
    const restoration = history.scrollRestoration;
    history.scrollRestoration = "manual";
    const pop = () => setPage(currentPage(offline, "restore"));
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
  }, [offline]);

  useLayoutEffect(() => {
    if (page.movement === "initial" || page.movement === "query") return;
    const saved = page.movement === "restore" ? page.entry : undefined;
    const restore = () => {
      const heading = document.querySelector(
        "#workspace h1, .pair-panel h1, section[aria-label='Sample unavailable'] h1",
      );
      if (!heading) return false;
      window.scrollTo({
        top: saved?.scrollY ?? 0,
        left: 0,
        behavior: "instant",
      });
      if (page.route?.view === "findings" && saved?.mutationId) {
        const rows = document.querySelectorAll<HTMLButtonElement>(
          "button[data-mutation-id]",
        );
        for (const row of rows) {
          if (row.dataset.mutationId === saved.mutationId) {
            row.focus({ preventScroll: true });
            return true;
          }
        }
      }
      focusHeading();
      return true;
    };
    if (restore()) return;
    const observer = new MutationObserver(() => {
      if (restore()) observer.disconnect();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [page]);

  function navigate(route: Route, summary = false) {
    if (offline && !route.sample) return;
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
    history.pushState(entry, "", offline ? `#${path}` : path);
    setPage({
      route,
      summary,
      entry,
      movement: queryOnly ? "query" : "advance",
    });
  }

  function back(fallback: Route) {
    if (
      (!offline || fallback.sample) &&
      page.entry.previous === pathFor(fallback)
    ) {
      savePosition(page.route);
      history.back();
      return;
    }
    navigate(fallback);
  }

  return { page, navigate, back };
}
