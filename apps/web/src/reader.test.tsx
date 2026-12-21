import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { reviewedSamples } from "../sample-data";
import { SampleWorkspace } from "./reader";
import type { Route } from "./routes";
import type { Sample } from "./sample";

const samples = reviewedSamples();
const [sample, other] = samples;
const { shiftId } = sample.status;
const proof = sample.proofs.find(
  (p) => p.finding?.proof.verdict === "verified",
)!;
const { slot, mutationId } = proof;
const query = { offset: 0, limit: 25 };
const detail = {
  sample: true,
  view: "proof",
  shiftId,
  slot,
  mutationId,
  query,
} as const;
const unexpected = () => {
  throw new Error("Unexpected navigation during SSR");
};

function render(route: Route, data: readonly Sample[] = samples) {
  const html = renderToStaticMarkup(
    <SampleWorkspace
      samples={data}
      route={route}
      onRoute={unexpected}
      onExit={unexpected}
    />,
  );
  expect(html).not.toMatch(/href="(?:https?:|\/\/)|<a\b[^>]*\bdownload\b/i);
  for (const [control] of html.matchAll(
    /<(button|a)\b[^>]*>[\s\S]*?<\/\1>/gi,
  )) {
    const label = control.replace(/<[^>]+>/g, " ").trim();
    expect(label).not.toMatch(
      /^(?:download|export|run|launch|spend|write|start (?:a |new )?shift)\b/i,
    );
    expect(control).not.toMatch(
      /(?:aria-label|title)="(?:download|export|run|launch|spend|write)\b/i,
    );
  }
  return html;
}

const views: [Route, string, RegExp][] = [
  [{ sample: true, view: "home" }, "Home", /Shift activity/i],
  [{ sample: true, view: "history" }, "Shifts", /date-fns/i],
  [{ sample: true, view: "shift", shiftId }, "Shifts", /date-fns/i],
  [
    { sample: true, view: "findings", shiftId, query },
    "Findings",
    /isWithinInterval|\b20\b/,
  ],
  [detail, "Findings", /isWithinInterval/],
  [{ sample: true, view: "report", shiftId }, "Reports", /\d+(?:\.\d+)?\s*%/],
  [{ sample: true, view: "settings" }, "Settings", /settings/i],
];

for (const [route, active, content] of views) {
  test(`read-only sample ${route.view}`, () => {
    const html = render(route);
    expect(html).toContain("Sample workspace");
    expect(html).toContain("Exit sample");
    expect(html).not.toContain("Sample unavailable");
    const current = html.match(/<button\b[^>]*aria-current="page"[^>]*>/g);
    expect(current).toHaveLength(1);
    expect(current![0]).toContain(`aria-label="${active}"`);
    const main = html
      .split("<main")[1]!
      .split("</main>")[0]!
      .replace(/<[^>]+>/g, " ");
    expect(main).toMatch(content);
    if (route.view === "home")
      expect(main).toMatch(/date-fns|isWithinInterval|\b20\b/i);
    if (route.view === "proof") expect(main).toMatch(/\btest(?:s|ing)?\b/i);
  });

  test(`reject non-sample ${route.view}`, () => {
    const html = render({ ...route, sample: false });
    expect(html).not.toMatch(
      /isWithinInterval|date-fns|Shift activity|aria-current="page"/i,
    );
    expect(html).not.toContain(shiftId);
  });
}

const invalid: [string, Route, readonly Sample[]][] = [
  ["cross-shift proof", detail, [{ ...sample, proofs: other.proofs }]],
  ["invalid slot", { ...detail, slot: Number.MAX_SAFE_INTEGER }, samples],
  [
    "unknown shift",
    {
      sample: true,
      view: "shift",
      shiftId: "00000000-0000-4000-8000-000000000000",
    },
    samples,
  ],
  ["empty samples", { sample: true, view: "home" }, []],
];
for (const [name, route, data] of invalid) {
  test(`fail closed: ${name}`, () => {
    const html = render(route, data);
    expect(html).toContain("Sample unavailable");
    expect(html).toMatch(
      /<button\b[^>]*>(?:(?!<\/button>)[\s\S])*Exit sample\s*<\/button>/,
    );
    expect(html).not.toMatch(/isWithinInterval|Shift activity/);
  });
}
