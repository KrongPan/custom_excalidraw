import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const APP_PORT = Number(process.env.E2E_APP_PORT || 5399);
export const OIDC_PORT = Number(process.env.E2E_OIDC_PORT || 5400);
export const APP_URL = `http://127.0.0.1:${APP_PORT}`;
export const OIDC_URL = `http://127.0.0.1:${OIDC_PORT}`;
export const ARTIFACTS_DIR =
  process.env.E2E_ARTIFACTS ||
  "/private/tmp/claude-501/-Users-aixt-panpan-orca-projects-Excalidraw/7c670097-062f-4898-adf8-b4aa5a0baf0d/scratchpad/playwright";
export const RUNTIME_FILE = join(ARTIFACTS_DIR, "runtime.json");
export const SERVER_LOG = join(ARTIFACTS_DIR, "server.log");

export const TEST_SECRET = "e2e-session-secret-0123456789abcdef0123456789";
export const OIDC_CLIENT_ID = "boards-e2e";
export const OIDC_CLIENT_SECRET = "boards-e2e-client-secret";

export const USERS = {
  alice: { id: "alice", name: "Alice Tester", email: "alice@example.test", roles: ["boards-admin"] },
  bob: { id: "bob", name: "Bob Viewer", email: "bob@example.test", roles: [] },
  carol: { id: "carol", name: "Carol Outsider", email: "carol@example.test", roles: [] },
};

export const identityHeaders = (user) => ({
  "x-user-id": user.id,
  "x-user-name": user.name,
  "x-user-email": user.email,
  ...(user.roles?.length ? { "x-user-roles": user.roles.join(",") } : {}),
});
