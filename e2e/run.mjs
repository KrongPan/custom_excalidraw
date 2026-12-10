import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const freePort = () =>
  new Promise((ok, no) => {
    const probe = createServer();
    probe.on("error", no);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => ok(port));
    });
  });

const appPort = await freePort();
let oidcPort = await freePort();
while (oidcPort === appPort) oidcPort = await freePort();
const cli = join(ROOT, "node_modules", "@playwright", "test", "cli.js");
const child = spawn(process.execPath, [cli, "test", "--config", join(ROOT, "e2e", "playwright.config.mjs"), ...process.argv.slice(2)], {
  cwd: ROOT,
  stdio: "inherit",
  env: {
    ...process.env,
    E2E_APP_PORT: String(appPort),
    E2E_OIDC_PORT: String(oidcPort),
    PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH || join(ROOT, ".playwright-browsers"),
  },
});
child.once("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});
