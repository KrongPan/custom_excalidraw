import { config as base, chromeArgs } from "./wdio.conf.mjs";
import { ROOT } from "./support/runtime.mjs";

export const config = {
  ...base,
  specs: [`${ROOT}/e2e/specs/mobile.e2e.mjs`],
  exclude: [],
  suites: undefined,
  capabilities: [
    {
      browserName: "chrome",
      "goog:chromeOptions": {
        binary: process.env.CHROME_BIN || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        args: chromeArgs.map((arg) => (arg === "--window-size=1440,900" ? "--window-size=375,812" : arg)),
      },
    },
  ],
};

export default config;
