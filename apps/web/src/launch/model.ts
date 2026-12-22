import type { Plan } from "../../../../packages/contracts/src";
import { type CheckId, modules } from "../setup/model";

export type LaunchSettings = Omit<Plan, "version" | "target">;

export type LaunchReadiness = {
  key: string;
  status: "running" | "passed" | "failed";
  reason?: CheckId;
};

export type LaunchProps = {
  settings: LaunchSettings;
  readiness: LaunchReadiness | null;
  onChange: (settings: LaunchSettings) => void;
  onCheck: (settings: LaunchSettings, key: string) => void;
  onClose: () => void;
  onStart: (settings: LaunchSettings) => void | Promise<void>;
  startIssue?: "conflict" | "unknown";
  draftEnabled?: boolean;
  now?: number;
};

export function launchKey(s: LaunchSettings): string {
  return JSON.stringify([
    s.mode,
    s.output,
    s.modules,
    s.timezones,
    s.regionalModules,
    s.durationSec,
    s.requestLimit,
    s.tokenLimit,
    s.prLimit,
  ]);
}

function integer(value: number, min: number, max: number): boolean {
  return Number.isInteger(value) && value >= min && value <= max;
}

function validModules(names: string[]): boolean {
  return (
    Array.isArray(names) &&
    names.length >= 1 &&
    names.length <= 300 &&
    new Set(names).size === names.length &&
    Array.from(names).every((name) => modules.some((item) => item === name))
  );
}

function validZone(zone: string): boolean {
  if (typeof zone !== "string" || !/^[A-Za-z][A-Za-z0-9_+/-]{0,63}$/.test(zone))
    return false;
  try {
    return Boolean(
      new Intl.DateTimeFormat("en", { timeZone: zone }).resolvedOptions()
        .timeZone,
    );
  } catch {
    return false;
  }
}

export function problem(
  s: LaunchSettings,
  draftEnabled = false,
): string | null {
  if (s.mode !== "trial" && s.mode !== "shift")
    return "Choose a trial or shift";
  if (s.onUncertainModel !== undefined || s.onForkUnavailable !== undefined)
    return "Use a CLI plan to enable local scans after a service failure";
  if (s.output !== "local" && s.output !== "draft")
    return "Choose local or draft output";
  if (s.output === "draft" && draftEnabled !== true)
    return "Draft output is unavailable";
  if (!validModules(s.modules))
    return "Choose one or more supported modules without duplicates";
  const regional = s.regionalModules;
  if (
    regional !== undefined &&
    (!validModules(regional) ||
      !regional.every((name) => s.modules.includes(name)))
  )
    return "Choose a unique regional subset of the selected modules";
  const zones = s.timezones;
  if (!Array.isArray(zones) || zones.length < 1 || zones.length > 64)
    return "Choose 1 to 64 time zones";
  if (!Array.from(zones).every(validZone)) return "Enter valid time zones";
  if (new Set(zones.map((zone) => zone.toLowerCase())).size !== zones.length)
    return "Remove duplicate time zones";
  if (!integer(s.durationSec, 1, 86400))
    return "Choose a duration between one second and 24 hours.";
  if (!integer(s.requestLimit, 1, 10000)) return "Enter 1 to 10,000 requests.";
  if (!integer(s.tokenLimit, 1, 1_000_000_000))
    return "Enter 1 to 1,000,000,000 tokens.";
  if (!integer(s.prLimit, 0, 5)) return "Choose up to 5 drafts.";
  if (s.output === "local" && s.prLimit !== 0)
    return "Local output requires a PR limit of zero";
  if (s.output === "draft" && s.prLimit < 1)
    return "Draft output requires at least one PR";
  if (s.mode === "trial") {
    if (s.modules.length !== 1 || zones.length !== 1 || s.output !== "local")
      return "Trials require one module, one time zone and local output";
    if (s.durationSec > 300 || s.requestLimit > 3)
      return "Trials allow up to 5 minutes and 3 requests.";
  }
  return null;
}

export function launchStatus(
  settings: LaunchSettings,
  readiness: LaunchReadiness | null,
  draftEnabled = false,
): "invalid" | "pending" | LaunchReadiness["status"] {
  if (problem(settings, draftEnabled)) return "invalid";
  if (!readiness || readiness.key !== launchKey(settings)) return "pending";
  return readiness.status;
}

export function withScope(
  settings: LaunchSettings,
  selected: string[],
): LaunchSettings {
  const { regionalModules, ...rest } = settings;
  const next = { ...rest, modules: [...selected] };
  if (!regionalModules && settings.timezones.length === 1) return next;
  const eligible = regionalModules ?? settings.modules;
  const retained = eligible.filter((module) => selected.includes(module));
  if (retained.length === 0) {
    return { ...next, timezones: settings.timezones.slice(0, 1) };
  }
  if (
    !regionalModules &&
    retained.length === selected.length &&
    retained.every((module, index) => module === selected[index])
  ) {
    return next;
  }
  return { ...next, regionalModules: retained };
}

export async function startAndClose(
  {
    settings,
    onStart,
    onClose,
  }: Pick<LaunchProps, "settings" | "onStart" | "onClose">,
  dialog: Pick<HTMLDialogElement, "open" | "isConnected" | "close">,
): Promise<boolean> {
  try {
    await onStart(settings);
  } catch {
    return false;
  }
  if (dialog.isConnected && dialog.open) {
    dialog.close();
    onClose();
  }
  return true;
}
