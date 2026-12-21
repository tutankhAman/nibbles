import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Dashboard } from "./api";
import type { createSession } from "./session";
import type { Route } from "../routes";
import { Shell } from "../shell";
import { active, navigation, defaultQuery } from "../navigation";
import { Connect } from "../connect";
import { ShiftHistory } from "../shifts";
import { LiveHome } from "./home";
import { useLiveSnapshot, useHistory, useRecent } from "./queries";
import { ShiftScreen } from "./screen";
import { CliDialog } from "./cli";

type WorkspaceProps = {
  api: Dashboard;
  session: ReturnType<typeof createSession>;
  route: Route;
  onRoute: (r: Route) => void;
  onBack: (r: Route) => void;
  onSample: () => void;
  onLogout: () => void;
};

export function Workspace(props: WorkspaceProps) {
  if (props.route.sample) return null;
  return <LiveWorkspace {...props} />;
}

function LiveWorkspace({
  api,
  session,
  route,
  onRoute,
  onBack,
  onSample,
  onLogout,
}: WorkspaceProps) {
  const client = useQueryClient();
  const { data, loading, stale, retry } = useLiveSnapshot(api, session, route);
  const history = useHistory(api, route.view === "history");
  const recent = useRecent(api, data, route.view === "home");
  const { data: connection } = useQuery({
    queryKey: ["draft"],
    queryFn: ({ signal }) => api.connect.load(signal),
    enabled: route.view === "home",
    staleTime: 30_000,
  });
  const [modal, setModal] = useState<"setup" | "launch" | "cli" | null>(null);
  const [reviewedId, setReviewedId] = useState<string | null>(null);
  const [resumeError, setResumeError] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const shiftId = data?.report.shiftId;
  const target = data?.report.plan.target;
  const actions = navigation(
    shiftId ?? "",
    "query" in route ? route.query : defaultQuery(),
    onRoute,
    false,
  );
  const draft = connection?.draft;
  const draftState = !draft
    ? "empty"
    : draft.step === "review" &&
        connection?.account &&
        connection.account.login === draft.login &&
        connection.checkout
      ? "ready"
      : "setup";

  useEffect(() => {
    const close = () => setModal(null);
    window.addEventListener("popstate", close);
    return () => window.removeEventListener("popstate", close);
  }, []);

  useEffect(() => {
    setModal(null);
    setResumeError(false);
  }, [route]);

  useEffect(() => {
    setResumeError(false);
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [shiftId]);

  const showSetup = () => setModal("setup");
  const showLaunch = () => setModal("launch");
  const openCli = () => setModal("cli");
  const close = () => {
    setModal(null);
    if (modal === "launch") return;
    void client.invalidateQueries({ queryKey: ["draft"] });
    actions.onNavigate("home");
  };
  const connectProps = {
    api: api.connect,
    onLogout,
    onSetup: showSetup,
    onConfigure: showLaunch,
    onStarted: (id: string) => {
      setModal(null);
      void client.invalidateQueries();
      actions.onOpen(id);
    },
    onClose: close,
  };

  const resume = async () => {
    if (!data || stale || pending.current || data.report.ended !== null) return;
    const controller = new AbortController();
    pending.current = controller;
    setResumeError(false);
    try {
      const result = await api.control(
        data.report.shiftId,
        "resume",
        data.status.revision,
        crypto.randomUUID(),
        controller.signal,
      );
      if (result.kind === "conflict" && !controller.signal.aborted)
        setResumeError(true);
    } catch {
      if (!controller.signal.aborted) setResumeError(true);
    } finally {
      if (pending.current === controller) {
        try {
          await client.invalidateQueries();
        } finally {
          if (pending.current === controller) pending.current = null;
        }
      }
    }
  };

  if (modal === "setup") return <Connect {...connectProps} mode="setup" />;

  return (
    <Shell
      active={active[route.view]}
      repository={
        target ? `${target.owner}/${target.repo}` : "Choose repository"
      }
      onRepository={showSetup}
      onCli={openCli}
      onNavigate={(destination) => {
        if (
          !data &&
          (destination === "reports" || destination === "findings")
        ) {
          actions.onHistory();
          return;
        }
        actions.onNavigate(destination);
      }}
    >
      {route.view === "home" && loading ? (
        <p role="status" className="live-notice">
          Checking for an active shift…
        </p>
      ) : route.view === "home" ? (
        <>
          {resumeError && (
            <p role="alert">
              Resume could not be confirmed. Check the current shift before
              retrying.
            </p>
          )}
          <LiveHome
            data={data ?? null}
            recent={recent}
            actions={actions}
            stale={stale}
            draft={draftState}
            reviewed={reviewedId === shiftId}
            onSetup={showSetup}
            onConfigure={showLaunch}
            onResume={resume}
            onRetry={retry}
            onSample={onSample}
          />
        </>
      ) : route.view === "settings" ? (
        <Connect {...connectProps} mode="settings" />
      ) : route.view === "history" ? (
        <>
          {history.error && (
            <div role="status">
              Connection lost.{" "}
              <button type="button" onClick={history.retry}>
                Retry
              </button>
            </div>
          )}
          <ShiftHistory
            sample={false}
            shifts={history.rows}
            loading={history.loading}
            onMore={history.more}
            onOpen={actions.onOpen}
          />
        </>
      ) : data ? (
        <ShiftScreen
          key={data.report.shiftId}
          api={api}
          route={route}
          data={data}
          actions={actions}
          stale={stale}
          onRetry={retry}
          onBack={onBack}
          onDone={() => {
            setReviewedId(data.report.shiftId);
            actions.onNavigate("home");
          }}
        />
      ) : (
        <div role="status">
          {loading ? "Waiting for the runner…" : "Connection lost."}{" "}
          <button type="button" onClick={retry}>
            Retry
          </button>
        </div>
      )}
      {modal === "launch" && <Connect {...connectProps} mode="launch" />}
      {modal === "cli" && (
        <CliDialog id={shiftId} onClose={() => setModal(null)} />
      )}
    </Shell>
  );
}
