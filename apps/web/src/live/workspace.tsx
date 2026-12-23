import { RunPage, RunList } from "./project-run";
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Dashboard } from "./api";
import type { createSession } from "./session";
import type { Route } from "../routes";
import { Shell } from "../shell";
import { active, navigation, defaultQuery } from "../navigation";
import { Connect } from "../connect";
import { ShiftHistory, type ShiftRow } from "../shifts";
import { LiveHome } from "./home";
import { useLiveSnapshot, useHistory, useRecent } from "./queries";
import { ShiftScreen } from "./screen";
import { CliDialog } from "./cli";

type WorkspaceProps = {
  archives?: ShiftRow[];
  archiveView?: React.ReactNode;
  api: Dashboard;
  session: ReturnType<typeof createSession>;
  route: Route;
  onRoute: (r: Route) => void;
  onBack: (r: Route) => void;
  onSample: () => void;
  onLogout: () => void;
};

export function Workspace(props: WorkspaceProps) {
  if (props.route.sample && !props.archives) return null;
  return <LiveWorkspace {...props} />;
}

function LiveWorkspace({
  archives = [],
  archiveView,
  api,
  session,
  route,
  onRoute,
  onBack,
  onSample,
  onLogout,
}: WorkspaceProps) {
  const client = useQueryClient();
  const { data, loading, stale, retry } = useLiveSnapshot(
    api,
    session,
    route.sample ? { view: "home", sample: false } : route,
  );
  const history = useHistory(api, route.view === "history");
  const recent = useRecent(api, data, route.view === "home");
  const { data: connection } = useQuery({
    queryKey: ["draft"],
    queryFn: ({ signal }) => api.connect.load(signal),
    enabled: route.view === "home",
    staleTime: 30_000,
  });
  const [modal, setModal] = useState<
    | { repository: string }
    | "night"
    | "onboarding"
    | "setup"
    | "launch"
    | "cli"
    | null
  >(null);
  const [reviewedId, setReviewedId] = useState<string | null>(null);
  const [resumeError, setResumeError] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const archivedId =
    route.sample && "shiftId" in route ? route.shiftId : undefined;
  const shiftId = archivedId ?? data?.report.shiftId ?? archives[0]?.shiftId;
  const target = archivedId
    ? archives.find((row) => row.shiftId === archivedId)?.plan.target
    : data?.report.plan.target;
  const actions = navigation(
    shiftId ?? "",
    "query" in route ? route.query : defaultQuery(),
    onRoute,
    !!archivedId,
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

  // Only the authenticated home page may open setup automatically.
  // Dismissing it leaves the current session free to browse existing reports.
  const offered = useRef(false);
  useEffect(() => {
    if (offered.current || !connection || route.sample || route.view !== "home")
      return;
    offered.current = true;
    if (connection.onboarding && connection.onboarding.step < 6)
      setModal((previous) => previous ?? "onboarding");
  }, [connection, route]);

  const onboarding = () => setModal("onboarding");
  const showSetup = () => setModal("setup");
  const showLaunch = () => setModal(api.connect.project ? "night" : "launch");
  const openCli = () => setModal("cli");
  const close = () => {
    setModal(null);
    if (modal === "launch") return;
    void client.invalidateQueries({ queryKey: ["draft"] });
    onRoute({ sample: false, view: "home" });
  };
  const openProject = (runId: string) => {
    setModal(null);
    void client.invalidateQueries({ queryKey: ["project-runs"] });
    void client.invalidateQueries({ queryKey: ["draft"] });
    onRoute({ sample: false, view: "project", runId });
  };
  const connectProps = {
    onProjectStarted: openProject,
    api: api.connect,
    onLogout,
    onSetup: showSetup,
    onConfigure: api.connect.project ? onboarding : showLaunch,
    onStarted: (id: string) => {
      setModal(null);
      void client.invalidateQueries();
      onRoute({ sample: false, view: "shift", shiftId: id });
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

  const rerun =
    modal && typeof modal === "object" ? modal.repository : undefined;
  if (rerun || modal === "setup" || modal === "onboarding" || modal === "night")
    return (
      <Connect
        {...connectProps}
        startAtGitHub={modal !== "setup"}
        onArchive={
          archives.length
            ? () => {
                const latest = archives.reduce(
                  (a, b) =>
                    (b.ended ?? b.created) > (a.ended ?? a.created) ? b : a,
                  archives[0],
                );
                setModal(null);
                onRoute({
                  sample: true,
                  view: "report",
                  shiftId: latest.shiftId,
                });
              }
            : undefined
        }
        rerun={rerun}
        defaultPreset={rerun || modal === "night" ? "shift" : undefined}
        mode="setup"
      />
    );

  return (
    <Shell
      active={active[route.view]}
      repository={
        route.view === "project"
          ? "Repository setup"
          : target
            ? `${target.owner}/${target.repo}`
            : "Repository setup"
      }
      onRepository={onboarding}
      onCli={openCli}
      onNavigate={(destination) => {
        if (
          route.view === "project" &&
          (destination === "reports" || destination === "findings")
        ) {
          document
            .getElementById("project-" + destination)
            ?.scrollIntoView({ behavior: "smooth" });
          return;
        }
        if (
          !shiftId &&
          (destination === "reports" || destination === "findings")
        ) {
          actions.onHistory();
          return;
        }
        if (
          destination === "home" ||
          destination === "settings" ||
          destination === "shifts"
        ) {
          onRoute({
            sample: false,
            view: destination === "shifts" ? "history" : destination,
          });
          return;
        }
        if (!data && !archivedId && archives.length) {
          navigation(
            archives[0].shiftId,
            defaultQuery(),
            onRoute,
            true,
          ).onNavigate(destination);
          return;
        }
        actions.onNavigate(destination);
      }}
    >
      {archiveView ??
        (route.view === "project" ? (
          <RunPage
            api={api.connect.project}
            id={route.runId}
            onFullSuite={(repository) => setModal({ repository })}
            onHistory={actions.onHistory}
          />
        ) : route.view === "home" && loading ? (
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
            <RunList api={api.connect.project} open={openProject} latest />
            <LiveHome
              onOnboard={onboarding}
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
            <RunList api={api.connect.project} open={openProject} />
            <ShiftHistory
              sample={false}
              shifts={history.rows}
              archives={archives}
              onArchive={(id) =>
                onRoute({ sample: true, view: "shift", shiftId: id })
              }
              loading={history.loading}
              onMore={history.more}
              onOpen={(id) =>
                onRoute({ sample: false, view: "shift", shiftId: id })
              }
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
              onRoute({ sample: false, view: "home" });
            }}
          />
        ) : (
          <div role="status">
            {loading ? "Waiting for the runner…" : "Connection lost."}{" "}
            <button type="button" onClick={retry}>
              Retry
            </button>
          </div>
        ))}
      {modal === "launch" && <Connect {...connectProps} mode="launch" />}
      {modal === "cli" && (
        <CliDialog
          runId={route.view === "project" ? route.runId : undefined}
          id={
            archivedId || route.view === "project"
              ? undefined
              : data?.report.shiftId
          }
          onClose={() => setModal(null)}
        />
      )}
    </Shell>
  );
}
