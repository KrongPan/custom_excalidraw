#!/usr/bin/env node
/**
 * scripts/test-oidc.mjs — AUTH_MODE=oidc against a mock provider.
 *
 * The provider is a plain node:http server in this process: discovery, JWKS,
 * /authorize, /token and /end_session. Every case boots the real app/server.mjs
 * on a free port with a throwaway DATA_DIR, exactly like the other suites, so
 * the repository's gallery/scenes are never touched.
 *
 * Covered: the authorization redirect (state, nonce, PKCE S256), a bad state,
 * a bad ID token (signature, issuer, audience, expiry, nonce), a good flow and
 * the resulting session, tampered cookies, the websocket upgrade, AUTH_REQUIRED
 * page redirects vs API 401s, open-redirect refusal, logout through
 * end_session without a stored id_token, a missing/short SESSION_SECRET, roles
 * from realm_access.roles (and from a resource_access path), AUTH_MODE=none
 * staying unchanged, and Microsoft Entra-shaped tokens: v2.0 tenant issuer,
 * top-level roles, oid as the stable id, app roles granted from group object
 * ids, a 150-group token whose cookie stays under 4KB, groups overage,
 * /common /organizations refused at startup, and the e-mail claim: an IdP that
 * only sends an address in preferred_username still yields an e-mail the room
 * dialog can search, a non-address login name does not become one, and a later
 * login refreshes the stored directory row.
 *
 * Node built-ins plus jose and ws, which the app already depends on.
 *
 *   node scripts/test-oidc.mjs
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SignJWT, exportJWK, generateKeyPair } from "../app/node_modules/jose/dist/webapi/index.js";
import WebSocket from "../app/node_modules/ws/index.js";
import { createIdentity } from "../app/identity.mjs";

const HERE = resolve(fileURLToPath(import.meta.url), "..");
const ROOT = resolve(HERE, "..");
const SERVER = join(ROOT, "app", "server.mjs");

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

/* ------------------------------------------------------------------- harness */

let passed = 0;
const failures = [];

async function step(name, fn) {
  try {
    await fn();
    passed += 1;
    process.stdout.write(`  ✓ ${name}\n`);
  } catch (error) {
    failures.push({ name, error });
    process.stdout.write(`  ✗ ${name}\n    ${error?.message || error}\n`);
  }
}

const cleanups = [];
const after = (fn) => cleanups.push(fn);

function freePort() {
  return new Promise((ok, no) => {
    const probe = createNetServer();
    probe.on("error", no);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => ok(port));
    });
  });
}

