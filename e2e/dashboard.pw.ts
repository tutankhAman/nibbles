import { test as base, expect, type Page } from "@playwright/test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";

type Evidence = {
  port: number;
  shiftId: string;
  log: string;
  markdown: string;
  patch: string;
};
type Dashboard = Evidence & { origin: string; issue(): Promise<string> };

const test = base.extend<{ requests: string[] }, { dashboard: Dashboard }>({
  dashboard: [
    async ({}, use) => {
      const child = spawn("bun", ["--no-env-file", "e2e/dashboard-server.ts"], {
        env: { PATH: process.env.PATH, LANG: "C.UTF-8" },
        stdio: ["ignore", "ignore", "ignore", "ipc"],
        serialization: "json",
      });
      const closed = new AbortController();
      const exited = new Promise<number | null>((resolve) => {
        child.once("exit", (code) => {
          closed.abort();
          resolve(code);
        });
        child.once("error", () => {
          closed.abort();
          resolve(null);
        });
      });
      async function receive<T>(): Promise<T> {
        const signal = AbortSignal.any([
          closed.signal,
          AbortSignal.timeout(15000),
        ]);
        try {
          const [body] = await once(child, "message", { signal });
          return body as T;
        } catch {
          throw new Error(
            "Recorded dashboard unavailable. Run bun run build first.",
          );
        }
      }
      try {
        const evidence = await receive<Evidence>();
        const origin = "http://127.0.0.1:" + evidence.port;
        await use({
          ...evidence,
          origin,
          async issue() {
            const waiting = receive<{ code: string }>();
            child.send("issue");
            return (await waiting).code;
          },
        });
      } finally {
        if (!closed.signal.aborted) child.kill("SIGTERM");
        const force = setTimeout(() => child.kill("SIGKILL"), 3000);
        const result = await exited;
        clearTimeout(force);
        expect(result).toBe(0);
      }
    },
    { scope: "worker" },
  ],
  requests: [
    async ({ context, page, dashboard }, use) => {
      const calls: string[] = [];
      let unexpected = 0;
      page.on("pageerror", () => unexpected++);
      page.on("console", (message) => {
        if (
          /content security policy|loading chunk|dynamically imported module/i.test(
            message.text(),
          )
        )
          unexpected++;
      });
      page.on("response", (response) => {
        if (
          new URL(response.url()).pathname.startsWith("/assets/") &&
          !response.ok()
        )
          unexpected++;
      });
      await context.routeWebSocket("**/*", (socket) => {
        unexpected++;
        socket.close();
      });
      await context.route("**/*", (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (
          url.origin !== dashboard.origin ||
          url.username ||
          url.password ||
          /code|token|csrf/i.test(url.search)
        ) {
          unexpected++;
          return route.abort("blockedbyclient");
        }
        if (url.pathname.startsWith("/v1/"))
          calls.push(request.method() + " " + url.pathname);
        return route.continue();
      });
      await page.goto(dashboard.origin);
      await use(calls);
      expect(unexpected).toBe(0);
      expect(calls.some((entry) => /^POST \/v1\/shifts/.test(entry))).toBe(
        false,
      );
    },
    { auto: true },
  ],
});

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true }).first();
const codeField = (page: Page) =>
  page.getByLabel("Pairing code", { exact: true });

async function submit(page: Page, value: string) {
  const field = codeField(page);
  await expect(field).toBeVisible();
  // Avoid Playwright's fill diagnostics putting the one-time value in failure logs.
  await field.evaluate((input: HTMLInputElement, text) => {
    input.value = text;
  }, value);
  await button(page, "Pair dashboard").click();
}

async function enter(page: Page, dashboard: Dashboard) {
  await submit(page, await dashboard.issue());
  await expect(button(page, "Shifts")).toBeVisible();
}

async function exportMatches(page: Page, action: string, expected: string) {
  const next = page.waitForEvent("download");
  await button(page, action).click();
  const result = await next;
  const path = await result.path();
  if (!path) throw new Error("Missing local download");
  expect((await readFile(path)).equals(Buffer.from(expected))).toBe(true);
}

