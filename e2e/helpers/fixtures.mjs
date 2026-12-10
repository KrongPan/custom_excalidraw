import { test as base, request } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { Api } from "./api.mjs";
import { RUNTIME_FILE, USERS, identityHeaders } from "./env.mjs";

export const test = base.extend({
  runtime: [
    async ({}, use) => {
      const runtime = JSON.parse(await readFile(RUNTIME_FILE, "utf8"));
      await use(runtime);
    },
    { scope: "worker" },
  ],

  api: async ({ runtime }, use) => {
    const context = await request.newContext({ baseURL: runtime.appUrl });
    await use(new Api(context, { baseUrl: runtime.appUrl, user: USERS.alice }));
    await context.dispose();
  },

  bobApi: async ({ runtime }, use) => {
    const context = await request.newContext({ baseURL: runtime.appUrl });
    await use(new Api(context, { baseUrl: runtime.appUrl, user: USERS.bob }));
    await context.dispose();
  },

  carolApi: async ({ runtime }, use) => {
    const context = await request.newContext({ baseURL: runtime.appUrl });
    await use(new Api(context, { baseUrl: runtime.appUrl, user: USERS.carol }));
    await context.dispose();
  },

  alicePage: async ({ browser, runtime }, use, testInfo) => {
    await usePage(browser, runtime, USERS.alice, testInfo, use);
  },
  bobPage: async ({ browser, runtime }, use, testInfo) => {
    await usePage(browser, runtime, USERS.bob, testInfo, use);
  },
  carolPage: async ({ browser, runtime }, use, testInfo) => {
    await usePage(browser, runtime, USERS.carol, testInfo, use);
  },
});

async function usePage(browser, runtime, user, testInfo, use) {
  const project = testInfo.project.use;
  const context = await browser.newContext({
    baseURL: runtime.appUrl,
    extraHTTPHeaders: identityHeaders(user),
    viewport: project.viewport || { width: 1440, height: 900 },
    isMobile: Boolean(project.isMobile),
    hasTouch: Boolean(project.hasTouch),
    deviceScaleFactor: project.deviceScaleFactor || 1,
    colorScheme: "light",
    acceptDownloads: true,
  });
  const page = await context.newPage();
  await use(page);
  await context.close();
}

export { expect } from "@playwright/test";
