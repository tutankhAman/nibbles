import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SetupProgress } from "./progress";

const steps = ["github", "repository", "checks", "review"] as const;
const labels = ["GitHub", "Repository", "Checks", "Review"];

steps.forEach((step, index) => {
  test(`setup progress at ${step}`, async () => {
    const html = renderToStaticMarkup(
      <SetupProgress step={step} onReturn={() => {}} />,
    );
    const stages: string[] = [];
    const current: number[] = [];
    const values: string[] = [];
    const buttons: { stage: number; name: string | null }[] = [];
    let otherLinks = 0;

    await new HTMLRewriter()
      .on("ol > li", {
        element() {
          stages.push("");
        },
        text({ text }) {
          stages[stages.length - 1] += text;
        },
      })
      .on('[aria-current="step"]', {
        element() {
          current.push(stages.length - 1);
        },
      })
      .on('[role="progressbar"]', {
        element(el) {
          values.push(el.getAttribute("aria-valuenow") ?? "");
        },
      })
      .on("button", {
        element(el) {
          expect(el.hasAttribute("disabled")).toBe(false);
          expect(el.getAttribute("aria-disabled")).not.toBe("true");
          buttons.push({
            stage: stages.length - 1,
            name: el.getAttribute("aria-label"),
          });
        },
      })
      .on('a[href], [role="button"]:not(button)', {
        element() {
          otherLinks++;
        },
      })
      .transform(new Response(html))
      .text();

    expect(stages).toHaveLength(4);
    labels.forEach((label, i) => expect(stages[i]).toContain(label));
    expect(current).toEqual([index]);
    expect(values).toEqual([String(index + 1)]);
    expect(buttons).toEqual(
      labels.slice(0, index).map((label, stage) => ({
        stage,
        name: `Return to ${label}`,
      })),
    );
    expect(otherLinks).toBe(0);
  });
});
