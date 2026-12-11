/**
 * oidc.mjs — the OpenID Connect routes: /auth/login, /auth/callback and
 * /auth/logout.
 *
 * The protocol work is openid-client's, never hand-rolled here: discovery,
 * PKCE S256, the authorization-code exchange, and ID-token verification
 * (signature through the provider's JWKS, `iss`, `aud`, `exp`, `nonce`) all
 * happen inside it. This module only keeps the short-lived login state in a
 * signed cookie, turns verified claims into this app's user shape, and writes
 * the session cookie identity.mjs resolves on every later request.
 *
 * The login state cookie lives for ten minutes and carries the state, nonce
 * and PKCE verifier. The session cookie carries id/name/email/roles/exp only:
 * an Entra ID token is far too large for a 4KB cookie, so RP-initiated logout
 * uses client_id and post_logout_redirect_uri, never a stored id_token.
 */
import * as client from "openid-client";
import {
  claimAt,
  cookieFrom,
  cookieHeader,
  rolesFromClaims,
  signValue,
  verifyValue,
  LIMITS,
} from "./identity.mjs";

const SESSION_COOKIE_LIMIT = 3500; // leave room for the cookie name and flags
const MAX_RETURN_TO = 2048;

const textOf = (value, max) => {
  if (typeof value !== "string") return "";
  return [...value.replace(/[\u0000-\u001f\u007f]/g, "").trim()].slice(0, max).join("");
};

const redirect = (res, location, headers = {}) => {
  res.writeHead(302, {
    Location: location,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...headers,
  });
  res.end();
};

const fail = (res, status, message, cookies = null) => {
  const headers = {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  };
  if (cookies) headers["Set-Cookie"] = cookies;
  res.writeHead(status, headers);
  res.end(message);
};

/**
 * The browser may only come back to a path on this site. A leading `//` or a
 * backslash is how a "path" turns into another origin in some browsers, so
 * both are refused outright rather than normalised.
 */
