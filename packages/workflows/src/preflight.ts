export async function preflight<T>(gate: {
  hasCredential: boolean;
  permitted: boolean;
  baseline: () => Promise<boolean>;
  dispatch: () => Promise<T>;
}) {
  if (gate.hasCredential !== true) {
    return { ok: false, reason: "missing_credential" } as const;
  }
  if (gate.permitted !== true) {
    return { ok: false, reason: "permission_denied" } as const;
  }

  const failed = { ok: false, reason: "baseline_failed" } as const;
  try {
    if ((await gate.baseline()) !== true) return failed;
  } catch {
    return failed;
  }

  return { ok: true, value: await gate.dispatch() } as const;
}
