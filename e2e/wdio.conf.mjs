import { mkdir, rm, writeFile } from "node:fs/promises";
import { APP_URL, FAILURE_DIR, RUNTIME_FILE, ROOT, readRuntime, writeRuntime } from "./support/runtime.mjs";
import { startStack } from "./support/stack.mjs";

const CHROME = process.env.CHROME_BIN || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

export const chromeArgs = [
  "--headless=new",
  "--no-sandbox",
  "--disable-gpu",
  "--disable-dev-shm-usage",
  "--disable-background-timer-throttling",
  "--disable-renderer-backgrounding",
  "--window-size=1440,900",
];

export const config = {
  runner: "local",
  specs: [`${ROOT}/e2e/specs/**/*.e2e.mjs`],
  exclude: [`${ROOT}/e2e/specs/mobile.e2e.mjs`],
  maxInstances: 1,
  capabilities: [
    {
      browserName: "chrome",
      "goog:chromeOptions": { binary: CHROME, args: chromeArgs },
    },
  ],
  logLevel: "warn",
  bail: 0,
  waitforTimeout: 10_000,
  connectionRetryTimeout: 120_000,
  connectionRetryCount: 2,
  framework: "mocha",
  mochaOpts: { ui: "bdd", timeout: 90_000 },
  reporters: ["spec"],
  async onPrepare() {
    await rm(RUNTIME_FILE, { force: true });
    await mkdir(FAILURE_DIR, { recursive: true });
    const stack = await startStack();
    globalThis.__BOARDS_E2E_STACK__ = stack;
    writeRuntime({
      appUrl: APP_URL,
      dataDir: stack.dataDir,
      galleryDir: stack.galleryDir,
      room: stack.room,
      studio: stack.studio,
      boards: stack.boards,
      users: Object.fromEntries(
        Object.entries(stack.proxies).map(([key, proxy]) => [key, { origin: proxy.origin, port: proxy.port }]),
      ),
    });
    // eslint-disable-next-line no-console
    console.log(`\n[e2e] app ${APP_URL} · data ${stack.dataDir}\n[e2e] ${stack.boards.length} seeded boards in "${stack.room.name}"\n`);
  },

  async onComplete() {
    const stack = globalThis.__BOARDS_E2E_STACK__;
    if (stack) await stack.stop();
  },

  async afterTest(test, context, { error }) {
    if (!error) return;
    const name = `${test.parent} ${test.title}`.replace(/[^a-z0-9ก-๙_-]+/gi, "-").slice(0, 90);
    const path = `${FAILURE_DIR}/${name || "failure"}.png`;
    try {
      await browser.saveScreenshot(path);
      // eslint-disable-next-line no-console
      console.log(`[e2e] screenshot → ${path}`);
    } catch {
      /* the session may already be gone */
    }
  },
};

export default config;
