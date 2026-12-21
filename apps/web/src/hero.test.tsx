import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Hero, type HeroProps } from "./hero";

const measured = { tested: 20, gaps: 1, verified: 1, review: 1 };
const labels = [
  "Mutations tested",
  "Gaps found",
  "Tests verified",
  "Needs review",
];

function render(
  state: HeroProps["state"],
  metrics: HeroProps["metrics"] = measured,
) {
  return renderToStaticMarkup(
    <Hero
      state={state}
      repo="tutankhAman/date-fns"
      date="2026-03-12"
      metrics={metrics}
      onAction={() => {}}
      onSample={() => {}}
      onMetric={() => {}}
    />,
  );
}

function text(html: string) {
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function metricButtons(html: string) {
  const buttons = html
    .split("<button")
    .slice(1)
    .map((part) => part.split("</button>")[0]!);
  const metrics = buttons.filter((button) =>
    labels.some((label) => button.includes(label)),
  );
  expect(metrics).toHaveLength(4);
  return labels.map((label) => {
    const matches = metrics.filter((button) => button.includes(label));
    expect(matches).toHaveLength(1);
    return matches[0]!;
  });
}

test("fresh Home offers connection and a sample report with measured metrics", () => {
  const html = render("sample");
  expect(text(html)).toContain("See how Nibbles catches a missing test.");
  expect(text(html)).toContain("Explore sample report");
  metricButtons(html).forEach((button, index) => {
    expect(text("<button" + button).split(" ")).toContain(
      String([20, 1, 1, 1][index]),
    );
  });
});

for (const [state, action] of [
  ["sample", "Connect repository"],
  ["setup", "Resume setup"],
  ["ready", "Configure night shift"],
  ["running", "View live shift"],
  ["stale", "Reconnect"],
  ["paused", "Resume shift"],
  ["completed", "View report"],
  ["partial", "View report"],
] as const) {
  test(`${state} has one primary action: ${action}`, () => {
    const html = render(state);
    expect(html.match(/class="[^"]*\bprimary-action\b[^"]*"/g)).toHaveLength(1);
    expect(text(html)).toContain(action);
  });
}

test("unknown metrics stay distinct from measured zeroes", () => {
  const unknown = render("completed", {
    tested: null,
    gaps: null,
    verified: null,
    review: null,
  });
  const zero = render("completed", {
    tested: 0,
    gaps: 0,
    verified: 0,
    review: 0,
  });
  for (const button of metricButtons(unknown)) {
    expect(text("<button" + button)).toContain("—");
    expect(button.split(">")[0]).toMatch(
      /\sdisabled(?:=|\s|$)|aria-disabled="true"/,
    );
  }
  for (const button of metricButtons(zero)) {
    expect(text("<button" + button).split(" ")).toContain("0");
    expect(button.split(">")[0]).not.toMatch(
      /\sdisabled(?:=|\s|$)|aria-disabled="true"/,
    );
  }
});

test("partial results never claim an all-clear", () => {
  const copy = text(render("partial", { ...measured, gaps: 0, review: 0 }));
  expect(copy).toContain("Partial");
  expect(copy.toLowerCase()).not.toMatch(/all[ -]clear/);
});

for (const [verified, summary] of [
  [2, "2 tests verified"],
  [1, "1 test verified"],
  [0, "0 tests verified"],
] as const) {
  test(`completed summary says ${summary}`, () => {
    expect(text(render("completed", { ...measured, verified }))).toContain(
      summary,
    );
  });
}

test("completed summary does not report unknown verification as zero", () => {
  expect(
    text(render("completed", { ...measured, verified: null })),
  ).not.toContain("0 tests verified");
});
