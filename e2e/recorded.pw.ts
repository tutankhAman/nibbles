import { test, expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";

const source = new URL("../dist/preview/Nibbles.html", import.meta.url).href;
const diff: string = JSON.parse(
  readFileSync(
    new URL("../examples/draft/study.json", import.meta.url),
    "utf8",
  ),
).study.finding.patch.diff;
const recovery = JSON.parse(
  readFileSync(
    new URL("../examples/recovery/final.json", import.meta.url),
    "utf8",
  ),
);
const recoveryId: string = recovery.shiftId;
const widths = [1440, 1024, 1023, 876, 875, 800, 681, 680, 375];

function button(page: Page, name: string) {
  return page.getByRole("button", { name, exact: true }).first();
}

async function checkLayout(page: Page) {
  await expect(
    page.locator('nav[aria-label="Workspace"] [aria-current]'),
  ).toHaveCount(1);
  await expect(page.locator('a[download], a[href^="http"]')).toHaveCount(0);
  const layout = await page.evaluate(() => {
    const controls = document.querySelectorAll(
      "button, summary, input, select",
    );
    return {
      overflow: document.documentElement.scrollWidth > innerWidth,
      small: Array.from(controls).filter((element) => {
        const { width, height } = element.getBoundingClientRect();
        return (
          element.getClientRects().length && (width < 43.9 || height < 43.9)
        );
      }).length,
      storage: localStorage.length + sessionStorage.length,
    };
  });
  expect(layout).toEqual({ overflow: false, small: 0, storage: 0 });
}

for (const width of widths) {
  test.describe(`${width}px`, () => {
    test.use({ viewport: { width, height: width < 700 ? 830 : 1000 } });

    test("recorded preview is offline and read-only", async ({
      page,
      context,
    }, testInfo) => {
      const errors: string[] = [];
      context.on("request", (request) => {
        if (!/^(file|data):/.test(request.url()))
          errors.push("External request");
      });
      page.on("pageerror", () => errors.push("Page error"));
      page.on("console", (message) => {
        if (message.type() === "error") errors.push("Console error");
      });
      const act = (name: string) => button(page, name).click();
      const findings = page.locator(".ev-finding-row");
      const viewFindings = page
        .getByText("View findings", { exact: true })
        .first();
      const check = async (tag: string) => {
        await checkLayout(page);
        expect(errors).toEqual([]);
        if (width === 375 || width === 1440) {
          await page.screenshot({
            path: testInfo.outputPath(`${tag}-${width}.png`),
            fullPage: tag !== "detail" && tag !== "proof",
          });
        }
      };

      await page.goto(source);
      await expect(page).toHaveTitle(/Nibbles/i);
      await expect(
        page.getByRole("heading", { name: "Shift activity" }),
      ).toBeVisible();
      await page.evaluate(async () => {
        await document.fonts.ready;
      });
      await check("home");
      await page.keyboard.press("Tab");
      await expect(
        page.getByText("Skip to workspace", { exact: true }),
      ).toBeFocused();

      await page
        .getByRole("button", { name: /Gaps found/ })
        .first()
        .click();
      await expect(findings).toHaveCount(1);
      await expect(page).toHaveURL(/metric=gaps/);
      await check("gaps");
      await findings.first().click();
      await expect(page.locator(".ev-diff")).toBeVisible();
      expect(await page.locator(".ev-diff").textContent()).toBe(diff);
      await check("proof");
      const wrap = button(page, "Wrap lines");
      await expect(wrap).toHaveAttribute("aria-pressed", "true");
      const patch = page.getByRole("region", { name: "Unified test diff" });
      expect(
        await patch.evaluate((node) => node.scrollWidth <= node.clientWidth),
      ).toBe(true);
      await wrap.focus();
      await page.keyboard.press("Space");
      await expect(wrap).toHaveAttribute("aria-pressed", "false");
      if (width === 375) {
        expect(
          await patch.evaluate((node) => node.scrollWidth > node.clientWidth),
        ).toBe(true);
        await page.keyboard.press("Tab");
        await expect(patch).toBeFocused();
        await page.keyboard.press("ArrowRight");
        await expect
          .poll(() => patch.evaluate((node) => node.scrollLeft))
          .toBeGreaterThan(0);
        await page.keyboard.press("Shift+Tab");
        await expect(wrap).toBeFocused();
      }
      await checkLayout(page);
      await page.keyboard.press("Enter");
      await expect(wrap).toHaveAttribute("aria-pressed", "true");
      expect(await patch.textContent()).toBe(diff);

      await act("Back to findings");
      await expect(findings).toHaveCount(1);
      await act("Clear filters");
      await expect(findings).toHaveCount(20);
      await findings.last().focus();
      const previousY = await page.evaluate(() => scrollY);
      await page.keyboard.press("Enter");
      await expect(page.locator(".ev-proof")).toBeVisible();
      await page.goBack();
      await expect(findings).toHaveCount(20);
      await expect
        .poll(async () =>
          Math.abs((await page.evaluate(() => scrollY)) - previousY),
        )
        .toBeLessThan(3);
      await expect(findings.last()).toBeFocused();

      await act("Reports");
      await expect(viewFindings).toBeVisible();
      const usage = page.locator(".ev-usage");
      await expect(
        usage.getByText("Priced estimate", { exact: true }),
      ).toBeVisible();
      await expect(
        usage.getByText("Covered amount", { exact: true }),
      ).toBeVisible();
      await expect(usage).toContainText(
        /\d+ priced · \d+ unpriced · \d+ covered/,
      );
      await expect(usage).toContainText("Final bill unconfirmed");
      await check("report");

      await act("Shifts");
      const lastShift = page.locator(".shift-row").last();
      await expect(lastShift).toBeVisible();
      await check("history");
      await lastShift.click();
      await expect(button(page, "View report")).toBeVisible();
      await check("detail");
      await act("View report");
      await expect(viewFindings).toBeVisible();
      expect(recoveryId).toBeTruthy();
      expect(page.url()).toContain(recoveryId);
      await page.reload();
      await expect(viewFindings).toBeVisible();
      expect(page.url()).toContain(recoveryId);

      await act("Settings");
      await expect(page.getByText("Archive settings")).toBeVisible();
      await expect(
        page.locator(
          "input:enabled:not([readonly]), textarea:enabled:not([readonly]), select:enabled",
        ),
      ).toHaveCount(0);
      await check("settings");
      await act("Exit archive");
      await act("View archived report");
      await expect(viewFindings).toBeVisible();
      expect(
        await page.evaluate(() => localStorage.length + sessionStorage.length),
      ).toBe(0);
      expect(errors).toEqual([]);
    });
  });
}
