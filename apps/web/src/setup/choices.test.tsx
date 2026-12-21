import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Account, Repository } from "./selection";
import { Checks } from "./readiness";
import { initialDraft, checkKey } from "./model";
import type { SetupProps } from "./index";

const noop = () => {};
const draft = { ...initialDraft, login: "octo" };
const state: SetupProps = {
  draft,
  account: { login: "octo", canList: true },
  connected: true,
  checkout: true,
  checks: {},
  onChange: noop,
  onSave: noop,
  onAccount: noop,
  onCheck: noop,
  onReconnect: noop,
  onLaunch: noop,
};
const shift: SetupProps = { ...state, draft: { ...draft, preset: "shift" } };

function disclosure(html: string, label: string) {
  const details = html.match(/<details\b[^>]*>[\s\S]*?<\/details>/g) ?? [];
  const match = details.find((section) => section.includes(label));
  expect(match).toBeDefined();
  return match!;
}

test("Account shows the detected login and explains access", () => {
  const html = renderToStaticMarkup(<Account state={state} advance={noop} />);
  expect(html).toContain("octo");
  expect(html).toContain("Use this account");
  expect(html).toContain("Switch account");
  const access = disclosure(html, "What can Nibbles access?");
  expect(access).toContain("pull requests");
  expect(access).toContain("repository");
});

test("Account offers GitHub connection for an unknown account", () => {
  const unknown = {
    ...state,
    account: null,
    connected: false,
    draft: { ...draft, login: "" },
  };
  expect(
    renderToStaticMarkup(<Account state={unknown} advance={noop} />),
  ).toContain("Connect GitHub");
});

test("Repository summarizes the selected scope and discloses the test command", () => {
  for (const [selection, requests, tokens] of [
    [state, "3 requests", "256,000 tokens"],
    [shift, "6 requests", "512,000 tokens"],
  ] as const) {
    const html = renderToStaticMarkup(
      <Repository state={selection} advance={noop} />,
    );
    const visible = html.replace(/<details\b[^>]*>[\s\S]*?<\/details>/g, "");
    const status = visible.match(
      /<(\w+)\b[^>]*role="status"[^>]*>([\s\S]*?)<\/\1>/,
    )?.[2];
    expect(status).toContain(requests);
    expect(status).toContain(tokens);
    disclosure(html, "Test command");
  }
});

test("Checks reports required progress for the current draft", () => {
  const passed: SetupProps = {
    ...state,
    checks: { runner: { key: checkKey("runner", draft), status: "passed" } },
  };
  for (const [selection, value, max] of [
    [state, 0, 4],
    [passed, 1, 4],
    [shift, 0, 5],
  ] as const) {
    const html = renderToStaticMarkup(
      <Checks state={selection} advance={noop} />,
    );
    const progress = html.match(
      /<progress\b[^>]*aria-label="Required checks"[^>]*>/,
    )?.[0];
    expect(progress).toContain(`value="${value}"`);
    expect(progress).toContain(`max="${max}"`);
  }
});