/** Boot app/server.mjs; PUBLIC_URL has to name the port picked here. */
async function startBoards(env = {}) {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const dataDir = await mkdtemp(join(tmpdir(), "boards-oidc-test-"));
  const appDir = join(dataDir, "app");
  const galleryDir = join(dataDir, "gallery");
  await mkdir(appDir, { recursive: true });
  await writeFile(join(appDir, "index.html"), "<!doctype html><title>shell</title>ok\n");

  const logs = [];
  const env0 = { ...process.env };
  for (const key of Object.keys(env0)) {
    if (key.startsWith("OIDC_") || key.startsWith("AUTH_") || key === "SESSION_SECRET" || key === "PUBLIC_URL") {
      delete env0[key];
    }
  }
  const child = spawn(process.execPath, [SERVER], {
    cwd: ROOT,
    env: {
      ...env0,
      HISTORY_EVERY: "1",
      HISTORY_MIGRATE: "0",
      PORT: String(port),
      DATA_DIR: dataDir,
      APP_DIR: appDir,
      GALLERY_DIR: galleryDir,
      PUBLIC_URL: base,
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (chunk) => logs.push(chunk.toString()));
  child.stderr.on("data", (chunk) => logs.push(chunk.toString()));
  const stop = async () => {
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      await Promise.race([new Promise((ok) => child.once("exit", ok)), sleep(2000)]);
      if (child.exitCode === null) child.kill("SIGKILL");
    }
    await rm(dataDir, { recursive: true, force: true });
  };
  after(stop);

  for (let i = 0; i < 100; i += 1) {
    try {
      if ((await fetch(`${base}/api/health`)).ok) break;
    } catch {
      /* not listening yet */
    }
    await sleep(100);
  }
  return { base, port, dataDir, logs, text: () => logs.join("") };
}

/** A server that must die on bad config. */
async function startExpectingExit(env) {
  const dataDir = await mkdtemp(join(tmpdir(), "boards-oidc-bad-"));
  const logs = [];
  const env0 = { ...process.env };
  for (const key of Object.keys(env0)) {
    if (key.startsWith("OIDC_") || key.startsWith("AUTH_") || key === "SESSION_SECRET" || key === "PUBLIC_URL") {
      delete env0[key];
    }
  }
  const child = spawn(process.execPath, [SERVER], {
    cwd: ROOT,
    env: { ...env0, PORT: "0", DATA_DIR: dataDir, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (chunk) => logs.push(chunk.toString()));
  child.stderr.on("data", (chunk) => logs.push(chunk.toString()));
  const code = await Promise.race([
    new Promise((ok) => child.once("exit", (value) => ok(value))),
    sleep(5000).then(() => "timeout"),
  ]);
  if (code === "timeout") child.kill("SIGKILL");
  await rm(dataDir, { recursive: true, force: true });
  return { code, text: () => logs.join("") };
}

/* -------------------------------------------------------------- mock provider */

const sha256 = (text) => createHash("sha256").update(text).digest("base64url");
const readBody = (req) =>
  new Promise((ok, no) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => ok(body));
    req.on("error", no);
  });

async function startIdp({ issuerPath = "/realms/boards" } = {}) {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  /* A realm path, the way Keycloak does it: issuer and every endpoint live
   * under it, so discovery has to keep the path instead of replacing it.
   * Entra-shaped tests pass `/<tenant-id>/v2.0` instead. */
  const realm = `${base}${issuerPath}`;
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const { privateKey: otherKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "test-key", alg: "RS256", use: "sig" };
  const codes = new Map();
  const state = {
    issuer: realm,
    tokenFault: null,
    user: { sub: "u-alice", name: "Alice Admin", email: "alice@example.com", roles: ["boards-admin"] },
    extraClaims: {},
    lastAuthorize: null,
    lastLogout: null,
  };

  const idTokenFor = (code, nonce) => {
    const now = Math.floor(Date.now() / 1000);
    const claims = {
      ...state.user,
      realm_access: { roles: state.user.roles },
      ...state.extraClaims,
      nonce,
    };
    let signer = privateKey;
    let issuer = state.issuer;
    let audience = "boards";
    let exp = now + 300;
    if (state.tokenFault === "signature") signer = otherKey;
    if (state.tokenFault === "issuer") issuer = "http://evil.example";
    if (state.tokenFault === "audience") audience = "another-client";
    if (state.tokenFault === "expired") exp = now - 60;
    if (state.tokenFault === "nonce") claims.nonce = "the-wrong-nonce";
    return new SignJWT(claims)
      .setProtectedHeader({ alg: "RS256", kid: "test-key", typ: "JWT" })
      .setIssuer(issuer)
      .setAudience(audience)
      .setSubject(state.user.sub)
      .setIssuedAt(now)
      .setExpirationTime(exp)
      .sign(signer);
  };

  const server = createHttpServer(async (req, res) => {
    const url = new URL(req.url || "/", base);
    if (!url.pathname.startsWith(`${issuerPath}/`)) {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("not found");
      return;
    }
    const route = url.pathname.slice(issuerPath.length);
    if (route === "/.well-known/openid-configuration") {
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(
        JSON.stringify({
          issuer: realm,
          authorization_endpoint: `${realm}/authorize`,
          token_endpoint: `${realm}/token`,
          jwks_uri: `${realm}/jwks`,
          end_session_endpoint: `${realm}/end_session`,
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code"],
          subject_types_supported: ["public"],
          id_token_signing_alg_values_supported: ["RS256"],
          scopes_supported: ["openid", "profile", "email"],
          token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post", "none"],
          code_challenge_methods_supported: ["S256"],
        }),
      );
      return;
    }
    if (route === "/jwks") {
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify({ keys: [jwk] }));
      return;
    }
    if (route === "/authorize") {
      state.lastAuthorize = Object.fromEntries(url.searchParams);
      const code = randomBytes(18).toString("base64url");
      codes.set(code, {
        challenge: url.searchParams.get("code_challenge") || "",
        redirectUri: url.searchParams.get("redirect_uri") || "",
        nonce: url.searchParams.get("nonce") || "",
      });
      const target = new URL(codes.get(code).redirectUri);
      target.searchParams.set("code", code);
      target.searchParams.set("state", url.searchParams.get("state") || "");
      res.writeHead(302, { location: target.href, "cache-control": "no-store" });
      res.end();
      return;
    }
    if (route === "/token" && req.method === "POST") {
      const body = new URLSearchParams(await readBody(req));
      const auth = String(req.headers.authorization || "");
      // RFC 6749 §2.3.1: both halves of Basic credentials are form-urlencoded
      const decoded = auth.startsWith("Basic ")
        ? Buffer.from(auth.slice(6), "base64")
            .toString("utf8")
            .split(":")
            .map((part) => {
              try {
                return decodeURIComponent(part);
              } catch {
                return part;
              }
            })
        : [];
      const basicOk = decoded[0] === "boards" && decoded[1] === "boards-secret";
      const postOk = body.get("client_id") === "boards" && body.get("client_secret") === "boards-secret";
      const code = body.get("code") || "";
      const entry = codes.get(code);
      if (!entry || !(basicOk || postOk)) {
        res.writeHead(400, { "content-type": "application/json", "cache-control": "no-store" });
        res.end(JSON.stringify({ error: "invalid_grant" }));
        return;
      }
      codes.delete(code);
      const verifier = body.get("code_verifier") || "";
      if (!verifier || sha256(verifier) !== entry.challenge) {
        res.writeHead(400, { "content-type": "application/json", "cache-control": "no-store" });
        res.end(JSON.stringify({ error: "invalid_grant", error_description: "pkce" }));
        return;
      }
      const idToken = await idTokenFor(code, entry.nonce);
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify({ access_token: "access-token", token_type: "Bearer", expires_in: 300, id_token: idToken }));
      return;
    }
    if (route === "/end_session") {
      state.lastLogout = Object.fromEntries(url.searchParams);
      const back = url.searchParams.get("post_logout_redirect_uri") || `${base}/signed-out`;
      res.writeHead(302, { location: back, "cache-control": "no-store" });
      res.end();
      return;
    }
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found");
  });
  await new Promise((ok) => server.listen(port, "127.0.0.1", ok));
  after(() => new Promise((ok) => server.close(ok)));
  return { base, issuer: realm, state };
}