async function openVerified(page: Page) {
  await button(page, "View findings").click();
  await page
    .getByRole("combobox", { name: "Metric", exact: true })
    .selectOption("verified");
  const proof = page.getByRole("button", { name: /^Open proof for / });
  await expect(proof).toHaveCount(1);
  await proof.click();
  await expect(page.locator(".ev-diff")).toBeVisible();
}

test("pairing errors, reload and sign out keep the credential out of browser storage", async ({
  page,
  context,
  dashboard,
}) => {
  await expect(codeField(page)).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(codeField(page)).toBeFocused();
  await submit(page, "not a code");
  await expect(page.getByRole("alert")).toContainText("32-character");
  const valid = await dashboard.issue();
  await submit(page, (valid[0] === "0" ? "1" : "0") + valid.slice(1));
  await expect(page.getByRole("alert")).toContainText("Could not pair");
  expect((await codeField(page).inputValue()) === "").toBe(true);
  await submit(page, valid);
  await expect(button(page, "Shifts")).toBeVisible();
  const credentials = async () =>
    (await context.cookies(dashboard.origin + "/v1/session")).map(
      ({ httpOnly, sameSite, path }) => ({ httpOnly, sameSite, path }),
    );
  expect(await credentials()).toEqual([
    { httpOnly: true, sameSite: "Strict", path: "/v1" },
  ]);
  expect(
    await page.evaluate(() => localStorage.length + sessionStorage.length),
  ).toBe(0);
  await page.reload();
  await expect(codeField(page)).toBeVisible();
  expect(
    await page.evaluate(async () => (await fetch("/v1/status")).status),
  ).toBe(403);
  await submit(page, valid);
  await expect(page.getByRole("alert")).toContainText("Could not pair");
  await enter(page, dashboard);
  await button(page, "Settings").click();
  await button(page, "Sign out").click();
  await expect(codeField(page)).toBeVisible();
  await expect.poll(credentials).toEqual([]);
});

test("sample report and proof stay read-only and exit to pairing without API traffic", async ({
  page,
  requests,
}) => {
  await button(page, "Explore sample report").click();
  await expect(
    page.getByText("Sample workspace", { exact: true }),
  ).toBeVisible();
  await button(page, "Reports").click();
  await expect(page).toHaveURL(/\/sample\/shifts\/[^/]+\/report$/);
  await expect(button(page, "Export report")).toHaveCount(0);
  await openVerified(page);
  await expect(button(page, "Download patch")).toHaveCount(0);
  await button(page, "Shifts").click();
  await page.locator(".shift-row").first().click();
  await expect(button(page, "View report")).toBeVisible();
  await expect(button(page, "Export log")).toHaveCount(0);
  await button(page, "Exit sample").click();
  await expect(codeField(page)).toBeVisible();
  expect(requests).toEqual([]);
});

for (const width of [1440, 375]) {
  test.describe("Recorded runner at " + width + "px", () => {
    test.use({ viewport: { width, height: 900 } });
    test("history, proof and exports match the CLI and verified evidence", async ({
      page,
      dashboard,
      requests,
    }) => {
      await enter(page, dashboard);
      await button(page, "Shifts").click();
      const row = page.locator(".shift-row");
      await expect(row).toHaveCount(1);
      await row.click();
      const path = "/shifts/" + dashboard.shiftId;
      await expect(page).toHaveURL(dashboard.origin + path);
      await exportMatches(page, "Export log", dashboard.log);
      await button(page, "View report").click();
      await expect(page).toHaveURL(dashboard.origin + path + "/report");
      await exportMatches(page, "Export report", dashboard.markdown);
      await openVerified(page);
      expect(await page.locator(".ev-diff").textContent()).toBe(
        dashboard.patch,
      );
      await exportMatches(page, "Download patch", dashboard.patch);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      await page.goBack();
      await expect(
        page.getByRole("combobox", { name: "Metric", exact: true }),
      ).toHaveValue("verified");
      expect(requests).toContain("GET /v1" + path + "/markdown");
      expect(
        requests.some((call) => call.startsWith("GET /v1" + path + "/proof/")),
      ).toBe(true);
    });
  });
}
