import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startMockOidc } from "../support/mock-oidc.mjs";
import { ROOT, USERS } from "../support/runtime.mjs";

const PORT = 5400;
const BASE = `http://127.0.0.1:${PORT}`;
let child;
let idp;

async function health() {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const response = await fetch(`${BASE}/api/health`);
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("oidc app did not become healthy");
}

async function me() {
  return browser.execute(async () => {
    const response = await fetch("/api/me");
    return { status: response.status, body: await response.json().catch(() => null) };
  });
}

describe("@desktop OIDC sign-in", () => {
  before(async () => {
    idp = await startMockOidc({ users: USERS });
    const data = await mkdtemp(join(tmpdir(), "boards-oidc-data-"));
    const gallery = await mkdtemp(join(tmpdir(), "boards-oidc-gallery-"));
    child = spawn(process.execPath, [join(ROOT, "app", "server.mjs")], {
      cwd: ROOT,
      env: {
        ...process.env,
        PORT: String(PORT),
        DATA_DIR: data,
        GALLERY_DIR: gallery,
        HISTORY_MIGRATE: "0",
        AUTH_MODE: "oidc",
        AUTH_REQUIRED: "1",
        OIDC_ISSUER: idp.origin,
        OIDC_CLIENT_ID: "boards-e2e",
        OIDC_CLIENT_SECRET: "boards-e2e-client-secret",
        OIDC_ROLES_CLAIM: "roles",
        OIDC_NAME_CLAIM: "name",
        PUBLIC_URL: BASE,
        SESSION_SECRET: "e2e-session-secret-0123456789abcdef0123456789",
        NODE_ENV: "test",
        ...( { E2E_DATA: data, E2E_GALLERY: gallery } ),
      },
      stdio: "ignore",
    });
    await health();
  });

  after(async () => {
    if (child?.exitCode === null) child.kill("SIGTERM");
    if (idp) await idp.close();
  });

  it("redirects a signed-out visitor through the provider and back", async () => {
    await browser.url(`${BASE}/api/health`);
    await browser.setCookies({ name: "mock_user", value: "alice", domain: "127.0.0.1", path: "/" });
    await browser.url(`${BASE}/`);
    await browser.waitUntil(async () => (await browser.getUrl()).startsWith(`${BASE}/`) && !(await browser.getUrl()).includes("/auth/"), {
      timeout: 15_000,
      timeoutMsg: `login did not finish (${await browser.getUrl()})`,
    });
    assert.ok((await (await $("body")).getText()).includes("Alice"), "signed-in user not shown");
    const identity = await me();
    assert.equal(identity.status, 200);
    assert.equal(identity.body.id, "alice");
    assert.equal(identity.body.source, "oidc");
  });

  it("rejects a tampered session cookie", async () => {
    const response = await fetch(`${BASE}/api/me`, { headers: { cookie: "boards_session=tampered.value" } });
    const identity = await response.json();
    assert.equal(identity.id ?? null, null, "a tampered cookie produced a user");
  });

  it("clears the session cookie on RP-initiated logout", async () => {
    await browser.url(`${BASE}/api/health`);
    await browser.setCookies({ name: "mock_user", value: "alice", domain: "127.0.0.1", path: "/" });
    await browser.url(`${BASE}/`);
    await browser.waitUntil(async () => (await browser.getUrl()).startsWith(`${BASE}/`) && !(await browser.getUrl()).includes("/auth/"), {
      timeout: 15_000,
      timeoutMsg: "login did not finish",
    });
    const [session] = await browser.getCookies({ name: "boards_session" });
    assert.ok(session?.value, "no session cookie before logout");

    const response = await fetch(`${BASE}/auth/logout`, {
      method: "POST",
      headers: { cookie: `boards_session=${session.value}` },
      redirect: "manual",
    });
    assert.equal(response.status, 302);
    const cookies = response.headers.getSetCookie().join("\n");
    assert.match(cookies, /boards_session=;.*Max-Age=0/i, `logout did not clear the session cookie: ${cookies}`);
  });
});
