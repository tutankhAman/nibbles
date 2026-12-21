import { useEffect, useRef, useState } from "react";
import {
  LaunchSheet,
  type LaunchSettings,
  type LaunchReadiness,
} from "../launch";
import { presetFor, type SetupDraft } from "../setup/model";
import type { ConnectApi } from "./api";
import { authorization } from "./authorize";

type ConfirmLaunchProps = {
  api: ConnectApi;
  draft: SetupDraft;
  onClose: () => void;
  onStarted: (shiftId: string) => void;
};

export function ConfirmLaunch({
  api,
  draft,
  onClose,
  onStarted,
}: ConfirmLaunchProps) {
  const [settings, setSettings] = useState<LaunchSettings>(() =>
    presetFor(draft),
  );
  const [readiness, setReadiness] = useState<LaunchReadiness | null>(null);
  const [startIssue, setStartIssue] = useState<"conflict" | "unknown">();
  const controller = useRef<ReturnType<typeof authorization> | null>(null);
  const current = useRef(settings);
  const started = useRef(false);

  useEffect(() => {
    const approval = authorization(api, setReadiness);
    controller.current = approval;
    queueMicrotask(() => void approval.check(current.current));
    return () => {
      controller.current = null;
      approval.dispose();
    };
  }, [api]);

  function change(next: LaunchSettings) {
    current.current = next;
    controller.current?.reset();
    setStartIssue(undefined);
    setSettings(next);
  }

  async function start(next: LaunchSettings) {
    const approval = controller.current;
    if (!approval || started.current) throw new Error("Launch unavailable");
    setStartIssue(undefined);

    const result = await approval.start(next).catch((error: unknown) => {
      if (controller.current === approval && !started.current)
        setStartIssue("unknown");
      throw error;
    });

    if (controller.current !== approval) throw new Error("Stale launch");
    if (result.kind === "conflict") {
      setStartIssue("conflict");
      throw new Error("Launch conflict");
    }
    started.current = true;
    onStarted(result.shiftId);
  }

  return (
    <LaunchSheet
      settings={settings}
      readiness={readiness}
      startIssue={startIssue}
      onChange={change}
      onCheck={(next) => {
        setStartIssue(undefined);
        void controller.current?.check(next);
      }}
      onStart={start}
      onClose={() => {
        if (!started.current) onClose();
      }}
    />
  );
}
