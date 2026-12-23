import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Pair } from "./pair";

function renderPair(expired = false) {
  return renderToStaticMarkup(
    <Pair onPair={async () => {}} onSample={() => {}} expired={expired} />,
  );
}

function text(html: string) {
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function attribute(tag: string, name: string) {
  return new RegExp(`\\s${name}="([^"]*)"`, "i").exec(tag)?.[1];
}

test("shows a pairing heading and terminal instructions", () => {
  const html = renderPair();
  const headings = Array.from(
    html.matchAll(/<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]>/gi),
  );
  expect(headings.some(([, body]) => /\bPair\b/i.test(text(body!)))).toBe(true);
  expect(text(html)).toContain("Pair your dashboard");
  expect(text(html)).toContain("press Enter");
  expect(text(html)).toContain("before starting the runner");
  expect(text(html)).toContain("nibbles dashboard");
});

test("renders an accessible password input without a persisted code", () => {
  for (const expired of [false, true]) {
    const html = renderPair(expired);
    const input = html
      .match(/<input\b[^>]*>/gi)
      ?.find((tag) => attribute(tag, "type") === "password");
    expect(input).toBeDefined();
    expect(attribute(input!, "autocomplete")).toBe("off");
    expect(attribute(input!, "value") ?? "").toBe("");
    const id = attribute(input!, "id");
    expect(id).toBeTruthy();
    expect(html).toContain('for="' + id + '"');
    expect(text(html)).toContain("Pairing code");
  }
});

test("offers an enabled View archived report button even when expired", () => {
  for (const expired of [false, true]) {
    const buttons = Array.from(
      renderPair(expired).matchAll(/(<button\b[^>]*>)([\s\S]*?)<\/button>/gi),
    );
    const sample = buttons.find(([, , body]) =>
      /\bView archived report\b/i.test(text(body!)),
    );
    expect(sample).toBeDefined();
    expect(sample![1]).not.toMatch(
      /\sdisabled(?:\s|=|>)|\saria-disabled="true"/i,
    );
  }
});

test("shows expiration status only when expired", () => {
  const expiration = /\b(?:expired|expiration|timed out)\b/i;
  expect(text(renderPair(false))).not.toMatch(expiration);
  expect(text(renderPair(true))).toMatch(expiration);
});
