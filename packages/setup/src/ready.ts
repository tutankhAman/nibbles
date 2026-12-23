import type { SetupInfo } from "./types";
export function providerReady(info: SetupInfo) {
  if (!info.profiles.length) return info.legacy;
  return [info.defaultId, ...Object.values(info.overrides)].every((id) =>
    info.profiles.some((p) => p.id === id && p.tested),
  );
}
