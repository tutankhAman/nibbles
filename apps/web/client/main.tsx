/// <reference types="vite/client" />
import { lazy, Suspense, useCallback, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { usePage } from "../src/page";
import { Pair } from "../src/live/pair";
import { createSession } from "../src/live/session";
import { dashboardApi } from "../src/live/api";
import "./live.css";

declare const __SAMPLE_SHIFT__: string;

type Route = NonNullable<ReturnType<typeof usePage>["page"]["route"]>;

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
  const previous = useRef<Route | null>(null);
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
    if (!route?.sample) previous.current = route;
    navigate({ sample: true, view: "report", shiftId: __SAMPLE_SHIFT__ });
  }

  function onExit() {
    const destination = previous.current;
    previous.current = null;
    navigate(destination ?? { sample: false, view: "home" });
  }

  async function onPair(code: string, signal: AbortSignal) {
    try {
      await session.pair(code, signal);
      if (signal.aborted) return;
      setExpired(false);
      setPaired(session.paired());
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

  if (route?.sample) {
    return (
      <Suspense fallback={<Loading />}>
        <Sample
          route={route}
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
