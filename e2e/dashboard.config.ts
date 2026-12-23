import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  testMatch: "dashboard.pw.ts",
  reporter: "list",
  workers: 1,
  fullyParallel: false,
  use: {
    browserName: "chromium",
    channel: process.env.NIBBLES_TEST_CHROME || undefined,
    launchOptions: {
      args: [
        "--disable-background-networking",
        "--disable-sync",
        "--no-proxy-server",
        "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost",
      ],
    },
    headless: true,
    actionTimeout: 6000,
    serviceWorkers: "block",
    trace: "off",
    screenshot: "off",
    video: "off",
    reducedMotion: "reduce",
  },
});
