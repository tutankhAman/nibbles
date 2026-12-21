import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  testMatch: "recorded.pw.ts",
  reporter: "list",
  fullyParallel: false,
  workers: 1,
  use: {
    browserName: "chromium",
    channel: process.env.NIBBLES_TEST_CHROME || undefined,
    headless: true,
    offline: true,
    reducedMotion: "reduce",
    screenshot: "only-on-failure",
  },
});
