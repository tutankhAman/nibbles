import { test, expect } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
  Setup,
  type SetupProps,
  checkIds,
  checkKey,
  initialDraft,
  type SetupDraft,
} from "./index";

function fixture(
  step: SetupDraft["step"],
  preset: SetupDraft["preset"] = "trial",
): SetupProps {
  const draft = { ...initialDraft, login: "fox", step, preset };
  return {
    draft,
    account: { login: "fox", canList: true },
    checkout: true,
    connected: true,
    checks: Object.fromEntries(
      checkIds.map((id) => [
        id,
        { key: checkKey(id, draft), status: "passed" },
      ]),
    ),
    onAccount: () => {},
    onChange: () => {},
    onSave: () => {},
    onCheck: () => {},
    onReconnect: () => {},
    onLaunch: () => {},
  };
}
function render(props: SetupProps) {
  return renderToStaticMarkup(<Setup {...props} />);
}
function button(html: string, label: string) {
  const markup = html
    .match(/<button\b[^>]*>[\s\S]*?<\/button>/g)
    ?.find((part) => part.includes(label));
  expect(markup).toBeDefined();
  return markup!;
}
function words(html: string) {
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

test("four guided steps share a heading, active indicator and draft exit", () => {
  for (const step of ["github", "repository", "checks", "review"] as const) {
    const html = render(fixture(step));
    expect(html).toContain("nibbles");
    expect(html.match(/aria-current="step"/g)).toHaveLength(1);
    expect(html).toMatch(/<h1\b[^>]*tab[Ii]ndex="-1"/);
    expect(words(html)).toContain("Save and exit");
    if (step !== "github") button(html, "Back");
  }
});
test("account selection distinguishes signed out, no listing access and ready", () => {
  const props = fixture("github");
  const signedOut = render({ ...props, account: null });
  button(signedOut, "Connect GitHub");
  expect(signedOut).not.toContain("Use this account");
  const restricted = render({
    ...props,
    account: { login: "fox", canList: false },
  });
  expect(button(restricted, "Use this account")).toContain("disabled");
  button(restricted, "Switch account");
  const html = render(props);
  expect(html).toContain("fox");
  expect(button(html, "Use this account")).not.toContain("disabled");
  expect(html).not.toContain('type="password"');
});
test("repository exposes the only personal fork, pinned test command and presets", () => {
  const props = fixture("repository");
  const html = render(props);
  const text = words(html);
  for (const item of [
    "tutankhAman/date-fns",
    "main",
    "vitest run",
    "Trial",
    "Night shift",
    "isWithinInterval",
    "differenceInDays",
  ])
    expect(text).toContain(item);
  expect(html).not.toMatch(/type="search"/);
  expect(text).toContain("Local checkout ready");
  expect(button(html, "Continue")).not.toContain("disabled");
  const missing = render({ ...props, checkout: false });
  expect(missing).toContain("bun run nibbles prepare");
  expect(missing).not.toContain("Local checkout ready");
  expect(button(missing, "Recheck checkout")).not.toContain("disabled");
  expect(
    button(
      render({ ...props, checkout: false, checkoutBusy: true }),
      "Checking…",
    ),
  ).toContain("disabled");
  expect(button(render({ ...props, checkout: false }), "Continue")).toContain(
    "disabled",
  );
  expect(html).not.toContain("date-fns/date-fns");
});
test("checks offer named repairs while only required failures block review", () => {
  const props = fixture("checks");
  props.checks.github!.status = "failed";
  props.checks.sonar!.status = "failed";
  const html = render(props);
  for (const name of [
    "Local runner",
    "Omega workflow",
    "Tirion",
    "Baseline tests",
    "GitHub",
    "SonarQube",
  ])
    expect(words(html)).toContain(name);
  expect(html).toMatch(/aria-label="Fix SonarQube/);
  expect(html).toMatch(/aria-label="Retry SonarQube/);
  expect(html).toContain('aria-live="polite"');
  expect(button(html, "Continue")).not.toContain("disabled");
  props.checks.runner!.status = "running";
  expect(button(render(props), "Continue")).toContain("disabled");
});
test("trial review discloses local scope, ceilings and edit actions", () => {
  const props = fixture("review");
  const html = render(props);
  const text = words(html);
  for (const label of [
    "tutankhAman/date-fns",
    "main",
    "isWithinInterval",
    "5 minutes",
    "3 requests",
    "256,000 tokens",
    "Local",
  ])
    expect(text).toContain(label);
  expect(html.match(/aria-label="Edit /g)?.length).toBeGreaterThanOrEqual(3);
  button(html, "Save and go to dashboard");
  expect(button(html, "Run 5-minute trial")).not.toContain("disabled");
  const offline = render({ ...props, connected: false });
  button(offline, "Reconnect");
  expect(button(offline, "Run 5-minute trial")).toContain("disabled");
});
test("night review explicitly caps time and shows both modules", () => {
  const props = fixture("review", "shift");
  const html = render(props);
  for (const item of [
    "6 hours",
    "6 requests",
    "512,000 tokens",
    "isWithinInterval",
    "differenceInDays",
  ])
    expect(words(html)).toContain(item);
  button(html, "Start night shift");
  props.checks.sonar!.status = "failed";
  expect(render(props)).not.toContain("Start night shift");
});
test("the current account can return from an edit without reauthorizing", () => {
  const props = fixture("github");
  props.draft.editing = true;
  button(render(props), "Back");
  expect(render({ ...props, account: null })).not.toContain("Back");
  expect(
    render({ ...props, account: { login: "someone-else", canList: true } }),
  ).not.toContain("Back");
});
