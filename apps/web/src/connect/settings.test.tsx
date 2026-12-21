import { test, expect } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Settings } from "./settings";
import { initialDraft, type SetupProps } from "../setup";

const defaults: SetupProps = {
  account: { login: "fox", canList: true },
  draft: { ...initialDraft, login: "fox" },
  connected: true,
  checkout: true,
  checks: {},
  onAccount() {},
  onChange() {},
  onSave() {},
  onReconnect() {},
  onCheck() {},
  onLaunch() {},
};
function render(overrides: Partial<SetupProps> = {}) {
  return renderToStaticMarkup(
    <Settings
      state={{ ...defaults, ...overrides }}
      onLogout={() => {}}
      onSetup={() => {}}
      onConfigure={() => {}}
      onRecheck={() => {}}
      saving="saved"
    />,
  );
}
test("settings expose a local account, future scope, provider readiness and explicit actions", () => {
  const html = render();
  for (const label of [
    "Settings",
    "Run defaults",
    "@fox",
    "Recheck",
    "Configure",
    "Sign out",
    "Open setup",
    "Trial module",
    "isWithinInterval",
    "Omega",
    "Tirion",
    "SonarQube",
    "UTC",
    "Docker",
    "Vitest",
    "Local",
  ])
    expect(html).toContain(label);
  expect(html).not.toMatch(
    /type="password"|type="email"|type="submit"|localStorage/,
  );
  expect(html).not.toContain("Start night shift");
});
test("signed-out settings explain terminal authentication without requesting credentials", () => {
  const html = render({ account: null });
  expect(html).toContain("gh auth login");
  expect(html).not.toContain("@fox");
  expect(html).toContain("Check account");
});
test("a failed provider offers concrete repair instructions in place", () => {
  const html = render({
    checks: { runner: { key: "runner", status: "failed" } },
    help: "runner",
  });
  expect(html).toContain("Retry Local runner");
  expect(html).toContain("nibbles runner");
});
