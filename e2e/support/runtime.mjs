import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const APP_PORT = Number(process.env.E2E_APP_PORT || 5399);
export const APP_URL = `http://127.0.0.1:${APP_PORT}`;
export const RUNTIME_FILE = join(ROOT, "e2e", ".runtime.json");
export const REPORT_DIR = join(ROOT, "test-report");
export const FAILURE_DIR =
  process.env.E2E_FAILURE_DIR ||
  "/private/tmp/claude-501/-Users-aixt-panpan-orca-projects-Excalidraw/7c670097-062f-4898-adf8-b4aa5a0baf0d/scratchpad/wdio/failures";

export const readRuntime = () => JSON.parse(readFileSync(RUNTIME_FILE, "utf8"));
export const writeRuntime = (value) => writeFileSync(RUNTIME_FILE, `${JSON.stringify(value, null, 2)}\n`);

export const TEST_SECRET = "e2e-session-secret-0123456789abcdef0123456789";
export const OIDC_CLIENT_ID = "boards-e2e";
export const OIDC_CLIENT_SECRET = "boards-e2e-client-secret";

export const USERS = {
  alice: {
    id: "alice",
    name: "Alice Tester",
    email: "alice@example.test",
    roles: ["boards-admin"],
  },
  bob: {
    id: "bob",
    name: "Bob Viewer",
    email: "bob@example.test",
    roles: [],
  },
  carol: {
    id: "carol",
    name: "Carol Outsider",
    email: "carol@example.test",
    roles: [],
  },
};
