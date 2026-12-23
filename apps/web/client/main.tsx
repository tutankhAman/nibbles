/// <reference types="vite/client" />
import { lazy, Suspense, useCallback, useState } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { usePage } from "../src/page";
import { Pair } from "../src/live/pair";
import { createSession } from "../src/live/session";
import { dashboardApi } from "../src/live/api";
import "./live.css";

declare const __ARCHIVE_ROWS__: import("../src/shifts").ShiftRow[];
declare const __SAMPLE_SHIFT__: string;

const Sample = lazy(() => import("./sample"));
const Workspace = lazy(() =>
  import("../src/live/workspace").then(({ Workspace }) => ({
    default: Workspace,
  })),
);

function Loading() {
  return (
    <p className="live-notice" role="status">
      Loading…
    </p>
  );
}

function App() {
  const {
    page: { route },
    navigate,
    back,
  } = usePage(false);
  const [expired, setExpired] = useState(false);
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          // All reads target the loopback dashboard, even with no internet.
          queries: {
            retry: false,
            gcTime: 30_000,
            networkMode: "always",
            refetchOnReconnect: true,
          },
          mutations: { retry: false, gcTime: 30_000 },
        },
      }),
  );
  const [paired, setPaired] = useState(false);
  const clearSession = useCallback(
    (didExpire: boolean) => {
      client.clear();
      setPaired(false);
      setExpired(didExpire);
    },
    [client],
  );
  const [session] = useState(() =>
    createSession(
      (path, init) => fetch(path, init),
      () => clearSession(true),
    ),
  );
  const [api] = useState(() => dashboardApi(location.origin, session));

  function onSample() {
    navigate({ sample: true, view: "report", shiftId: __SAMPLE_SHIFT__ });
  }

  function onExit() {
    navigate({ sample: false, view: "home", pair: true });
  }

  async function onPair(code: string, signal: AbortSignal) {
    try {
      await session.pair(code, signal);
      if (signal.aborted) return;
      setExpired(false);
      setPaired(session.paired());
      if (route?.view === "home" && route.pair)
        navigate({ sample: false, view: "home" });
    } catch {
      if (signal.aborted) return;
      throw new Error(
        "Unable to pair. Check your code and connection and try again.",
      );
    }
  }

  async function onLogout() {
    clearSession(false);
    try {
      await session.logout(AbortSignal.timeout(5000));
    } catch {
      // Keep the local workspace closed even when the server is offline.
    }
  }

  const browse =
    route?.sample || (route?.view === "home" && !route.pair && !expired);
  if (browse && (!paired || !session.paired())) {
    return (
      <Suspense fallback={<Loading />}>
        <Sample
          route={route?.sample ? route : { sample: true, view: "home" }}
          onRoute={navigate}
          onBack={back}
          onExit={onExit}
        />
      </Suspense>
    );
  }

  if (!paired || !session.paired()) {
    return <Pair expired={expired} onPair={onPair} onSample={onSample} />;
  }

  return (
    <QueryClientProvider client={client}>
      <Suspense fallback={<Loading />}>
        <Workspace
          archives={__ARCHIVE_ROWS__}
          archiveView={
            route?.sample && "shiftId" in route ? (
              <Sample
                embedded
                route={route}
                onRoute={(next) =>
                  navigate(
                    "shiftId" in next ? next : { ...next, sample: false },
                  )
                }
                onBack={back}
                onExit={() => navigate({ view: "history", sample: false })}
              />
            ) : null
          }
          api={api}
          session={session}
          route={route ?? { sample: false, view: "home" }}
          onRoute={navigate}
          onBack={back}
          onSample={onSample}
          onLogout={onLogout}
        />
      </Suspense>
    </QueryClientProvider>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
