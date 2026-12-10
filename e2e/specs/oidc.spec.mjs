import { test, expect } from "../helpers/fixtures.mjs";

const tenantIssuer = /\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/v2\.0$/;

test.describe("OIDC sign-in", () => {
  test("redirects a signed-out visitor through an Entra-shaped provider and applies roles", async ({ browser, runtime }) => {
    expect(runtime.idpOrigin).toMatch(tenantIssuer);
    const discovery = await (await fetch(`${runtime.idpOrigin}/.well-known/openid-configuration`)).json();
    expect(discovery.issuer).toBe(runtime.idpOrigin);
    expect(discovery.authorization_endpoint).toBe(`${runtime.idpOrigin}/authorize`);

    const context = await browser.newContext({ baseURL: runtime.oidcUrl });
    await context.addCookies([
      { name: "mock_user", value: "alice", domain: new URL(runtime.idpOrigin).hostname, path: "/", sameSite: "Lax" },
    ]);
    const page = await context.newPage();
    await page.goto("/");
    await expect(page).toHaveURL(new RegExp(`^${runtime.oidcUrl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/?(?:\\?.*)?$`), { timeout: 20_000 });
    await expect(page.locator(".auth-user")).toContainText("Alice", { timeout: 20_000 });

    const identity = await page.evaluate(async () => {
      const response = await fetch("/api/me");
      return { status: response.status, body: await response.json() };
    });
    expect(identity.status).toBe(200);
    expect(identity.body.id).toBe("alice");
    expect(identity.body.source).toBe("oidc");
    expect(identity.body.roles).toContain("boards-admin");
    await context.close();
  });

  test("rejects a tampered session cookie", async ({ runtime }) => {
    const response = await fetch(`${runtime.oidcUrl}/api/me`, { headers: { cookie: "boards_session=tampered.value" } });
    const identity = await response.json();
    expect(identity.id ?? null).toBeNull();
  });

  test("clears the session cookie on RP-initiated logout", async ({ browser, runtime }) => {
    const context = await browser.newContext({ baseURL: runtime.oidcUrl });
    await context.addCookies([
      { name: "mock_user", value: "alice", domain: new URL(runtime.idpOrigin).hostname, path: "/", sameSite: "Lax" },
    ]);
    const page = await context.newPage();
    await page.goto("/");
    await expect(page.locator(".auth-user")).toContainText("Alice", { timeout: 20_000 });
    const before = (await context.cookies()).find((cookie) => cookie.name === "boards_session");
    expect(before?.value).toBeTruthy();

    const response = await context.request.post(`${runtime.oidcUrl}/auth/logout`, {
      maxRedirects: 0,
      headers: { origin: runtime.oidcUrl },
    });
    expect(response.status()).toBe(302);
    expect(response.headers()["set-cookie"]).toMatch(/boards_session=;.*Max-Age=0/i);
    const after = (await context.cookies()).find((cookie) => cookie.name === "boards_session");
    expect(after?.value ?? "").toBe("");

    const identity = await page.evaluate(async () => (await fetch("/api/me")).json());
    expect(identity.id ?? null).toBeNull();
    await context.close();
  });
});
