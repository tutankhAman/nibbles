import { useEffect, useEffectEvent, useState } from "react";
import { useInfiniteQuery, useQueries, useQuery } from "@tanstack/react-query";
import type { Dashboard } from "./api";
import type { Route } from "../routes";
import type { createSession } from "./session";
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
  retry: () => void;
} {
  const id = "shiftId" in route ? route.shiftId : undefined;
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["snapshot", id ?? "latest"],
    queryFn: ({ signal }) => readSnapshot(api, id, signal),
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
    retry: () => {
      void refetch();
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
  data: Snapshot | null | undefined,
) {
  const findings = route.view === "findings" ? route : undefined;
  const detail = route.view === "proof" ? route : undefined;
  const cursor = data?.report.cursor;
  const revision = data?.report.revision;
  const page = useQuery({
    queryKey: [
      "findings",
      findings?.shiftId,
      findings?.query,
      cursor,
      revision,
    ],
    queryFn: ({ signal }) => {
      if (!findings) throw new Error("Findings route required");
      return api.findings(findings.shiftId, findings.query, signal);
    },
    enabled: findings !== undefined && data != null,
    retry: false,
  });
  const proof = useQuery({
    queryKey: [
      "proof",
      detail?.shiftId,
      detail?.slot,
      detail?.mutationId,
      cursor,
      revision,
    ],
    queryFn: ({ signal }) => {
      if (!detail) throw new Error("Proof route required");
      return api.proof(detail.shiftId, detail.slot, detail.mutationId, signal);
    },
    enabled: detail !== undefined && data != null,
    retry: false,
  });

  return {
    page: findings && data ? page.data : undefined,
    proof: detail && data ? proof.data : undefined,
    error:
      data != null &&
      ((findings !== undefined && page.isError) ||
        (detail !== undefined && proof.isError)),
    retry: () => {
      if (!data) return;
      if (findings) void page.refetch();
      if (detail) void proof.refetch();
    },
  };
}