export function validReturnTo(raw) {
  if (raw === undefined || raw === null || raw === "") return "/";
  const value = String(raw);
  if (value.length > MAX_RETURN_TO) return null;
  if (!value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return null;
  if (/[\\\u0000-\u001f\u007f]/.test(value)) return null;
  // percent-encoded separators are decoded by some clients before navigation
  if (/%(?:2f|5c|0[0-9a-f]|1[0-9a-f]|7f)/i.test(value)) return null;
  return value;
}

/** Something that is at least shaped like an address, so a login name is never stored as one. */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * The address this token vouches for. Keycloak and Entra both put the directory
 * login in `preferred_username` and some realms leave `email` out of the ID
 * token entirely; when the login name is an address it is the person's email.
 */
function emailFromClaims(claims) {
  // an address-shaped claim wins; one that is not an address ("" or junk) is
  // no better than no claim at all, and the login name may still carry one
  const direct = textOf(claims.email, LIMITS.email);
  if (direct && EMAIL_RE.test(direct)) return direct;
  const username = textOf(claims.preferred_username, LIMITS.email);
  return username && EMAIL_RE.test(username) ? username : null;
}

export function createOidc(identity, { log = console } = {}) {
  const settings = identity.oidc;
  if (!settings) throw new Error("createOidc needs AUTH_MODE=oidc");

  let discovered = null;

  /** Discovery once, with the same client authentication the token call uses. */
  const configuration = () => {
    if (!discovered) {
      discovered = (async () => {
        // Entra documents client_secret_post and this is also openid-client's
        // default; Keycloak accepts it too.
        const auth = settings.clientSecret ? client.ClientSecretPost(settings.clientSecret) : client.None();
        // a local Keycloak (compose profile `sso`) speaks plain http on a
        // private network; production issuers must still be https
        const options = settings.issuer.startsWith("http:") ? { execute: [client.allowInsecureRequests] } : undefined;
        const config = await client.discovery(new URL(settings.issuer), settings.clientId, undefined, auth, options);
        // The token endpoint is already behind TLS, but OpenID Connect Core
        // 3.1.3.7 still wants the ID token signature checked; openid-client
        // only does that for token-endpoint tokens when asked to.
        client.enableNonRepudiationChecks(config);
        return config;
      })().catch((error) => {
        discovered = null; // a provider that was down at boot is retried next time
        throw error;
      });
    }
    return discovered;
  };

  const clearStateCookie = () =>
    cookieHeader(settings.stateCookieName, "", { path: "/auth", maxAge: 0, secure: settings.secure });

  const clearSessionCookie = () =>
    cookieHeader(settings.cookieName, "", { path: "/", maxAge: 0, secure: settings.secure });

  const readState = (req) => {
    const token = cookieFrom(req.headers, settings.stateCookieName);
    const payload = token ? verifyValue(token, settings.sessionSecret) : null;
    if (!payload || payload.v !== 1) return null;
    if (!Number.isFinite(Number(payload.exp)) || Number(payload.exp) <= Math.floor(Date.now() / 1000)) return null;
    if (typeof payload.state !== "string" || typeof payload.nonce !== "string" || typeof payload.verifier !== "string") {
      return null;
    }
    return payload;
  };

  /**
   * The signed session value. It is deliberately tiny: the raw id_token never
   * goes in the cookie, and roles are capped by identity.mjs. If a future
   * claim makes it too big anyway, roles go first — a session without admin
   * rights is better than a browser silently dropping the whole cookie.
   */
  const sessionValue = (user) => {
    const payload = {
      v: 1,
      id: user.id,
      name: user.name || null,
      email: user.email || null,
      roles: user.roles,
      exp: Math.floor(Date.now() / 1000) + settings.sessionTtl,
    };
    let value = signValue(payload, settings.sessionSecret);
    if (value.length > SESSION_COOKIE_LIMIT) {
      payload.roles = [];
      value = signValue(payload, settings.sessionSecret);
    }
    return value;
  };

  const login = async (req, res, url) => {
    const returnTo = validReturnTo(url.searchParams.get("returnTo"));
    if (returnTo === null) return fail(res, 400, "returnTo must be a same-origin path");
    let config;
    try {
      config = await configuration();
    } catch (error) {
      log.error(`[oidc] discovery failed: ${error.message}`);
      return fail(res, 502, "identity provider is unavailable");
    }
    const state = client.randomState();
    const nonce = client.randomNonce();
    const verifier = client.randomPKCECodeVerifier();
    const challenge = await client.calculatePKCECodeChallenge(verifier);
    const target = client.buildAuthorizationUrl(config, {
      redirect_uri: settings.redirectUri,
      scope: settings.scopes,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state,
      nonce,
    });
    const stateValue = signValue(
      {
        v: 1,
        state,
        nonce,
        verifier,
        returnTo,
        exp: Math.floor(Date.now() / 1000) + settings.stateTtl,
      },
      settings.sessionSecret,
    );
    redirect(res, target.href, {
      "Set-Cookie": cookieHeader(settings.stateCookieName, stateValue, {
        path: "/auth",
        maxAge: settings.stateTtl,
        secure: settings.secure,
      }),
    });
  };

  const callback = async (req, res, url) => {
    const state = readState(req);
    if (!state) {
      return fail(res, 400, "login state is missing or expired", clearStateCookie());
    }
    if (url.searchParams.get("error")) {
      redirect(res, "/", { "Set-Cookie": [clearStateCookie(), clearSessionCookie()] });
      return;
    }
    let config;
    try {
      config = await configuration();
    } catch (error) {
      log.error(`[oidc] discovery failed: ${error.message}`);
      return fail(res, 502, "identity provider is unavailable");
    }
    const currentUrl = new URL(settings.redirectUri);
    currentUrl.search = url.search;
    let tokens;
    try {
      tokens = await client.authorizationCodeGrant(config, currentUrl, {
        pkceCodeVerifier: state.verifier,
        expectedState: state.state,
        expectedNonce: state.nonce,
        idTokenExpected: true,
      });
    } catch (error) {
      log.error(`[oidc] callback rejected: ${error.message}`);
      return fail(res, 400, "login failed", [clearStateCookie(), clearSessionCookie()]);
    }
    const claims = tokens.claims();
    if (!claims || typeof claims !== "object") {
      log.error("[oidc] token response carried no ID token claims");
      return fail(res, 400, "login failed", [clearStateCookie(), clearSessionCookie()]);
    }
    /*
     * `oid` is the directory object id and stays the same for a person across
     * app registrations and token renewals; Entra's `sub` is pairwise to this
     * client. Keycloak has no oid, so sub is the fallback and nothing changes
     * for existing deployments.
     */
    const id = textOf(claims.oid, LIMITS.id) || textOf(claims.sub, LIMITS.id);
    if (!id) {
      log.error("[oidc] ID token has no oid or sub");
      return fail(res, 400, "login failed", [clearStateCookie(), clearSessionCookie()]);
    }
    const name =
      textOf(claimAt(claims, settings.nameClaim), LIMITS.name) ||
      textOf(claims.preferred_username, LIMITS.name) ||
      textOf(claims.email, LIMITS.email) ||
      id;
    const { roles, overage } = rolesFromClaims(claims, settings);
    if (overage) {
      // Entra emits _claim_names.groups instead of the group list when a user
      // is in too many groups. The login still works; only group-based role
      // matching is unavailable, so say so once instead of crashing the flow.
      (log.warn || log.log).call(
        log,
        "[oidc] groups overage: the ID token has _claim_names.groups, so group ids are not included; " +
          "roles from OIDC_ROLE_GROUPS cannot be applied. Assign the app role directly in Entra, or reduce the user's group count.",
      );
    }
    const user = {
      id,
      name: name || null,
      email: emailFromClaims(claims),
      roles,
    };
    const returnTo = validReturnTo(state.returnTo) || "/";
    const cookies = [
      clearStateCookie(),
      cookieHeader(settings.cookieName, sessionValue(user), {
        path: "/",
        maxAge: settings.sessionTtl,
        secure: settings.secure,
      }),
    ];
    redirect(res, returnTo, { "Set-Cookie": cookies });
  };

  const logout = async (req, res) => {
    let destination = "/";
    /*
     * RP-initiated logout without a stored id_token: Entra accepts client_id
     * and returns to the registered post_logout_redirect_uri. Its docs warn
     * against UPNs or emails in logout_hint (it wants the login_hint optional
     * claim), so no hint is sent; Entra may show its account picker when more
     * than one account is signed in. Keycloak accepts client_id too. Discovery
     * is only needed to find end_session_endpoint.
     */
    try {
      const config = await configuration();
      const endpoint = config.serverMetadata().end_session_endpoint;
      if (endpoint) {
        destination = client.buildEndSessionUrl(config, {
          client_id: settings.clientId,
          post_logout_redirect_uri: settings.postLogoutRedirectUri,
        }).href;
      }
    } catch (error) {
      // a provider that cannot be reached must not trap the user in a session
      log.error(`[oidc] end-session unavailable, logging out locally: ${error.message}`);
    }
    redirect(res, destination, { "Set-Cookie": clearSessionCookie() });
  };

  /** Returns true when the route was answered; /auth/* never falls through. */
  const handle = async (req, res, url) => {
    const path = url.pathname;
    if (path === "/auth/login" || path === "/auth/callback") {
      if (req.method !== "GET" && req.method !== "HEAD") {
        fail(res, 405, "method not allowed");
        return true;
      }
      if (path === "/auth/login") await login(req, res, url);
      else await callback(req, res, url);
      return true;
    }
    if (path === "/auth/logout") {
      if (req.method !== "POST") {
        fail(res, 405, "method not allowed");
        return true;
      }
      await logout(req, res);
      return true;
    }
    fail(res, 404, "not found");
    return true;
  };

  return { handle, validReturnTo };
}