/* ------------------------------------------------------------------- browser */

const cookiesOf = (res) => res.headers.getSetCookie?.() || [];
const cookieNamed = (res, name) => {
  const hit = cookiesOf(res).find((line) => line.startsWith(`${name}=`));
  if (!hit) return "";
  const pair = hit.split(";")[0];
  return pair === `${name}=` ? "" : pair;
};
const cookieHeaderValue = (line) => line.split(";")[0];

async function beginLogin(base, returnTo = "/") {
  const res = await fetch(`${base}/auth/login?returnTo=${encodeURIComponent(returnTo)}`, { redirect: "manual" });
  return { res, location: res.headers.get("location"), stateCookie: cookieNamed(res, "boards_oidc_state") };
}

async function authorize(location) {
  const res = await fetch(location, { redirect: "manual" });
  return res.headers.get("location");
}

/** Run login + authorize, then return the callback URL and its state cookie. */
async function startFlow(base, returnTo = "/") {
  const started = await beginLogin(base, returnTo);
  assert.equal(started.res.status, 302, "login must redirect");
  assert.ok(started.stateCookie, "login must set the state cookie");
  const callbackUrl = await authorize(started.location);
  assert.ok(callbackUrl, "authorize must redirect back");
  return { ...started, callbackUrl };
}

const callback = (url, stateCookie, extraHeaders = {}) =>
  fetch(url, { redirect: "manual", headers: { cookie: stateCookie, ...extraHeaders } });

const api = async (base, path, headers = {}) => {
  const res = await fetch(base + path, { headers, redirect: "manual" });
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: res.status, body, text, headers: res.headers };
};

function upgradeStatus(port, headers = {}) {
  return new Promise((ok) => {
    const url = `ws://127.0.0.1:${port}/ws/board/board1?name=x&sid=abcdefgh`;
    let ws = null;
    const done = (value) => {
      clearTimeout(timer);
      try {
        ws?.terminate();
      } catch {
        /* already gone */
      }
      ok(value);
    };
    const timer = setTimeout(() => done(0), 5000);
    try {
      ws = new WebSocket(url, { headers });
    } catch {
      return done(0);
    }
    ws.on("unexpected-response", (_req, res) => done(res.statusCode));
    ws.on("open", () => done(101));
    ws.on("error", () => {});
  });
}

/* ---------------------------------------------------------------------- main */

