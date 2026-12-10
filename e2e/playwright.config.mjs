import { defineConfig } from "@playwright/test";
import { APP_URL, ARTIFACTS_DIR } from "./helpers/env.mjs";

export default defineConfig({
  testDir: "./specs",
  outputDir: `${ARTIFACTS_DIR}/test-results`,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  globalSetup: "./helpers/global-setup.mjs",
  globalTeardown: "./helpers/global-teardown.mjs",
  reporter: [
    ["list"],
    ["html", { outputFolder: `${ARTIFACTS_DIR}/report`, open: "never" }],
  ],
  use: {
    baseURL: APP_URL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
    acceptDownloads: true,
    launchOptions: {
      args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--disable-background-timer-throttling", "--disable-renderer-backgrounding"],
    },
  },
  projects: [
    {
      name: "desktop-chromium",
      testIgnore: /oidc\.spec\.mjs/,
      grepInvert: /@mobile/,
      use: { viewport: { width: 1440, height: 900 } },
    },
    {
      name: "mobile",
      testMatch: /mobile\.spec\.mjs/,
      grep: /@mobile/,
      use: { viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true },
    },
    {
      name: "oidc",
      testMatch: /oidc\.spec\.mjs/,
      use: { viewport: { width: 1440, height: 900 } },
    },
  ],
});
