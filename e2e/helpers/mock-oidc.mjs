/** Minimal OpenID Connect provider used by the OIDC Playwright project. */
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { SignJWT, exportJWK, generateKeyPair } from "jose";

const json = (res, code, body, headers = {}) => {
  const text = JSON.stringify(body);
  res.writeHead(code, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(text),
    ...headers,
  });
  res.end(text);
};

const form = async (req) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  return new URLSearchParams(raw);
};

const cookie = (req, name) => {
  for (const part of String(req.headers.cookie || "").split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return decodeURIComponent(rest.join("="));
  }
  return "";
};

export async function startMockOidc({ users = {}, issuerPath = "" } = {}) {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const kid = `e2e-${randomBytes(4).toString("hex")}`;
  const jwk = { ...(await exportJWK(publicKey)), kid, alg: "RS256", use: "sig" };
  const codes = new Map();
  const prefix = issuerPath.replace(/\/+$/, "");
  const server = createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://mock.invalid");
    const origin = `http://127.0.0.1:${server.address().port}`;
    const issuer = `${origin}${prefix}`;
    // Entra publishes discovery and every endpoint under the tenant path, not
    // at the origin root. Strip the same prefix the app was configured with.
    const route = prefix
      ? url.pathname === prefix
        ? "/"
        : url.pathname.startsWith(`${prefix}/`)
          ? url.pathname.slice(prefix.length)
          : null
      : url.pathname;
    if (!route) return json(res, 404, { error: "not_found" });
    if (route === "/.well-known/openid-configuration") {
      return json(res, 200, {
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`,
        end_session_endpoint: `${issuer}/logout`,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
        token_endpoint_auth_methods_supported: ["client_secret_post", "none"],
        code_challenge_methods_supported: ["S256"],
        scopes_supported: ["openid", "profile", "email"],
      });
    }
    if (route === "/jwks") return json(res, 200, { keys: [jwk] });
    if (route === "/__user") {
      const user = url.searchParams.get("user") || "alice";
      res.writeHead(302, {
        location: url.searchParams.get("returnTo") || "/",
        "set-cookie": `mock_user=${encodeURIComponent(user)}; Path=/; HttpOnly; SameSite=Lax`,
      });
      return res.end();
    }
    if (route === "/authorize") {
      const user = users[cookie(req, "mock_user")] || users.alice;
      if (!user) return json(res, 400, { error: "unknown_user" });
      if (url.searchParams.get("response_type") !== "code") return json(res, 400, { error: "unsupported_response_type" });
      const code = randomBytes(24).toString("base64url");
      codes.set(code, {
        user,
        nonce: url.searchParams.get("nonce"),
        challenge: url.searchParams.get("code_challenge"),
        redirectUri: url.searchParams.get("redirect_uri"),
        clientId: url.searchParams.get("client_id"),
        expires: Date.now() + 60_000,
      });
      const target = new URL(url.searchParams.get("redirect_uri"));
      target.searchParams.set("code", code);
      target.searchParams.set("state", url.searchParams.get("state") || "");
      target.searchParams.set("iss", issuer);
      res.writeHead(302, { location: target.toString(), "cache-control": "no-store" });
      return res.end();
    }
    if (route === "/token" && req.method === "POST") {
      const body = await form(req);
      const grant = codes.get(body.get("code"));
      if (!grant || grant.expires < Date.now()) return json(res, 400, { error: "invalid_grant" });
      if (body.get("client_id") !== grant.clientId) return json(res, 400, { error: "invalid_client" });
      if (grant.challenge) {
        const digest = createHash("sha256").update(body.get("code_verifier") || "").digest("base64url");
        if (digest !== grant.challenge) return json(res, 400, { error: "invalid_grant", error_description: "PKCE mismatch" });
      }
      if (body.get("redirect_uri") && body.get("redirect_uri") !== grant.redirectUri) {
        return json(res, 400, { error: "invalid_grant", error_description: "redirect_uri mismatch" });
      }
      codes.delete(body.get("code"));
      const now = Math.floor(Date.now() / 1000);
      const idToken = await new SignJWT({
        nonce: grant.nonce,
        name: grant.user.name,
        email: grant.user.email,
        preferred_username: grant.user.email?.split("@")[0] || grant.user.id,
        roles: grant.user.roles || [],
      })
        .setProtectedHeader({ alg: "RS256", kid, typ: "JWT" })
        .setIssuer(issuer)
        .setAudience(grant.clientId)
        .setSubject(grant.user.id)
        .setIssuedAt(now)
        .setExpirationTime(now + 300)
        .sign(privateKey);
      return json(res, 200, {
        access_token: randomBytes(24).toString("base64url"),
        token_type: "Bearer",
        expires_in: 300,
        id_token: idToken,
      });
    }
    if (route === "/logout") {
      const target = url.searchParams.get("post_logout_redirect_uri") || "/";
      res.writeHead(302, { location: target });
      return res.end();
    }
    json(res, 404, { error: "not_found" });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    issuer: `http://127.0.0.1:${server.address().port}${prefix}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