try {
  const idp = await startIdp();
  const oidcEnv = {
    AUTH_MODE: "oidc",
    OIDC_ISSUER: idp.issuer,
    OIDC_CLIENT_ID: "boards",
    OIDC_CLIENT_SECRET: "boards-secret",
    SESSION_SECRET: "test-session-secret-at-least-32-bytes-long",
    SESSION_TTL: "8h",
  };
  const app = await startBoards(oidcEnv);

  process.stdout.write("\nAUTH_MODE=oidc — redirect and session\n");

  await step("login redirect carries state, nonce and PKCE S256", async () => {
    const { res, location } = await beginLogin(app.base, "/b/board1");
    assert.equal(res.status, 302);
    const target = new URL(location);
    assert.equal(target.origin, idp.base);
    assert.equal(target.pathname, "/realms/boards/authorize");
    assert.equal(target.searchParams.get("client_id"), "boards");
    assert.equal(target.searchParams.get("redirect_uri"), `${app.base}/auth/callback`);
    assert.equal(target.searchParams.get("response_type"), "code");
    assert.equal(target.searchParams.get("code_challenge_method"), "S256");
    assert.match(target.searchParams.get("code_challenge") || "", /^[A-Za-z0-9_-]{43}$/);
    assert.ok((target.searchParams.get("state") || "").length >= 16);
    assert.ok((target.searchParams.get("nonce") || "").length >= 16);
    assert.match(target.searchParams.get("scope") || "", /(^| )openid( |$)/);
  });

  await step("callback with a wrong state is rejected", async () => {
    const flow = await startFlow(app.base);
    const url = new URL(flow.callbackUrl);
    url.searchParams.set("state", "not-the-state");
    const res = await callback(url.href, flow.stateCookie);
    assert.equal(res.status, 400);
    assert.equal(cookieNamed(res, "boards_session"), "");
  });

  await step("callback without the state cookie is rejected", async () => {
    const flow = await startFlow(app.base);
    const res = await callback(flow.callbackUrl, "");
    assert.equal(res.status, 400);
    assert.equal(cookieNamed(res, "boards_session"), "");
  });

  for (const [label, fault] of [
    ["wrong signature", "signature"],
    ["wrong issuer", "issuer"],
    ["wrong audience", "audience"],
    ["expired ID token", "expired"],
    ["wrong nonce", "nonce"],
  ]) {
    await step(`ID token with ${label} is rejected`, async () => {
      const flow = await startFlow(app.base);
      idp.state.tokenFault = fault;
      try {
        const res = await callback(flow.callbackUrl, flow.stateCookie);
        assert.equal(res.status, 400);
        assert.equal(cookieNamed(res, "boards_session"), "");
      } finally {
        idp.state.tokenFault = null;
      }
    });
  }

  let sessionCookie = "";
  await step("good flow sets a session cookie and /api/me returns the user with roles", async () => {
    const flow = await startFlow(app.base, "/b/board1");
    const res = await callback(flow.callbackUrl, flow.stateCookie);
    assert.equal(res.status, 302);
    assert.equal(res.headers.get("location"), "/b/board1");
    sessionCookie = cookieNamed(res, "boards_session");
    assert.ok(sessionCookie, "a session cookie is set");
    assert.ok(sessionCookie.length < 4096, "session cookie stays under 4KB");
    const stored = JSON.parse(
      Buffer.from(sessionCookie.slice("boards_session=".length).split(".")[0], "base64url").toString("utf8"),
    );
    assert.equal(stored.it, undefined, "the raw id_token is never stored in the cookie");
    const me = await api(app.base, "/api/me", { cookie: sessionCookie });
    assert.equal(me.status, 200);
    assert.equal(me.body.id, "u-alice");
    assert.equal(me.body.name, "Alice Admin");
    assert.equal(me.body.email, "alice@example.com");
    assert.deepEqual(me.body.roles, ["boards-admin"]);
    assert.equal(me.body.authMode, "oidc");
    assert.equal(me.body.loginUrl, "/auth/login");
    assert.equal(me.body.anonymous, undefined);
  });

  await step("tampered session cookie is anonymous", async () => {
    const flipped = sessionCookie.slice(0, -2) + (sessionCookie.endsWith("a") ? "bb" : "aa");
    const me = await api(app.base, "/api/me", { cookie: flipped });
    assert.deepEqual(me.body, { anonymous: true, authMode: "oidc", loginUrl: "/auth/login" });
  });

  await step("logout clears the cookie and redirects to end_session with client_id", async () => {
    const res = await fetch(`${app.base}/auth/logout`, {
      method: "POST",
      headers: { cookie: sessionCookie },
      redirect: "manual",
    });
    assert.equal(res.status, 302);
    assert.match(cookiesOf(res).join("\n"), /boards_session=;.*Max-Age=0/);
    const target = new URL(res.headers.get("location"));
    assert.equal(target.origin, idp.base);
    assert.equal(target.pathname, "/realms/boards/end_session");
    assert.equal(target.searchParams.get("post_logout_redirect_uri"), `${app.base}/`);
    assert.equal(target.searchParams.get("client_id"), "boards");
    assert.equal(target.searchParams.get("id_token_hint"), null, "logout does not need a stored id_token");
    assert.equal(target.searchParams.get("logout_hint"), null, "no email is sent as logout_hint");
  });

  await step("open redirects in returnTo are refused", async () => {
    for (const bad of [
      "https://evil.example/",
      "//evil.example/",
      "/\\evil.example/",
      "/%2F%2Fevil.example/",
      "/%5Cevil.example/",
    ]) {
      const res = await fetch(`${app.base}/auth/login?returnTo=${encodeURIComponent(bad)}`, { redirect: "manual" });
      assert.equal(res.status, 400, `${bad} must not be accepted`);
    }
  });

  await step("ROOM_ADMIN_ROLE comes from realm_access.roles", async () => {
    assert.ok((await api(app.base, "/api/me", { cookie: sessionCookie })).body.roles.includes("boards-admin"));
    // alice is not a member of bob's room; the role is what lets her rename it
    const bobFlow = await startFlow(app.base);
    idp.state.user = { sub: "u-bob", name: "Bob Member", email: "bob@example.com", roles: [] };
    let bobCookie;
    try {
      bobCookie = cookieNamed(await callback(bobFlow.callbackUrl, bobFlow.stateCookie), "boards_session");
    } finally {
      idp.state.user = { sub: "u-alice", name: "Alice Admin", email: "alice@example.com", roles: ["boards-admin"] };
    }
    const createRes = await fetch(`${app.base}/api/rooms`, {
      method: "POST",
      headers: { cookie: bobCookie, "content-type": "application/json" },
      body: JSON.stringify({ name: "Bob only" }),
    });
    assert.equal(createRes.status, 201);
    const { room } = await createRes.json();
    const renamed = await fetch(`${app.base}/api/rooms/${room.id}`, {
      method: "PATCH",
      headers: { cookie: sessionCookie, "content-type": "application/json" },
      body: JSON.stringify({ name: "Taken over" }),
    });
    assert.equal(renamed.status, 200, "boards-admin may manage a room it is not a member of");
    const rooms = await api(app.base, "/api/rooms", { cookie: bobCookie });
    assert.ok(rooms.body.rooms.some((entry) => entry.id === room.id));
  });

  process.stdout.write("\nAUTH_REQUIRED=1 — browser redirects vs API 401s\n");
  const gated = await startBoards({ ...oidcEnv, AUTH_REQUIRED: "1" });

  await step("page requests redirect to /auth/login with returnTo", async () => {
    for (const [path, back] of [
      ["/", "/"],
      ["/b/board1", "/b/board1"],
      ["/new", "/new"],
    ]) {
      const res = await fetch(gated.base + path, { redirect: "manual" });
      assert.equal(res.status, 302);
      assert.equal(res.headers.get("location"), `/auth/login?returnTo=${encodeURIComponent(back)}`);
    }
  });

  await step("/api/*, /scenes/*, /gallery/* stay 401; /auth/* and /assets/* stay reachable", async () => {
    assert.equal((await fetch(`${gated.base}/api/boards`, { redirect: "manual" })).status, 401);
    assert.equal((await fetch(`${gated.base}/scenes/board1.excalidraw`, { redirect: "manual" })).status, 401);
    assert.equal((await fetch(`${gated.base}/gallery/`, { redirect: "manual" })).status, 401);
    const login = await fetch(`${gated.base}/auth/login`, { redirect: "manual" });
    assert.equal(login.status, 302);
    const asset = await fetch(`${gated.base}/assets/missing.js`, { redirect: "manual" });
    assert.notEqual(asset.status, 302);
  });

  await step("websocket upgrade needs the session cookie", async () => {
    assert.equal(await upgradeStatus(gated.port), 401);
    const tampered = `${sessionCookie.slice(0, -2)}xx`;
    assert.equal(await upgradeStatus(gated.port, { cookie: tampered }), 401);
    // the cookie is verified and resolved on the upgrade itself, not trusted
    assert.equal(await upgradeStatus(gated.port, { cookie: sessionCookie }), 101);
  });

  process.stdout.write("\nconfig and other modes\n");

  await step("missing SESSION_SECRET refuses to start", async () => {
    const { code, text } = await startExpectingExit({
      AUTH_MODE: "oidc",
      OIDC_ISSUER: idp.issuer,
      OIDC_CLIENT_ID: "boards",
      PUBLIC_URL: "http://127.0.0.1:5999",
    });
    assert.ok(code !== 0 && code !== "timeout", "server must exit non-zero");
    assert.match(text(), /SESSION_SECRET/);
  });

  await step("short SESSION_SECRET refuses to start", async () => {
    const { code, text } = await startExpectingExit({
      AUTH_MODE: "oidc",
      OIDC_ISSUER: idp.issuer,
      OIDC_CLIENT_ID: "boards",
      PUBLIC_URL: "http://127.0.0.1:5999",
      SESSION_SECRET: "too-short",
    });
    assert.ok(code !== 0 && code !== "timeout");
    assert.match(text(), /SESSION_SECRET/);
  });

  await step("AUTH_MODE=none is unchanged", async () => {
    const plain = await startBoards({});
    const me = await api(plain.base, "/api/me");
    assert.equal(me.status, 200);
    assert.deepEqual(me.body, { anonymous: true });
    assert.equal((await fetch(`${plain.base}/auth/login`, { redirect: "manual" })).status, 404);
  });

  await step("roles can come from resource_access.<client>.roles", async () => {
    const alt = await startBoards({ ...oidcEnv, OIDC_ROLES_CLAIM: "resource_access.boards.roles" });
    const flow = await startFlow(alt.base);
    idp.state.extraClaims = { resource_access: { boards: { roles: ["boards-admin"] } } };
    let cookie;
    try {
      const res = await callback(flow.callbackUrl, flow.stateCookie);
      cookie = cookieNamed(res, "boards_session");
    } finally {
      idp.state.extraClaims = {};
    }
    const me = await api(alt.base, "/api/me", { cookie });
    assert.deepEqual(me.body.roles, ["boards-admin"]);
  });

  await step("name falls back to preferred_username when the name claim is absent", async () => {
    const alt = await startBoards(oidcEnv);
    idp.state.user = { sub: "u-carol", preferred_username: "carol", email: "carol@example.com", roles: [] };
    let cookie;
    try {
      const flow = await startFlow(alt.base);
      cookie = cookieNamed(await callback(flow.callbackUrl, flow.stateCookie), "boards_session");
    } finally {
      idp.state.user = { sub: "u-alice", name: "Alice Admin", email: "alice@example.com", roles: ["boards-admin"] };
    }
    const me = await api(alt.base, "/api/me", { cookie });
    assert.equal(me.body.name, "carol");
  });

  process.stdout.write("\nE-mail claim\n");

  // Reads the user's row back through the room dialog's own search: that is
  // the only place the e-mail is actually used, and it proves the value reached
  // the database rather than just the session cookie.
  // api() takes headers only; the body comes from a fetch init object spread
  const post = async (base, path, cookie, body) => {
    const res = await fetch(base + path, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify(body),
      redirect: "manual",
    });
    const text = await res.text();
    return { status: res.status, text, body: text ? JSON.parse(text) : null };
  };
  const directory = async (base, cookie, q) => {
    // the room first: with a user system on, a board needs a room its creator
    // is in, and only a room owner may search the directory
    const room = await post(base, "/api/rooms", cookie, { name: `room ${Date.now()}` });
    assert.equal(room.status, 201, room.text);
    const board = await post(base, "/api/boards", cookie, { name: `directory ${Date.now()}`, roomId: room.body.room.id });
    assert.equal(board.status, 201, board.text);
    return api(base, `/api/users?q=${encodeURIComponent(q)}`, { cookie });
  };

  for (const [label, claims, expected] of [
    [
      "an address in preferred_username is the e-mail when email is absent",
      { sub: "u-upn", name: "Upn User", preferred_username: "upn.user@contoso.com", roles: ["boards-admin"] },
      "upn.user@contoso.com",
    ],
    [
      "email wins over preferred_username when both are addresses",
      {
        sub: "u-both",
        name: "Both User",
        email: "both@contoso.com",
        preferred_username: "both.upn@contoso.com",
        roles: ["boards-admin"],
      },
      "both@contoso.com",
    ],
    [
      "SAM_ACCOUNT_NAME-style preferred_username does not become an e-mail",
      { sub: "u-sam", name: "Sam User", preferred_username: "CONTOSO\\sam.user", roles: ["boards-admin"] },
      null,
    ],
    [
      "a malformed email claim does not become an e-mail",
      { sub: "u-bad", name: "Bad User", email: "not an address", preferred_username: "bad", roles: ["boards-admin"] },
      null,
    ],
    ["the login name stands in for the name when name is absent", { sub: "u-noname", preferred_username: "noname@contoso.com", roles: ["boards-admin"] }, "noname@contoso.com"],
  ]) {
    await step(`email fallback: ${label}`, async () => {
      const alt = await startBoards(oidcEnv);
      idp.state.user = claims;
      let cookie;
      try {
        const flow = await startFlow(alt.base);
        cookie = cookieNamed(await callback(flow.callbackUrl, flow.stateCookie), "boards_session");
        assert.ok(cookie, "the login succeeded");
        const me = await api(alt.base, "/api/me", { cookie });
        assert.equal(me.body.id, claims.sub);
        assert.equal(me.body.email ?? null, expected);
        await sleep(100); // recordUser runs after the response is sent
        // no address at all: search the person up by the name they signed in with
        const found = await directory(alt.base, cookie, expected || claims.name);
        assert.equal(found.status, 200, found.text);
        const row = found.body.users.find((user) => user.id === claims.sub);
        assert.ok(row, `the directory knows ${claims.sub}: ${found.text}`);
        assert.equal(row.email ?? null, expected, "the stored row carries the same e-mail");
      } finally {
        idp.state.user = { sub: "u-alice", name: "Alice Admin", email: "alice@example.com", roles: ["boards-admin"] };
      }
    });
  }

  await step("a later login refreshes the stored name and e-mail of the directory row", async () => {
    const alt = await startBoards(oidcEnv);
    const login = async () => {
      const flow = await startFlow(alt.base);
      return cookieNamed(await callback(flow.callbackUrl, flow.stateCookie), "boards_session");
    };
    let cookie;
    try {
      idp.state.user = { sub: "u-rename", name: "Old Name", email: "old@contoso.com", roles: ["boards-admin"] };
      cookie = await login();
      await sleep(100);
      idp.state.user = { sub: "u-rename", name: "New Name", email: "new@contoso.com", roles: ["boards-admin"] };
      cookie = await login();
    } finally {
      idp.state.user = { sub: "u-alice", name: "Alice Admin", email: "alice@example.com", roles: ["boards-admin"] };
    }
    // searched by the new address five seconds after the first login: the
    // 60-second "seen" throttle must not hold the old row in place
    await sleep(100);
    const byNew = await directory(alt.base, cookie, "new@contoso.com");
    const row = byNew.body.users.find((user) => user.id === "u-rename");
    assert.ok(row, `the directory finds the new address: ${byNew.text}`);
    assert.equal(row.name, "New Name");
    assert.equal(row.email, "new@contoso.com");
  });

  process.stdout.write("\nMicrosoft Entra ID-shaped tokens\n");

  const ENTRA_TENANT = "72f988bf-86f1-41af-91ab-2d7cd011db47";
  const entraIdp = await startIdp({ issuerPath: `/${ENTRA_TENANT}/v2.0` });
  const entraEnv = {
    ...oidcEnv,
    OIDC_ISSUER: entraIdp.issuer,
    OIDC_ROLES_CLAIM: "roles",
  };
  const entraUser = {
    sub: "pairwise-sub-for-this-client",
    oid: "00000000-0000-0000-0000-0000000000a1",
    name: "Alice Entra",
    preferred_username: "alice@contoso.com",
    email: "alice@contoso.com",
    roles: ["boards-admin"],
  };
  const entraApp = await startBoards(entraEnv);

  await step("Entra v2.0 token: oid is the id, roles and name come from the top level", async () => {
    entraIdp.state.user = entraUser;
    try {
      const first = await startFlow(entraApp.base);
      const firstCookie = cookieNamed(await callback(first.callbackUrl, first.stateCookie), "boards_session");
      const me = await api(entraApp.base, "/api/me", { cookie: firstCookie });
      assert.equal(me.body.id, entraUser.oid, "oid wins over the pairwise sub");
      assert.equal(me.body.name, "Alice Entra");
      assert.equal(me.body.email, "alice@contoso.com");
      assert.deepEqual(me.body.roles, ["boards-admin"]);

      // same person, another login: rooms/owners key on this id, so it must not drift
      const second = await startFlow(entraApp.base);
      const secondCookie = cookieNamed(await callback(second.callbackUrl, second.stateCookie), "boards_session");
      const again = await api(entraApp.base, "/api/me", { cookie: secondCookie });
      assert.equal(again.body.id, me.body.id, "the same person keeps the same id across logins");
    } finally {
      entraIdp.state.user = { sub: "u-alice", name: "Alice Admin", email: "alice@example.com", roles: ["boards-admin"] };
    }
  });

  const adminGroup = "11111111-1111-1111-1111-111111111111";
  await step("150 group ids stay out of the cookie and still grant a configured role", async () => {
    const groups = Array.from(
      { length: 150 },
      (_, index) => `00000000-0000-0000-0000-${String(index).padStart(12, "0")}`,
    );
    groups[149] = adminGroup; // the mapped group is last, so the whole list must be read
    const grouped = await startBoards({ ...entraEnv, OIDC_ROLE_GROUPS: `boards-admin=${adminGroup}` });
    entraIdp.state.user = { sub: "u-groupy", oid: "00000000-0000-0000-0000-0000000000b2", name: "Groupy User", roles: [] };
    entraIdp.state.extraClaims = { groups };
    try {
      const flow = await startFlow(grouped.base);
      const cookie = cookieNamed(await callback(flow.callbackUrl, flow.stateCookie), "boards_session");
      assert.ok(cookie, "the login still succeeds with many groups");
      assert.ok(cookie.length < 4096, `session cookie must stay under 4KB, got ${cookie.length}`);
      const me = await api(grouped.base, "/api/me", { cookie });
      assert.deepEqual(me.body.roles, ["boards-admin"], "the mapped group grants the role");
    } finally {
      entraIdp.state.user = { sub: "u-alice", name: "Alice Admin", email: "alice@example.com", roles: ["boards-admin"] };
      entraIdp.state.extraClaims = {};
    }
  });

  await step("groups overage logs a warning and the login still works", async () => {
    const over = await startBoards({ ...entraEnv, OIDC_ROLE_GROUPS: `boards-admin=${adminGroup}` });
    entraIdp.state.user = {
      sub: "u-overage",
      oid: "00000000-0000-0000-0000-0000000000c3",
      name: "Overage User",
      roles: ["boards-admin"],
    };
    entraIdp.state.extraClaims = {
      _claim_names: { groups: "src1" },
      _claim_sources: { src1: { endpoint: "https://graph.microsoft.com/v1.0/users/u/groups" } },
    };
    try {
      const flow = await startFlow(over.base);
      const res = await callback(flow.callbackUrl, flow.stateCookie);
      assert.equal(res.status, 302, "overage is not a login failure");
      const cookie = cookieNamed(res, "boards_session");
      assert.ok(cookie, "a session is still issued");
      await sleep(150);
      assert.match(over.text(), /groups overage/i, "the overage is logged");
      const me = await api(over.base, "/api/me", { cookie });
      assert.deepEqual(me.body.roles, ["boards-admin"], "an app role still applies");
    } finally {
      entraIdp.state.user = { sub: "u-alice", name: "Alice Admin", email: "alice@example.com", roles: ["boards-admin"] };
      entraIdp.state.extraClaims = {};
    }
  });

  await step("an Entra issuer auto-defaults OIDC_ROLES_CLAIM to roles, and explicit config wins", async () => {
    const base = {
      AUTH_MODE: "oidc",
      OIDC_ISSUER: `https://login.microsoftonline.com/${ENTRA_TENANT}/v2.0`,
      OIDC_CLIENT_ID: "boards",
      PUBLIC_URL: "https://boards.example.com",
      SESSION_SECRET: "test-session-secret-at-least-32-bytes-long",
    };
    assert.equal(createIdentity(base).oidc.rolesClaim, "roles");
    assert.equal(createIdentity({ ...base, OIDC_ROLES_CLAIM: "groups" }).oidc.rolesClaim, "groups");
    assert.equal(
      createIdentity({ ...base, OIDC_ISSUER: "https://sso.example.com/realms/boards" }).oidc.rolesClaim,
      "realm_access.roles",
      "Keycloak keeps its realm_access.roles default",
    );
  });

  for (const alias of ["common", "organizations"]) {
    await step(`Entra /${alias} issuer refuses to start`, async () => {
      const { code, text } = await startExpectingExit({
        AUTH_MODE: "oidc",
        OIDC_ISSUER: `https://login.microsoftonline.com/${alias}/v2.0`,
        OIDC_CLIENT_ID: "boards",
        PUBLIC_URL: "http://127.0.0.1:5999",
        SESSION_SECRET: "test-session-secret-at-least-32-bytes-long",
      });
      assert.ok(code !== 0 && code !== "timeout", "server must exit non-zero");
      assert.match(text(), /Directory \(tenant\) ID/, "the message says which id to use");
      assert.match(text(), /multi-tenant/i);
    });
  }
} finally {
  for (const fn of cleanups.reverse()) {
    try {
      await fn();
    } catch {
      /* best effort */
    }
  }
}

/* ------------------------------------------------------------------- verdict */

process.stdout.write(`\n${passed} passed, ${failures.length} failed\n`);
if (failures.length > 0) {
  for (const { name, error } of failures) process.stdout.write(`  FAIL ${name}: ${error?.stack || error}\n`);
  process.exit(1);
}
