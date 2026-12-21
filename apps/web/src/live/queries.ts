import { useEffect, useEffectEvent, useState } from "react";
import { useInfiniteQuery, useQueries, useQuery } from "@tanstack/react-query";
import type { Dashboard } from "./api";
import type { Route } from "../routes";
import type { createSession } from "./session";
import { readEvidence, type Refresh } from "./evidence";
import { readSnapshot, type Snapshot } from "./snapshot";
import { watchShift } from "./watch";

export function useLiveSnapshot(
  api: Dashboard,
  session: ReturnType<typeof createSession>,
  route: Route,
): {
  data: Snapshot | null | undefined;
  loading: boolean;
  stale: boolean;
  retry: Refresh;
} {
  const id = "shiftId" in route ? route.shiftId : undefined;
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["snapshot", id ?? "latest"],
    queryFn: ({ signal, client, queryKey }) =>
      readSnapshot(
        api,
        id,
        signal,
        client.getQueryData<Snapshot | null>(queryKey),
      ),
    retry: false,
    refetchInterval: (query) => {
      if (query.state.status === "error") return 2000;
      return id === undefined && query.state.data?.report.ended !== null
        ? 4000
        : false;
    },
    refetchIntervalInBackground: false,
  });
  const activeId =
    data?.report.ended === null ? data.report.shiftId : undefined;
  const [disconnected, setDisconnected] = useState<string | undefined>(
    undefined,
  );

  const start = useEffectEvent((shiftId: string, signal: AbortSignal) => {
    if (!data || data.report.shiftId !== shiftId) return;
    return watchShift({
      id: shiftId,
      after: data.report.cursor,
      signal,
      follow: session.follow,
      connection: (status) => {
        if (!signal.aborted)
          setDisconnected(status === "stale" ? shiftId : undefined);
      },
      refresh: async () => {
        if (signal.aborted) return undefined;
        const next = await refetch({ cancelRefetch: false });
        return !signal.aborted &&
          !next.isError &&
          next.data?.report.shiftId === shiftId
          ? next.data.report.cursor
          : undefined;
      },
    });
  });

  useEffect(() => {
    setDisconnected(undefined);
    if (activeId === undefined) return;
    const controller = new AbortController();
    void start(activeId, controller.signal)?.catch(() => {
      if (!controller.signal.aborted) setDisconnected(activeId);
    });
    return () => controller.abort();
  }, [activeId]);

  return {
    data,
    loading: isLoading,
    stale: isError || (activeId !== undefined && disconnected === activeId),
    retry: async () => {
      const next = await refetch();
      return next.isError ? undefined : next.data;
    },
  };
}

export function useHistory(api: Dashboard, enabled: boolean) {
  const query = useInfiniteQuery({
    queryKey: ["history"],
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) => api.history(pageParam, 25, signal),
    getNextPageParam: (page, _pages, offset) =>
      page.length === 25 ? offset + page.length : undefined,
    enabled,
    refetchInterval: 4000,
    retry: false,
  });

  return {
    rows: query.data?.pages.flat() ?? [],
    loading: query.isFetching,
    more:
      query.hasNextPage && !query.isFetching
        ? () => {
            void query.fetchNextPage();
          }
        : undefined,
    error: query.isError,
    retry: () => {
      void query.refetch();
    },
  };
}

export function useRecent(
  api: Dashboard,
  data: Snapshot | null | undefined,
  enabled: boolean,
) {
  const current = data?.report;
  const history = useQuery({
    queryKey: ["recent", current?.shiftId],
    queryFn: ({ signal }) => api.history(0, 5, signal),
    enabled: enabled && current !== undefined,
    staleTime: 60_000,
    retry: false,
  });
  const ids = [...new Set((history.data ?? []).map((row) => row.shiftId))]
    .filter((id) => id !== current?.shiftId)
    .slice(0, 4);
  const reports = useQueries({
    queries: ids.map((id) => ({
      queryKey: ["report", id],
      queryFn: ({ signal }: { signal: AbortSignal }) => api.report(id, signal),
      enabled,
      staleTime: Infinity,
      retry: false,
    })),
  });

  return current
    ? [
        current,
        ...reports.flatMap((query) => (query.data == null ? [] : [query.data])),
      ]
    : [];
}

export function useEvidence(
  api: Dashboard,
  route: Route,
  data: Snapshot,
  refresh: Refresh,
) {
  const request =
    route.view === "findings" || route.view === "proof" ? route : undefined;
  // Keep a matched snapshot and its evidence mounted through live updates.
  // A different shift, filter, page, slot or mutation gets a separate entry.
  const {
    data: pair,
    isError,
    isFetching,
    refetch,
  } = useQuery({
    queryKey: ["evidence", request],
    queryFn: ({ signal }) => {
      if (!request) throw new Error("Evidence route required");
      return readEvidence(api, request, data, refresh, signal);
    },
    enabled: request !== undefined,
    retry: false,
  });
  const seen = pair?.snapshot.report;
  const behind =
    seen !== undefined &&
    (seen.cursor < data.report.cursor || seen.revision < data.report.revision);
  useEffect(() => {
    if (behind && !isFetching && !isError) void refetch();
  }, [behind, isFetching, isError, refetch]);

  return {
    pair,
    refreshing: pair !== undefined && (behind || isFetching),
    error: isError,
    retry: () => {
      void refetch();
    },
  };
}
