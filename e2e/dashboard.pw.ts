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
type Dashboard = Evidence & {
  origin: string;
  issue(): Promise<string>;
  launch(): Promise<string>;
  advance(): Promise<number>;
};

type Flow =
  "provider" | "recorded" | "save" | "conflict" | "advance" | "control";
const test = base.extend<{
  flow: Flow;
  requests: string[];
  dashboard: Dashboard;
}>({
  flow: ["recorded", { option: true }],
  dashboard: [
    async ({ flow }, use) => {
      const child = spawn(
        "bun",
        ["--no-env-file", "e2e/dashboard-server.ts", flow],
        {
          env: { PATH: process.env.PATH, LANG: "C.UTF-8" },
          stdio: ["ignore", "ignore", "ignore", "ipc"],
          serialization: "json",
        },
      );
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
          async launch() {
            const waiting = receive<{ file: string }>();
            child.send("launch");
            return (await waiting).file;
          },
          async issue() {
            const waiting = receive<{ code: string }>();
            child.send("issue");
            return (await waiting).code;
          },
          async advance() {
            const waiting = receive<{ cursor: number }>();
            child.send("advance");
            return (await waiting).cursor;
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
    { scope: "test" },
  ],
  requests: [
    async ({ context, page, dashboard, flow }, use) => {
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
      await page.goto(dashboard.origin + "/pair");
      await use(calls);
      expect(unexpected).toBe(0);
      const writes = calls.filter((entry) =>
        entry.startsWith("POST /v1/shifts"),
      );
      if (flow === "control")
        expect(writes).toEqual([
          "POST /v1/shifts/" + dashboard.shiftId + "/commands",
        ]);
      else
        expect(writes).toEqual(
          flow === "conflict" ? ["POST /v1/shifts", "POST /v1/shifts"] : [],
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

test("reload and localhost reuse a paired session until sign out", async ({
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
  await submit(page, "Pairing code · " + valid);
  await expect(button(page, "Shifts")).toBeVisible();
  const credentials = async () =>
    (await context.cookies(dashboard.origin + "/v1/session")).map(
      ({ httpOnly, sameSite, path }) => ({ httpOnly, sameSite, path }),
    );
  expect(await credentials()).toEqual([
    { httpOnly: true, sameSite: "Strict", path: "/v1" },
  ]);
  const stored = await page.evaluate(() =>
    JSON.stringify([localStorage, sessionStorage]),
  );
  expect(stored.includes(valid)).toBe(false);
  expect(
    stored.includes(
      (await context.cookies(dashboard.origin + "/v1/session"))[0].value,
    ),
  ).toBe(false);
  await page.reload();
  await expect(button(page, "Shifts")).toBeVisible();
  const alias = dashboard.origin.replace("127.0.0.1", "localhost") + "/";
  await page.route(alias, (route) => route.continue(), { times: 1 });
  await page.goto(alias);
  await expect(page).toHaveURL(dashboard.origin + "/");
  await expect(button(page, "Shifts")).toBeVisible();
  await expect(page.locator(".brand")).toHaveText("nibbles");
  await expect(page.locator(".brand-mark")).toHaveCSS(
    "background-image",
    /data:image\/svg/,
  );
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute(
    "href",
    /^data:image\/svg/,
  );
  expect(
    await page.evaluate(async () => (await fetch("/v1/status")).status),
  ).toBe(403);
  await button(page, "Settings").click();
  await button(page, "Sign out").click();
  await expect(codeField(page)).toBeVisible();
  await expect.poll(credentials).toEqual([]);
  await page.goto(dashboard.origin + "/pair");
  await expect(codeField(page)).toBeVisible();
  expect(
    await page.evaluate(() => localStorage.length + sessionStorage.length),
  ).toBe(0);
  await submit(page, valid);
  await expect(page.getByRole("alert")).toContainText("Could not pair");
});

test("sample report and proof stay read-only and exit to pairing without API traffic", async ({
  page,
  requests,
}) => {
  await button(page, "View archived report").click();
  await expect(page.getByText("Shift archive", { exact: true })).toBeVisible();
  await button(page, "Reports").click();
  await expect(page).toHaveURL(/\/sample\/shifts\/[^/]+\/report$/);
  await expect(button(page, "Export report")).toHaveCount(0);
  await expect(page.getByText("Cleanup verified after restart")).toBeVisible();
  await expect(page.locator(".ev-usage")).toContainText("Muse Ember 1.1");
  await page
    .getByRole("button", {
      name: /Returns the first index when two dates are equally close/,
    })
    .first()
    .click();
  await expect(page.locator(".ev-diff")).toBeVisible();
  await expect(button(page, "Download patch")).toHaveCount(0);
  await button(page, "Shifts").click();
  await page.locator(".shift-row").first().click();
  await expect(button(page, "View report")).toBeVisible();
  await expect(button(page, "Export log")).toHaveCount(0);
  await button(page, "Connect live runner").click();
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
      const shifts = page.locator(".shift-row");
      const row = shifts.filter({ hasNotText: "Archived" });
      await expect(shifts.filter({ hasText: "Archived" })).toHaveCount(4);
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

test.describe("Shift commands", () => {
  test.use({ flow: "control" });
  test("a conflict keeps controls locked through the snapshot refresh", async ({
    page,
    dashboard,
  }) => {
    await enter(page, dashboard);
    await button(page, "View live shift").click();
    const pause = button(page, "Pause shift");
    await expect(pause).toBeEnabled();
    const release = Promise.withResolvers<void>();
    const url =
      dashboard.origin + "/v1/shifts/" + dashboard.shiftId + "/report";
    await page.route(
      url,
      async (route) => {
        await release.promise;
        await route.continue();
      },
      { times: 1 },
    );
    // Browser connectivity and the loopback runner can change independently.
    await page.evaluate(() => globalThis.dispatchEvent(new Event("offline")));
    const refresh = page.waitForRequest(url, { timeout: 6000 });
    try {
      await pause.click();
      await refresh;
      await expect(
        page.getByText(/The shift changed before the command/),
      ).toBeVisible();
      await expect(pause).toBeDisabled({ timeout: 1500 });
      await expect(button(page, "End shift")).toBeDisabled();
      await expect(button(page, "Retry refresh")).toBeDisabled({
        timeout: 1500,
      });
    } finally {
      release.resolve();
      await page.evaluate(() => globalThis.dispatchEvent(new Event("online")));
    }
    await expect(pause).toBeEnabled();
    await expect(button(page, "Retry refresh")).toBeEnabled();
  });
});

test.describe("Live evidence", () => {
  test.use({ flow: "advance" });
  test.beforeEach(async ({ page, dashboard }) => {
    await enter(page, dashboard);
    await expect(button(page, "View live shift")).toBeVisible();
    await button(page, "Reports").click();
    await expect(button(page, "View findings")).toBeVisible();
  });

  test("a post-shift observation refreshes the open report before showing findings", async ({
    page,
    dashboard,
  }) => {
    await dashboard.advance();
    await expect(button(page, "Done reviewing")).toBeVisible();
    const cursor = await dashboard.advance();
    const refreshed = page.waitForResponse(
      dashboard.origin + "/v1/shifts/" + dashboard.shiftId + "/report",
    );
    await button(page, "View findings").click();
    await expect(
      page.getByRole("group", { name: "Filter findings" }),
    ).toBeVisible();
    expect((await (await refreshed).json()).cursor).toBe(cursor);
  });

  test("a late publication cannot silently change a Markdown download", async ({
    page,
    dashboard,
  }) => {
    await dashboard.advance();
    await expect(button(page, "Done reviewing")).toBeVisible();
    // Advance after the click has captured the displayed version. Otherwise
    // a finishing snapshot refresh can legitimately display the new cursor first.
    let cursor = 0;
    await page.route(
      "**/v1/shifts/*/markdown",
      async (route) => {
        cursor = await dashboard.advance();
        await route.continue();
      },
      { times: 1 },
    );
    let downloads = 0;
    page.on("download", () => downloads++);
    await button(page, "Export report").click();
    const warning = page.getByText(/Could not export this version/);
    await expect(warning).toBeVisible();
    expect(downloads).toBe(0);

    const refreshed = page.waitForResponse(
      dashboard.origin + "/v1/shifts/" + dashboard.shiftId + "/report",
    );
    await button(page, "Refresh report").click();
    expect((await (await refreshed).json()).cursor).toBe(cursor);
    await expect(warning).toHaveCount(0);
    const downloaded = page.waitForEvent("download");
    await button(page, "Export report").click();
    const file = await (await downloaded).path();
    if (!file) throw new Error("Missing refreshed report");
    expect(await readFile(file, "utf8")).toContain(`Cursor ${cursor}`);
    expect(downloads).toBe(1);
  });

  for (const screen of ["findings", "proof"]) {
    test(`a live refresh keeps ${screen} focus and disclosure state`, async ({
      page,
      dashboard,
    }) => {
      const proof = screen === "proof";
      const focus = proof
        ? page.getByText("Evidence identifiers", { exact: true })
        : page.getByRole("combobox", { name: "Metric", exact: true });
      if (proof) {
        await openVerified(page);
        await focus.click();
      } else {
        await button(page, "View findings").click();
        await focus.focus();
      }
      await expect(focus).toBeFocused();
      const url =
        dashboard.origin +
        "/v1/shifts/" +
        dashboard.shiftId +
        (proof ? "/proof/**" : "/findings**");
      const release = Promise.withResolvers<void>();
      await page.route(url, async (route) => {
        await release.promise;
        await route.fallback();
      });
      const pending = page.waitForRequest(url);
      const updated = page.waitForResponse(url);
      const cursor = await dashboard.advance();
      try {
        await pending;
        await expect(focus).toBeFocused();
        if (proof) await expect(button(page, "Download patch")).toHaveCount(0);
      } finally {
        release.resolve();
      }
      expect((await (await updated).json()).cursor).toBe(cursor);
      if (proof) {
        await expect(button(page, "Download patch")).toBeVisible();
        await expect(page.locator(".ev-digests[open]")).toBeVisible();
      }
      await expect(focus).toBeFocused();
    });
  }
});

async function step(page: Page, n: number) {
  await expect(
    page.getByRole("progressbar", { name: "Setup progress" }),
  ).toHaveAttribute("aria-valuenow", String(n));
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
}

async function startSetup(page: Page, dashboard: Dashboard) {
  await enter(page, dashboard);
  await button(page, "Connect repository").click();
  await step(page, 1);
  await expect(page.getByText("@nibbles-test", { exact: true })).toBeVisible();
  await button(page, "Use this account").click();
  await step(page, 2);
  await button(page, "Advanced date-fns agent presets").click();
}

async function reviewTrial(page: Page, module: string) {
  await button(page, "Continue").click();
  await step(page, 3);
  await expect(button(page, "Continue")).toBeEnabled();
  await button(page, "Continue").click();
  await step(page, 4);
  await expect(page.getByRole("region", { name: "Run summary" })).toContainText(
    module,
  );
}

test.describe("Guided setup with simulated checks", () => {
  test.use({ flow: "save", viewport: { width: 375, height: 830 } });
  test("full onboarding verifies all six integrations", async ({
    page,
    dashboard,
  }) => {
    await enter(page, dashboard);
    await button(page, "Set up a run").click();
    await step(page, 1);
    await button(page, "Use this account").click();
    await step(page, 2);
    await page.getByLabel("GitHub repository").fill("demo/tools");
    await button(page, "Advanced date-fns agent presets").click();
    await button(page, "Continue").click();
    await step(page, 3);
    for (const name of [
      "Local runner",
      "Omega workflow",
      "Tirion",
      "Baseline tests",
      "GitHub PR permission",
      "SonarQube project",
    ])
      await expect(page.getByText(name, { exact: true })).toBeVisible();
    await expect(page.locator(".setup-check-passed")).toHaveCount(5);
    await button(page, "Retry Baseline tests").click();
    await expect(page.locator(".setup-check-passed")).toHaveCount(6);
    await button(page, "Continue").click();
    await step(page, 4);
  });
  for (const night of [false, true])
    test(
      "all six checks lead to live repository " +
        (night ? "night shift" : "trial"),
      async ({ page, dashboard }) => {
        await enter(page, dashboard);
        await expect(button(page, "Quick repository check")).toHaveCount(0);
        await button(page, "Set up a run").click();
        await step(page, 1);
        await button(page, "Use this account").click();
        await page
          .getByLabel("GitHub repository")
          .fill("https://github.com/demo/tools");
        await button(page, "Set up repository").click();
        await step(page, 2);
        await expect(page.getByLabel("Test scope")).toHaveValue("");
        await expect(page.getByRole("radio", { name: /Trial/ })).toBeChecked();
        if (night)
          await page.getByRole("radio", { name: /Night shift/ }).click();
        await button(page, "Continue").click();
        await step(page, 3);
        await expect(page.locator(".setup-check-passed")).toHaveCount(6);
        await expect(page.getByText(/2 of 2 test files ran/)).toBeVisible();
        await button(page, "Continue").click();
        await step(page, 4);
        await expect(page.getByText(/demo\/tools/)).toBeVisible();
        await button(
          page,
          night ? "Start 6-hour night shift" : "Start 5-minute trial",
        ).click();
        await expect(page).toHaveURL(/\/runs\/bb0e5809-/);
        await expect(
          page.getByText("Preparing isolated checkout"),
        ).toBeVisible();
        await expect(
          page.getByText(night ? /6-hour night shift ·/ : /5-minute trial ·/),
        ).toBeVisible();
        await button(page, "Shifts").click();
        await page.getByRole("button", { name: /Open live run/ }).click();
        await expect(button(page, "End shift")).toBeVisible();
        await expect(
          page.getByRole("heading", { name: "Testing tools." }),
        ).toBeVisible();
        await expect(
          page.getByRole("heading", { name: "Shift activity" }),
        ).toBeVisible();
        await button(page, "Survived: 0").click();
        await expect(button(page, "Survived")).toHaveAttribute(
          "aria-pressed",
          "true",
        );
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true);
        await button(page, "End shift").click();
        if (night) {
          await expect(
            page.getByText("Verified test saved for review"),
          ).toBeVisible();
          await page.locator("summary").filter({ hasText: "Tirion" }).click();
          await expect(page.getByText("15 input · 5 output")).toBeVisible();
          await expect(
            page.getByRole("link", { name: "Download test snippet" }),
          ).toBeVisible();
          await button(page, "Verified · 1").click();
          await expect(
            page.locator("summary").filter({ hasText: "a.ts:7" }),
          ).toBeVisible();
          expect(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth,
            ),
          ).toBe(true);
        } else {
          await expect(
            page.getByText("Trial time limit reached."),
          ).toBeVisible();
          await expect(
            page.getByText(/unconfirmed for request 3/),
          ).toBeVisible();
          await button(page, "Detected: 1").click();
          await page
            .locator("summary")
            .filter({ hasText: "1 test failed" })
            .click();
          await expect(page.getByText("accepts the upper bound")).toBeVisible();
          await button(page, "Run full suite").click();
          if (await button(page, "Use this account").isVisible())
            await button(page, "Use this account").click();
          await expect(page.getByLabel("Test scope")).toHaveValue("");
          await expect(
            page.getByRole("radio", { name: /Night shift/ }),
          ).toBeChecked();
          await button(page, "Review last archived result").click();
          await expect(
            page.getByRole("heading", { name: "Morning report" }),
          ).toBeVisible();
          await expect(page.getByText(/6h 45m/).first()).toBeVisible();
        }
      },
    );
  test("keyboard return, Back, save, reload and resume preserve confirmed settings", async ({
    page,
    dashboard,
  }) => {
    await startSetup(page, dashboard);
    const account = button(page, "Return to GitHub");
    await account.focus();
    await page.keyboard.press("Enter");
    await step(page, 1);
    await page.getByText("What can nibbles access?").click();
    await expect(page.getByText(/never opens pull requests/)).toBeVisible();
    await button(page, "Use this account").click();
    await step(page, 2);
    await button(page, "Advanced date-fns agent presets").click();
    await page.getByText("Test command Vitest", { exact: true }).click();
    await expect(page.getByText(/vitest run --reporter=json/)).toBeVisible();
    await page.getByRole("radio", { name: /Night shift/ }).click();
    await expect(page.getByText("512,000 tokens")).toBeVisible();
    await page.getByRole("radio", { name: /Trial/ }).click();
    await expect(page.getByText("256,000 tokens")).toBeVisible();
    const module = page.getByRole("combobox", { name: "Agent focus" });
    await module.selectOption("differenceInDays");
    await button(page, "Continue").click();
    await step(page, 3);
    await expect(button(page, "Continue")).toBeDisabled();
    await button(page, "Fix Baseline tests").click();
    await expect(page.getByText(/Check Docker/)).toBeVisible();
    await button(page, "Retry Baseline tests").click();
    await expect(button(page, "Continue")).toBeEnabled();
    await button(page, "Back").click();
    await step(page, 2);
    await button(page, "Save and exit").click();
    await expect(button(page, "Resume setup")).toBeVisible();
    await page.reload();
    await button(page, "Resume setup").click();
    await step(page, 2);
    await button(page, "Advanced date-fns agent presets").click();
    await expect(module).toHaveValue("differenceInDays");
    await reviewTrial(page, "differenceInDays");
    await button(page, "Save and go to dashboard").click();
    await expect(button(page, "Configure night shift")).toBeVisible();
    expect(await page.evaluate(() => sessionStorage.length)).toBe(0);
  });
});

test.describe("Fixture launch with simulated receipts", () => {
  test.use({ flow: "conflict" });
  test("only explicit confirmation submits, conflict requires a fresh check and retry opens recorded evidence", async ({
    page,
    dashboard,
    requests,
  }) => {
    await startSetup(page, dashboard);
    await reviewTrial(page, "isWithinInterval");
    const label = "Run 5-minute trial";
    await button(page, label).click();
    const dialog = page.getByRole("dialog");
    const run = dialog.getByRole("button", { name: label, exact: true });
    await expect(run).toBeEnabled();
    expect(requests).not.toContain("POST /v1/shifts");
    const confirm = async () => {
      const response = page.waitForResponse(
        (r) =>
          new URL(r.url()).pathname === "/v1/shifts" &&
          r.request().method() === "POST",
      );
      await run.click();
      return await response;
    };
    expect((await confirm()).status()).toBe(409);
    await expect(dialog.getByRole("alert")).toContainText(
      "Another shift is active",
    );
    await expect(run).toBeDisabled();
    const checked = page.waitForResponse(
      (response) => new URL(response.url()).pathname === "/v1/setup",
    );
    await dialog.getByRole("button", { name: "Check settings" }).click();
    const preflight = await checked;
    expect((await preflight.json()).status).toBe("passed");
    await expect(run).toBeEnabled();
    const accepted = await confirm();
    expect(accepted.status()).toBe(200);
    expect((await accepted.json()).kind).toBe("accepted");
    await expect(page).toHaveURL(
      dashboard.origin + "/shifts/" + dashboard.shiftId,
    );
    await expect(button(page, "View report")).toBeVisible();
  });
});

test("opening the local dashboard needs no code until live controls are requested", async ({
  page,
  dashboard,
  requests,
}) => {
  await page.goto(dashboard.origin);
  await expect(
    page.getByRole("heading", { name: "Completed with warnings" }),
  ).toBeVisible();
  await expect(codeField(page)).toHaveCount(0);
  await button(page, "Connect live runner").click();
  await expect(page).toHaveURL(dashboard.origin + "/pair");
  await expect(codeField(page)).toBeVisible();
  expect(requests).toEqual([]);
});

async function openLaunch(
  page: Page,
  dashboard: Dashboard,
  file: string,
  outcome: "paired" | "replayed" | "offline" = "paired",
) {
  // Allow only the private file created by this instance of the CLI fixture.
  await page.route(file, (route) => route.continue(), { times: 1 });
  const response = page.waitForResponse(dashboard.origin + "/launch");
  await page.goto(file, { waitUntil: "commit" });
  const result = await response;
  expect(result.status()).toBe(outcome === "replayed" ? 403 : 200);
  expect(result.request().method()).toBe("POST");
  expect(result.headers()["cache-control"]).toBe("no-store");
  if (outcome === "paired") {
    await expect(page).toHaveURL(dashboard.origin + "/");
    await expect(codeField(page)).toHaveCount(0);
    expect(await page.evaluate(() => sessionStorage.length)).toBe(0);
  } else {
    await expect(page).toHaveURL(dashboard.origin + "/pair");
    await expect(codeField(page)).toBeVisible();
  }
}

test("automatic launch consumes the ticket once and replay falls back to manual pairing", async ({
  page,
  dashboard,
  requests,
}) => {
  const file = await dashboard.launch();
  const seen: string[] = [];
  const sensitive: string[] = [];
  page.on("request", (request) => {
    seen.push(request.url(), request.headers().referer ?? "");
    if (request.url() === dashboard.origin + "/launch")
      sensitive.push(
        new URLSearchParams(request.postData() ?? "").get("ticket") ?? "",
      );
    if (request.url() === dashboard.origin + "/v1/pair")
      sensitive.push(request.postDataJSON().code);
  });
  await openLaunch(page, dashboard, file);
  await expect(button(page, "Shifts")).toBeVisible();
  expect(sensitive.length).toBe(2);
  const html = await page.content();
  // Boolean assertions keep the single-use secrets out of Playwright diagnostics.
  expect(
    sensitive.every(
      (value) =>
        value &&
        !html.includes(value) &&
        !seen.some((url) => url.includes(value)),
    ),
  ).toBe(true);
  expect(requests.filter((r) => r === "POST /v1/pair")).toHaveLength(1);
  await openLaunch(page, dashboard, file, "replayed");
  expect(requests.filter((r) => r === "POST /v1/pair")).toHaveLength(1);
  await enter(page, dashboard);
});

test("automatic pairing failure leaves the terminal code usable", async ({
  page,
  dashboard,
}) => {
  const manual = await dashboard.issue();
  await page.route(dashboard.origin + "/v1/pair", (route) => route.abort(), {
    times: 1,
  });
  await openLaunch(page, dashboard, await dashboard.launch(), "offline");
  await submit(page, manual);
  await expect(button(page, "Shifts")).toBeVisible();
});

test.describe("Five-step dashboard setup", () => {
  test.use({ flow: "provider", viewport: { width: 375, height: 830 } });
  test("automatic launch opens setup, completes all six checks and skips setup on return", async ({
    page,
    dashboard,
  }) => {
    await openLaunch(page, dashboard, await dashboard.launch());
    await step(page, 1);
    await expect(
      page.getByRole("progressbar", { name: "Setup progress" }),
    ).toHaveAttribute("aria-valuemax", "5");
    await button(page, "Continue").click();
    await step(page, 2);
    await page
      .getByRole("combobox", { name: "Provider" })
      .selectOption("custom");
    await page.getByLabel("Display name").fill("My gateway");
    await page.getByLabel(/Base URL/).fill("https://fixture.invalid/v1");
    const key = page.getByLabel("API key", { exact: true });
    await expect(key).toHaveAttribute("type", "password");
    await key.fill("fixture-key");
    await page.getByLabel("Model name").fill("model/test");
    await button(page, "Save and test connection").click();
    await expect(page.getByText("Tested", { exact: true })).toBeVisible();
    await expect(key).toHaveCount(0);
    await button(page, "Start runner and continue").click();
    await step(page, 3);
    await page
      .getByLabel("Repository URL or local path")
      .fill("https://github.com/demo/tools");
    await button(page, "Set up repository").click();
    await expect(page.getByLabel("Test scope")).toHaveValue("");
    await button(page, "Continue").click();
    await step(page, 4);
    await expect(page.locator(".setup-check-passed")).toHaveCount(6);
    await expect(
      page.getByText("AI provider", { exact: true }).last(),
    ).toBeVisible();
    await button(page, "Continue").click();
    await step(page, 5);
    await expect(page.getByText("My gateway · model/test")).toHaveCount(4);
    await button(page, "Start 5-minute trial").click();
    await expect(page).toHaveURL(/\/runs\/bb0e5809-/);
    await button(page, "Settings").click();
    await button(page, "Edit or replace key").click();
    await expect(
      page.getByLabel("Replace API key", { exact: true }),
    ).toHaveValue("");
    expect(
      await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])),
    ).not.toContain("fixture-key");
    await openLaunch(page, dashboard, await dashboard.launch());
    await expect(button(page, "Set up a run")).toBeVisible();
    await expect(
      page.getByRole("progressbar", { name: "Setup progress" }),
    ).toHaveCount(0);
  });
});
