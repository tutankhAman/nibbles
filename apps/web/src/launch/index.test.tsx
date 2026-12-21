import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { initialDraft, presetFor } from "../setup/model";
import { launchKey, type LaunchProps, type LaunchSettings } from "./model";
import { LaunchSheet } from "./index";

const trial = presetFor(initialDraft);
const night = presetFor({ ...initialDraft, preset: "shift" });
const now = Date.UTC(2026, 11, 21, 19, 45);

function render(
  settings: LaunchSettings,
  overrides: Partial<LaunchProps> = {},
) {
  return renderToStaticMarkup(
    <LaunchSheet
      settings={settings}
      readiness={{ key: launchKey(settings), status: "passed" }}
      now={now}
      onChange={() => {}}
      onCheck={() => {}}
      onStart={() => {}}
      onClose={() => {}}
      {...overrides}
    />,
  );
}

function start(html: string) {
  const control = html.match(/<button[^>]*type="submit"[^>]*>/)?.[0];
  expect(control).toBeDefined();
  return control!;
}

test("the controlled sheet describes the pinned fork and the actual time ceiling", () => {
  const html = render(night);
  expect(html).toMatch(/<dialog\b[^>]*aria-labelledby=/);
  for (const text of [
    "Configure night shift",
    "Trial",
    "Night shift",
    "tutankhAman/date-fns",
    "main",
    "UTC",
    "isWithinInterval",
    "differenceInDays",
    "Duration",
    "Model requests",
    "Token limit",
    "Local patches",
    "Advanced",
    "Expected finish",
    "Start night shift",
    "Check settings",
  ])
    expect(html).toContain(text);
  expect(html).toContain('dateTime="2026-12-22T01:45:00.000Z"');
  expect(html).toContain('value="360"');
  expect(html).toMatch(/finish early/i);
  expect(html).toMatch(/sleep/i);
  expect(html).toMatch(/local runner/i);
  expect(html).not.toMatch(
    /Draft pull requests|Concurrency|Retry limit|Exclusions/i,
  );
  expect(start(html)).not.toContain("disabled");
});

test("the trial preset can run locally without remote permissions", () => {
  const html = render(trial, { draftEnabled: true });
  expect(html).toContain("Run 5-minute trial");
  expect(html).toContain("Configure trial");
  expect(html).not.toContain("Configure night shift");
  expect(html).toContain('value="5"');
  expect(html).toContain('value="256000"');
  expect(html).not.toContain("Draft pull requests");
  expect(start(html)).not.toContain("disabled");
});

test("stale, missing and failed checks remain blocked with safe guidance", () => {
  const stale = render(night, {
    readiness: { key: launchKey(trial), status: "passed" },
  });
  expect(start(stale)).toContain("disabled");
  expect(stale).toContain("Check settings");
  expect(start(render(night, { readiness: null }))).toContain("disabled");
  const key = launchKey(night);
  const blocked = render(night, {
    readiness: { key, status: "failed", reason: "sonar" },
  });
  expect(blocked).toContain("SonarQube");
  expect(blocked).toContain("Retry check");
  expect(start(blocked)).toContain("disabled");
  const running = render(night, { readiness: { key, status: "running" } });
  expect(running).toContain("Checking");
  expect(start(running)).toContain("disabled");
});

test("draft publishing needs both capability and fresh checks", () => {
  const draft = { ...night, output: "draft" as const, prLimit: 1 };
  const unavailable = render(draft);
  expect(unavailable).not.toContain("Draft pull requests");
  expect(start(unavailable)).toContain("disabled");
  expect(unavailable).toContain("Use local patches");
  const allowed = render(draft, { draftEnabled: true });
  expect(allowed).toContain("Draft pull requests");
  expect(allowed).toContain("Draft limit");
  expect(start(allowed)).not.toContain("disabled");
  const stale = render(draft, {
    draftEnabled: true,
    readiness: { key: launchKey(night), status: "passed" },
  });
  expect(start(stale)).toContain("disabled");
});

test("invalid duration is blocked before estimates and checks", () => {
  const html = render({ ...trial, durationSec: 0 });
  expect(start(html)).toContain("disabled");
  expect(html).not.toContain("<time");
  expect(html).toContain('role="alert"');
});

test("error reasons stay on the allowlist and the selected functions are visible", () => {
  const html = render(night, {
    readiness: {
      status: "failed",
      key: launchKey(night),
      reason: "untrusted diagnostic" as never,
    },
  });
  expect(html).not.toContain("untrusted diagnostic");
  expect(html).toContain("The settings check failed.");
  expect(html).toContain(night.modules.join(" · "));
  expect(html).toContain("Up to 6 hr");
});
