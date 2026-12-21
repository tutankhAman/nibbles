import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { Actions } from "../navigation";
import type { Route } from "../routes";
import type { Dashboard } from "./api";
import { download, logBlob, patchBlob } from "./download";
import type { Refresh } from "./evidence";
import { useEvidence } from "./queries";
import { readWindow, type Snapshot } from "./snapshot";
import { RecordedView } from "./views";

type Props = {
  api: Dashboard;
  route: Route;
  data: Snapshot;
  actions: Actions;
  stale: boolean;
  onRetry: Refresh;
  onBack: (route: Route) => void;
  onDone: () => void;
};

type Operation = "end" | "pause" | "resume";

export function ShiftScreen(props: Props) {
  const { api, route, data, onRetry } = props;
  const { shiftId: id, revision, cursor } = data.report;
  const { pair, refreshing, error, retry } = useEvidence(
    api,
    route,
    data,
    onRetry,
  );
  const [upper, setUpper] = useState<number>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();
  const task = useRef<AbortController | null>(null);

  useEffect(
    () => () => {
      task.current?.abort();
      task.current = null;
    },
    [],
  );

  const windowQuery = useQuery({
    queryKey: ["shift-window", id, upper],
    enabled: upper !== undefined && route.view === "shift",
    queryFn: ({ signal }) => {
      if (upper === undefined) throw new Error("Missing event window");
      return readWindow(api, id, upper, signal);
    },
  });

  const events = upper === undefined ? data.events : (windowQuery.data ?? []);
  const first = events[0]?.seq;
  const latestFirst = data.events[0]?.seq;
  const loading = upper !== undefined && windowQuery.isFetching;

  function run(work: (signal: AbortSignal) => Promise<void>, failure: string) {
    if (task.current) return;
    const controller = new AbortController();
    task.current = controller;
    setBusy(true);
    setMessage(undefined);
    void work(controller.signal)
      .catch(() => {
        if (!controller.signal.aborted) setMessage(failure);
      })
      .finally(() => {
        if (task.current === controller) {
          task.current = null;
          setBusy(false);
        }
      });
  }

  function command(op: Operation) {
    if (props.stale) return;
    run(async (signal) => {
      try {
        const receipt = await api.control(
          id,
          op,
          revision,
          crypto.randomUUID(),
          signal,
        );
        if (!signal.aborted && receipt.kind === "conflict") {
          setMessage(
            "The shift changed before the command was applied. Refresh and try again.",
          );
        }
      } finally {
        if (!signal.aborted) await onRetry();
      }
    }, "The command outcome is uncertain. Refresh the shift before trying again.");
  }

  function refresh() {
    run(async () => {
      if (!(await onRetry())) throw new Error("Snapshot unavailable");
    }, "Could not refresh this shift. Check the runner and try again.");
  }

  const failure = error && (
    <div role="alert" className="live-tools">
      {pair
        ? "Could not update evidence. Showing the last confirmed version."
        : "Could not load the requested evidence."}
      <button type="button" onClick={retry}>
        Retry evidence
      </button>
    </div>
  );
  if (failure && !pair) return failure;
  return (
    <>
      {failure}
      {refreshing && !error && <p role="status">Updating evidence…</p>}
      {upper !== undefined && windowQuery.isError && (
        <div role="alert" className="live-tools">
          Could not load the event window.
          <button
            type="button"
            disabled={loading}
            onClick={() => void windowQuery.refetch()}
          >
            Retry events
          </button>
        </div>
      )}
      {message && (
        <div role="alert" className="live-tools">
          {message}
          <button type="button" disabled={busy} onClick={refresh}>
            Retry refresh
          </button>
        </div>
      )}
      {loading && <p role="status">Loading events…</p>}
      <RecordedView
        {...props}
        onRetry={refresh}
        data={pair?.snapshot ?? { ...data, events }}
        page={pair?.page}
        proof={pair?.proof}
        stale={props.stale || refreshing || error}
        busy={busy || loading}
        {...(!loading && first !== undefined && first > 1
          ? { onOlder: () => setUpper(first - 1) }
          : {})}
        {...(!loading && upper !== undefined && windowQuery.data !== undefined
          ? {
              onLater: () =>
                setUpper(
                  latestFirst !== undefined && latestFirst <= upper + 1
                    ? undefined
                    : upper + 300,
                ),
            }
          : {})}
        {...(upper !== undefined
          ? { onLatest: () => setUpper(undefined) }
          : {})}
        onCommand={command}
        onLog={() =>
          run(async (signal) => {
            const blob = await logBlob(api, id, cursor, signal);
            if (!signal.aborted) download(blob, `shift-${id}.jsonl`);
          }, "Could not download the log. Try the download again.")
        }
        onPatch={(verified) =>
          run(async (signal) => {
            const blob = patchBlob(verified);
            if (!signal.aborted)
              download(blob, `shift-${id}-${verified.mutationId}.patch`);
          }, "Could not download a verified patch. Refresh the evidence and try again.")
        }
        onMarkdown={() =>
          run(async (signal) => {
            const markdown = await api.markdown(data.report, signal);
            if (!signal.aborted) {
              download(
                new Blob([markdown], { type: "text/markdown;charset=utf-8" }),
                `shift-${id}.md`,
              );
            }
          }, "Could not export this version. Refresh the report and try again.")
        }
      />
    </>
  );
}
