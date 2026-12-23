import { useEffect, useRef, useState } from "react";
import {
  type Onboarding,
  type SetupCommand,
  type SetupInfo,
} from "../../../../packages/setup/src/types";

export function useOnboarding(initial: SetupInfo, api: Onboarding) {
  const [info, setInfo] = useState(initial);
  const [busy, setBusy] = useState<SetupCommand["command"]>();
  const [error, setError] = useState(initial.error ?? "");
  const pending = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      pending.current?.abort();
      pending.current = null;
    },
    [],
  );
  async function run(command: SetupCommand) {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(command.command);
    setError("");
    try {
      const result = await api(command, controller.signal);
      if (controller.signal.aborted) return;
      if (result.error) setError(result.error);
      if (Array.isArray(result.profiles)) {
        setInfo((old) => ({
          ...result,
          diagnostics: result.diagnostics ?? old.diagnostics,
        }));
        if (!result.error) return result;
      } else if (!result.error)
        setError("Couldn’t read setup. Reload the dashboard and retry.");
    } catch {
      if (!controller.signal.aborted)
        setError("Couldn’t update setup. Check your connection and try again.");
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setBusy(undefined);
      }
    }
  }
  return { info, run, error, busy };
}
export type SetupControl = ReturnType<typeof useOnboarding>;
