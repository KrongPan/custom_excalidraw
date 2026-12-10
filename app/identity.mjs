/**
 * identity.mjs — the one place that answers "who is calling?".
 *
 * The boards server has no accounts of its own, yet everything that records
 * who did what (board sidecars, groups, history snapshots) needs the same
 * answer on every request. That answer lives here and nowhere else:
 *
 *   AUTH_MODE=none    (default) every caller is anonymous; the app behaves
 *                     exactly as it did before accounts existed.
 *   AUTH_MODE=header  an authenticating reverse proxy puts the user in
 *                     headers and only the proxies named in
 *                     AUTH_TRUSTED_PROXIES are believed. Anywhere else the
 *                     header is a lie the browser can write itself, so it is
 *                     ignored.
 *   AUTH_MODE=oidc    the server is an OpenID Connect relying party. The user
 *                     comes from a signed session cookie set by /auth/callback
 *                     after the authorization-code + PKCE flow in oidc.mjs.
 *                     Browsers send that cookie on the WebSocket handshake too,
 *                     so HTTP and WS resolve the same person.
 *
 * Every mode is one resolver in MODES; nothing outside this module changes for
 * it, because server.mjs only ever calls resolveUser() and reads
 * { id, name, email, roles, source }.
 *
 *   AUTH_MODE              none | header | oidc        (default none)
 *   AUTH_REQUIRED          1 = refuse anonymous /api/*  (default off)
 *   AUTH_TRUSTED_PROXIES   IP or CIDR list              (default 127.0.0.1,::1)
 *   AUTH_HEADER_ID         header with the user id      (default x-user-id)
 *   AUTH_HEADER_NAME       header with the display name (default x-user-name)
 *   AUTH_HEADER_EMAIL      header with the e-mail      (default x-user-email)
 *   AUTH_HEADER_ROLES      header with comma roles      (default x-user-roles)
 *   OIDC_ISSUER            issuer URL, discovery is /  (required in oidc)
 *   OIDC_CLIENT_ID         client id                   (required in oidc)
 *   OIDC_CLIENT_SECRET     client secret               (optional: public client)
 *   PUBLIC_URL             external base URL           (required in oidc)
 *   OIDC_SCOPES            space-separated scopes      (default openid profile email)
 *   SESSION_SECRET         HMAC key, >= 32 chars       (required in oidc)
 *   SESSION_TTL            session lifetime            (default 8h)
 *   OIDC_ROLES_CLAIM       dot path in the ID token    (default realm_access.roles;
 *                                                       `roles` for Microsoft Entra)
 *   OIDC_NAME_CLAIM        dot path in the ID token    (default name)
 *   OIDC_GROUP_CLAIM       dot path to group IDs       (default groups)
 *   OIDC_ROLE_GROUPS       role=group-id,...; grants a role when the ID token's
 *                          groups claim contains that group object ID
 *
 * The session cookie only carries id/name/email/roles/exp. It is HMAC-signed
 * with SESSION_SECRET; a tampered or expired one resolves as anonymous. The
 * raw id_token is never stored in it: Entra ID tokens overflow a 4KB cookie,
 * and RP-initiated logout uses client_id and post_logout_redirect_uri instead.
 *
 * A user is { id, name, email, roles, source }; an anonymous caller is the
 * same shape with every field empty and source "none", so callers never have
 * to branch on null.
 */

import { createHmac, timingSafeEqual } from "node:crypto";

/* Field ceilings: a header is attacker-controlled text, so it is clipped
 * before it reaches a sidecar or a websocket frame. E-mail gets the RFC
 * length; a role is a short slug, and nobody needs more than a handful. */
export const LIMITS = Object.freeze({ id: 200, name: 80, email: 254, role: 40, roles: 8 });

/* Only a loopback peer is trusted by default: `docker compose` fronted by a
 * same-host nginx works out of the box, a remote client never does. */
const DEFAULT_TRUSTED_PROXIES = "127.0.0.1,::1";

/* Strip C0/C1 controls (a header may carry CR/LF-free but still ugly bytes)
 * then clip by code points, so a Thai name is never cut mid-character. */
function clip(text, max) {
  const clean = String(text || "").replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return [...clean].slice(0, max).join("");
}

/*
 * Node hands header values over as latin1 bytes. A proxy that forwards a Thai
 * name as UTF-8 therefore arrives as mojibake here, so the bytes are decoded
 * back as UTF-8 — unless that would lose something, in which case the original
 * (already correct, plain ASCII/latin1) text is kept.
 */
function decodeHeader(raw) {
  if (!/[\u0080-\u00ff]/.test(raw)) return raw;
  const text = Buffer.from(raw, "latin1").toString("utf8");
  return text.includes("\uFFFD") ? raw : text;
}

/*
 * Some proxies can only send Latin-1 header values, so they percent-encode the
 * name instead (the editor does the same for its soft name). A value that
 * carries escape sequences is decoded; one that does not is left untouched.
 */
function percentDecode(text) {
  if (!/%[0-9A-Fa-f]{2}/.test(text)) return text;
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** One header value as text: UTF-8 bytes recovered, percent escapes decoded. */
export function decodeHeaderValue(raw) {
  if (typeof raw !== "string") return "";
  return clip(percentDecode(decodeHeader(raw)), LIMITS.id + LIMITS.email + LIMITS.name);
}

const headerText = (headers, name) => decodeHeaderValue(headers?.[name]);

/* ------------------------------------------------------------------ address */

/** Bytes of one address, or null. An IPv4-mapped IPv6 address reads as IPv4. */
function addressOf(text) {
  let value = String(text || "").trim().replace(/%.*$/, ""); // drop an IPv6 zone id
  if (!value) return null;
  const mapped = value.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i);
  if (mapped) value = mapped[1];
  return value.includes(":") ? ipv6AddressOf(value) : ipv4AddressOf(value);
}

function ipv4AddressOf(text) {
  const parts = text.split(".");
  if (parts.length !== 4) return null;
  const bytes = Buffer.alloc(4);
  for (let index = 0; index < 4; index += 1) {
    if (!/^\d{1,3}$/.test(parts[index])) return null;
    const value = Number(parts[index]);
    if (value > 255) return null;
    bytes[index] = value;
  }
  return { version: 4, bytes };
}

/** Eight 16-bit groups of an IPv6 literal, `::` expanded, or null. */
function ipv6Groups(text) {
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const side = (raw) => {
    if (!raw) return [];
    const groups = [];
    for (const part of raw.split(":")) {
      if (!/^[0-9a-f]{1,4}$/i.test(part)) return null;
      groups.push(Number.parseInt(part, 16));
    }
    return groups;
  };
  const head = side(halves[0]);
  const tail = halves.length === 2 ? side(halves[1]) : [];
  if (!head || !tail) return null;
  const zeros = 8 - head.length - tail.length;
  // a single-colon address must already be full length; `::` may stand for any
  if (halves.length === 1 ? zeros !== 0 : zeros < 0) return null;
  return [...head, ...new Array(zeros).fill(0), ...tail];
}

function ipv6AddressOf(text) {
  const groups = ipv6Groups(text);
  if (!groups) return null;
  const bytes = Buffer.alloc(16);
  groups.forEach((group, index) => bytes.writeUInt16BE(group, index * 2));
  return { version: 6, bytes };
}

/** One trusted-proxy entry (`10.0.0.0/8`, `127.0.0.1`, `fd00::/8`). */
function ruleOf(text) {
  const raw = String(text || "").trim();
  const slash = raw.indexOf("/");
  const base = addressOf(slash === -1 ? raw : raw.slice(0, slash));
  if (!base) return { error: `"${raw}" is not an IP address` };
  const width = base.version === 4 ? 32 : 128;
  let prefix = width;
  if (slash !== -1) {
    const digits = raw.slice(slash + 1);
    if (!/^\d{1,3}$/.test(digits)) return { error: `"${raw}" has no valid prefix length` };
    prefix = Number(digits);
    if (prefix > width) return { error: `"${raw}" has a prefix longer than ${width}` };
  }
  return { rule: { version: base.version, prefix, bytes: base.bytes, label: raw } };
}

/** Does the peer address fall inside the rule's network? */
function insideRule(peer, rule) {
  if (!peer || peer.version !== rule.version) return false;
  const whole = Math.floor(rule.prefix / 8);
  const rest = rule.prefix % 8;
  for (let index = 0; index < whole; index += 1) {
    if (peer.bytes[index] !== rule.bytes[index]) return false;
  }
  if (!rest) return true;
  const mask = (0xff << (8 - rest)) & 0xff;
  return (peer.bytes[whole] & mask) === (rule.bytes[whole] & mask);
}

/* ------------------------------------------------------------------- warning */

/*
 * Publishing the board port is the quiet way to hand out identities. With
 * Docker's userland proxy or NAT in the way, every client — LAN machines that
 * never touched the auth proxy included — reaches the container from the
 * bridge gateway (172.x.0.1). Trusting that address, a bridge range or a
 * default route therefore trusts the whole network, and any browser can then
 * forge X-User-Id. Such a rule is worth one loud line in the start-up log.
 */
const BRIDGE_SPACE = { version: 4, bytes: Buffer.from([172, 16, 0, 0]), prefix: 12 };
const BRIDGE_WIDEST = 16; // a whole Docker bridge network, not one proxy host

/** Which Docker gateway address a narrow rule hands out, or null. */
function gatewayOf(rule) {
  if (rule.version !== 4 || rule.prefix < 28) return null; // one host, or a handful
  if (!insideRule({ version: 4, bytes: rule.bytes }, BRIDGE_SPACE)) return null;
  // Docker gives every bridge network .1 as its gateway: 172.17.0.1, 172.18.0.1 ...
  const gateway = { version: 4, bytes: Buffer.from([rule.bytes[0], rule.bytes[1], rule.bytes[2], 1]) };
  return insideRule(gateway, rule) ? `${rule.label} (a Docker network gateway)` : null;
}

/** Why the rule is too generous, or "" when it covers roughly one proxy. */
function tooGenerous(rule) {
  if (rule.prefix === 0) return `${rule.label} (every address)`;
  if (rule.version !== 4) return "";
  // 172.0.0.0/8, 172.16.0.0/12: the rule spans the whole Docker bridge space
  if (rule.prefix <= BRIDGE_SPACE.prefix && insideRule(BRIDGE_SPACE, rule)) return `${rule.label} (the whole bridge space)`;
  // 172.17.0.0/16 and its siblings: one whole bridge network, gateway included.
  // A /24 stays quiet — that is the same-network proxy setup.
  if (rule.prefix <= BRIDGE_WIDEST && insideRule({ version: 4, bytes: rule.bytes }, BRIDGE_SPACE)) {
    return `${rule.label} (a whole bridge network)`;
  }
  return gatewayOf(rule) || "";
}

/** The one line to print at start-up, or "" when nothing looks dangerous. */
function warningOf(config) {
  if (config.mode === "none") return "";
  const risky = config.rules.map(tooGenerous).filter(Boolean);
  if (!risky.length) return "";
  return (
    `warn AUTH_TRUSTED_PROXIES trusts ${risky.join(", ")} — behind a published port every client ` +
    "looks like the Docker bridge gateway, so anyone on the network can forge x-user-id; trust the " +
    "proxy container only and do not publish this port (README: ผู้ใช้และการยืนยันตัวตน)"
  );
}

/* ------------------------------------------------------------ oidc session */

/*
 * The session cookie is a compact signed envelope, not a JWT: the server is
 * both issuer and only verifier, so a JWT's algorithm negotiation would add
 * attack surface without adding anything. HMAC-SHA256 over the payload, with
 * SESSION_SECRET, is enough to make a cookie unforgeable; expiry is checked
 * from `exp`, not trusted to the browser's Max-Age.
 */
export const SESSION_COOKIE = "boards_session";
export const OIDC_STATE_COOKIE = "boards_oidc_state";
const SESSION_SECRET_MIN = 32;
const SESSION_TTL_DEFAULT = 8 * 60 * 60;
const OIDC_STATE_TTL = 10 * 60;
const OIDC_SCOPES_DEFAULT = "openid profile email";

const hmacOf = (body, secret) => createHmac("sha256", secret).update(body).digest("base64url");

/** One signed value: base64url(JSON) + "." + base64url(HMAC). */
export function signValue(payload, secret) {
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `${body}.${hmacOf(body, secret)}`;
}

/**
 * The payload of a value this server signed, or null. Length and shape are
 * bounded before any crypto so a huge or malformed cookie costs almost
 * nothing; the comparison itself is constant-time.
 */
export function verifyValue(token, secret) {
  if (typeof token !== "string" || token.length === 0 || token.length > 8192) return null;
  const dot = token.lastIndexOf(".");
  if (dot <= 0 || dot === token.length - 1) return null;
  const body = token.slice(0, dot);
  const signature = token.slice(dot + 1);
  if (!/^[A-Za-z0-9_-]+$/.test(body) || !/^[A-Za-z0-9_-]+$/.test(signature)) return null;
  const given = Buffer.from(signature, "utf8");
  const wanted = Buffer.from(hmacOf(body, secret), "utf8");
  if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) return null;
  try {
    const value = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/** One cookie from a Cookie header, or null. Values are not URL-decoded. */
export function cookieFrom(headers, name) {
  const raw = headers?.cookie;
  if (typeof raw !== "string") return null;
  for (const part of raw.split(";")) {
    const equals = part.indexOf("=");
    if (equals < 0) continue;
    if (part.slice(0, equals).trim() === name) return part.slice(equals + 1).trim();
  }
  return null;
}

/** A Set-Cookie value with the flags this app always wants. */
export function cookieHeader(name, value, { path = "/", maxAge, secure = false } = {}) {
  let out = `${name}=${value}; Path=${path}; SameSite=Lax; HttpOnly`;
  if (Number.isFinite(maxAge)) out += `; Max-Age=${Math.max(0, Math.floor(maxAge))}`;
  if (secure) out += "; Secure";
  return out;
}

/** "8h", "30m", "3600" -> seconds; throws on anything else. */
function durationSeconds(raw, fallback, name) {
  const text = String(raw ?? "").trim();
  if (!text) return fallback;
  const match = text.match(/^(\d+)([smhd])?$/i);
  if (!match) throw new Error(`${name}="${text}" is not a duration like 8h, 30m or 3600`);
  const unit = (match[2] || "s").toLowerCase();
  const seconds = Number(match[1]) * { s: 1, m: 60, h: 3600, d: 86400 }[unit];
  if (!Number.isSafeInteger(seconds) || seconds < 1) throw new Error(`${name}="${text}" is too short`);
  if (seconds > 30 * 86400) throw new Error(`${name}="${text}" is longer than 30 days`);
  return seconds;
}

/** An absolute http(s) issuer URL; a path is allowed (Keycloak realms). */
function issuerUrl(raw, name) {
  const text = String(raw ?? "").trim();
  if (!text) throw new Error(`${name} is required when AUTH_MODE=oidc`);
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new Error(`${name}="${text}" is not a URL`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error(`${name} must be http or https`);
  if (url.search || url.hash) throw new Error(`${name} must not carry a query or a fragment`);
  return text.replace(/\/+$/, "");
}

/*
 * Microsoft Entra ID is single-tenant here. A v2.0 issuer must name exactly
 * one directory, because `iss` is checked against that tenant: the /common and
 * /organizations endpoints mint tokens for many directories, so accepting one
 * would mean accepting an `iss` this app cannot validate. A concrete tenant's
 * discovery metadata already carries that tenant in `issuer`; the domain and
 * v1 spellings are rejected too, so there is exactly one issuer to compare.
 */
const ENTRA_HOST = "login.microsoftonline.com";
const ENTRA_MULTI_TENANT = new Set(["common", "organizations", "consumers"]);
const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const hostOf = (issuer) => {
  try {
    return new URL(issuer).hostname.toLowerCase();
  } catch {
    return "";
  }
};

const isEntraIssuer = (issuer) => hostOf(issuer) === ENTRA_HOST;

/** Validate a single-tenant Entra v2.0 issuer, or explain what to use instead. */
function checkEntraIssuer(issuer) {
  if (!isEntraIssuer(issuer)) return;
  let url;
  try {
    url = new URL(issuer);
  } catch {
    return; // issuerUrl already rejected this
  }
  if (url.protocol !== "https:") {
    throw new Error(`OIDC_ISSUER="${issuer}" must use https for Microsoft Entra ID`);
  }
  const parts = url.pathname.split("/").filter(Boolean);
  const tenant = parts[0] || "";
  if (ENTRA_MULTI_TENANT.has(tenant.toLowerCase())) {
    throw new Error(
      `OIDC_ISSUER="${issuer}" uses the multi-tenant "${tenant}" endpoint, whose tokens come from many directories; ` +
        "set OIDC_ISSUER=https://login.microsoftonline.com/<tenant-id>/v2.0 with the Directory (tenant) ID — " +
        "multi-tenant issuer validation is not supported",
    );
  }
  if (parts.length !== 2 || parts[1] !== "v2.0" || !GUID_RE.test(tenant)) {
    throw new Error(
      `OIDC_ISSUER="${issuer}" is not a single-tenant Microsoft Entra v2.0 issuer; ` +
        "set OIDC_ISSUER=https://login.microsoftonline.com/<tenant-id>/v2.0 using the Directory (tenant) ID GUID " +
        "(the onmicrosoft.com domain and the v1 endpoint are not accepted)",
    );
  }
}

/** An absolute http(s) origin with no path/query/hash, or a config error. */
function baseUrl(raw, name) {
  const text = String(raw ?? "").trim();
  if (!text) throw new Error(`${name} is required when AUTH_MODE=oidc`);
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new Error(`${name}="${text}" is not a URL`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error(`${name} must be http or https`);
  if (url.search || url.hash) throw new Error(`${name} must not carry a query or a fragment`);
  if (url.pathname !== "/" && url.pathname !== "") throw new Error(`${name} must be an origin without a path`);
  return text.replace(/\/+$/, "");
}

/** A dot path such as `realm_access.roles` or `resource_access.boards.roles`. */
function claimPath(raw, fallback) {
  const text = String(raw ?? "").trim() || fallback;
  if (!/^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/.test(text)) {
    throw new Error(`OIDC claim path "${text}" is not a dot path like realm_access.roles`);
  }
  return text;
}

/** The value at one dot path inside the ID-token claims, or undefined. */
export function claimAt(claims, path) {
  let value = claims;
  for (const key of String(path || "").split(".")) {
    if (!value || typeof value !== "object") return undefined;
    value = value[key];
  }
  return value;
}

/** A roles claim (array, or a comma string) as a clipped, deduplicated list. */
export function roleListOf(value) {
  const raw = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : [];
  const roles = [];
  for (const entry of raw) {
    if (typeof entry !== "string") continue;
    const role = clip(entry, LIMITS.role);
    if (role && !roles.includes(role)) roles.push(role);
    if (roles.length >= LIMITS.roles) break;
  }
  return roles;
}

/*
 * `OIDC_ROLE_GROUPS=boards-admin=<group-object-id>` grants a role when the
 * token's groups claim contains that directory group. Entra group IDs are
 * GUIDs, but nothing here assumes that: any non-empty token is compared
 * case-insensitively. Only the mapped role names end up in the cookie, so a
 * token with hundreds of groups still produces a tiny session.
 */
function roleGroupsOf(raw) {
  const text = String(raw ?? "").trim();
  const map = new Map();
  if (!text) return map;
  for (const entry of text.split(",")) {
    const item = entry.trim();
    if (!item) continue;
    const equals = item.indexOf("=");
    if (equals <= 0 || equals === item.length - 1) {
      throw new Error(`OIDC_ROLE_GROUPS entry "${item}" is not role=group-id`);
    }
    const role = item.slice(0, equals).trim();
    const group = item.slice(equals + 1).trim();
    if (!/^[A-Za-z0-9._-]{1,40}$/.test(role)) {
      throw new Error(`OIDC_ROLE_GROUPS role "${role}" must be 1-40 characters of A-Z, a-z, 0-9, dot, underscore or dash`);
    }
    if (!group || group.length > LIMITS.id || /[\s\u0000-\u001f\u007f]/.test(group)) {
      throw new Error(`OIDC_ROLE_GROUPS group id for "${role}" is empty, too long or contains whitespace/control characters`);
    }
    const key = group.toLowerCase();
    if (!map.has(role)) map.set(role, []);
    const ids = map.get(role);
    if (!ids.includes(key)) ids.push(key);
  }
  return map;
}

/** The ID token's groups claim as a set of case-folded ids. */
function groupSetOf(value) {
  const groups = new Set();
  const raw = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : [];
  for (const entry of raw) {
    if (typeof entry !== "string") continue;
    const id = entry.trim();
    if (id) groups.add(id.toLowerCase());
  }
  return groups;
}

/*
 * Entra replaces a large groups claim with `_claim_names` / `_claim_sources`
 * (a Graph lookup is needed to expand it). That is a normal token, not an
 * error: the login succeeds, group-based roles are simply unavailable.
 */
export function groupsOverage(claims) {
  const names = claims && typeof claims === "object" ? claims._claim_names : null;
  return Boolean(names && typeof names === "object" && !Array.isArray(names) && names.groups);
}

/**
 * The roles this token asserts: the configured roles claim first, plus any
 * role granted by a configured group-membership mapping. Mapped roles are put
 * first so a long provider role list cannot push boards-admin out of the
 * cookie's small role budget.
 */
export function rolesFromClaims(claims, settings) {
  const direct = roleListOf(claimAt(claims, settings.rolesClaim));
  const mapped = [];
  if (settings.roleGroups && settings.roleGroups.size) {
    const groups = groupSetOf(claimAt(claims, settings.groupClaim));
    for (const [role, ids] of settings.roleGroups) {
      if (ids.some((id) => groups.has(id))) mapped.push(role);
    }
  }
  const roles = [];
  for (const role of [...mapped, ...direct]) {
    if (role && !roles.includes(role)) roles.push(role);
    if (roles.length >= LIMITS.roles) break;
  }
  return { roles, overage: groupsOverage(claims) };
}

function oidcSettingsOf(env) {
  const issuer = issuerUrl(env.OIDC_ISSUER, "OIDC_ISSUER");
  checkEntraIssuer(issuer);
  const entra = isEntraIssuer(issuer);
  const clientId = String(env.OIDC_CLIENT_ID ?? "").trim();
  if (!clientId) throw new Error("OIDC_CLIENT_ID is required when AUTH_MODE=oidc");
  const publicUrl = baseUrl(env.PUBLIC_URL, "PUBLIC_URL");
  const sessionSecret = String(env.SESSION_SECRET ?? "");
  if (sessionSecret.length < SESSION_SECRET_MIN) {
    throw new Error(`SESSION_SECRET is required when AUTH_MODE=oidc and must be at least ${SESSION_SECRET_MIN} characters`);
  }
  const scopes = String(env.OIDC_SCOPES ?? "").trim() || OIDC_SCOPES_DEFAULT;
  if (!scopes.split(/[\s,]+/).includes("openid")) {
    throw new Error('OIDC_SCOPES must include "openid"');
  }
  const sessionTtl = durationSeconds(env.SESSION_TTL, SESSION_TTL_DEFAULT, "SESSION_TTL");
  return {
    issuer,
    clientId,
    clientSecret: String(env.OIDC_CLIENT_SECRET ?? "").trim() || null,
    publicUrl,
    scopes,
    sessionSecret,
    sessionTtl,
    // Entra puts app roles in the top-level `roles` claim; Keycloak's realm
    // roles live under realm_access.roles. Only an unset value auto-detects.
    rolesClaim: claimPath(env.OIDC_ROLES_CLAIM, entra ? "roles" : "realm_access.roles"),
    nameClaim: claimPath(env.OIDC_NAME_CLAIM, "name"),
    groupClaim: claimPath(env.OIDC_GROUP_CLAIM, "groups"),
    roleGroups: roleGroupsOf(env.OIDC_ROLE_GROUPS),
    secure: publicUrl.startsWith("https:"),
    redirectUri: `${publicUrl}/auth/callback`,
    postLogoutRedirectUri: `${publicUrl}/`,
  };
}

/** A live session payload as a user, or anonymous when invalid/expired. */
function oidcUser(request, settings) {
  const token = cookieFrom(request.headers, SESSION_COOKIE);
  const payload = token ? verifyValue(token, settings.sessionSecret) : null;
  if (!payload || payload.v !== 1) return anonymous();
  const exp = Number(payload.exp);
  if (!Number.isFinite(exp) || exp <= Math.floor(Date.now() / 1000)) return anonymous();
  const id = clip(payload.id, LIMITS.id);
  if (!id) return anonymous();
  return {
    id,
    name: clip(payload.name, LIMITS.name) || null,
    email: clip(payload.email, LIMITS.email) || null,
    roles: roleListOf(payload.roles),
    source: "oidc",
  };
}

/* ----------------------------------------------------------------- resolvers */

const anonymous = () => ({ id: null, name: null, email: null, roles: [], source: "none" });

/** "a, b ,,c" -> ["a", "b", "c"], deduplicated and clipped. */
function roleList(raw) {
  const roles = [];
  for (const part of String(raw || "").split(",")) {
    const role = clip(part, LIMITS.role);
    if (role && !roles.includes(role)) roles.push(role);
  }
  return roles.slice(0, LIMITS.roles);
}

/*
 * Header mode: only a trusted proxy may speak for a user. The socket address
 * is the check, not X-Forwarded-For — a header that itself claims to be a
 * proxy is worth nothing.
 */
function headerUser({ address, headers }, config) {
  const peer = addressOf(address);
  const trusted = config.rules.some((rule) => insideRule(peer, rule));
  if (!trusted) return anonymous();
  const id = clip(headerText(headers, config.idHeader), LIMITS.id);
  const name = clip(headerText(headers, config.nameHeader), LIMITS.name);
  if (!id && !name) return anonymous(); // headers absent: nobody claimed to be anyone
  return {
    id: id || null,
    name: name || null,
    email: clip(headerText(headers, config.emailHeader), LIMITS.email) || null,
    roles: roleList(headerText(headers, config.rolesHeader)),
    source: "header",
  };
}

/* The extension point: a new mode is a new resolver, not a new call site. */
const MODES = {
  none: () => anonymous,
  header: (config) => (request) => headerUser(request, config),
  oidc: (config) => (request) => oidcUser(request, config.oidc),
};

export const AUTH_MODES = Object.freeze(Object.keys(MODES));

/** `X_USER_ID`, `x-user-id` and `X-User-Id` all name the same header. */
function headerName(raw, fallback) {
  if (raw === undefined || raw === null || String(raw).trim() === "") return fallback;
  const text = String(raw).trim().toLowerCase();
  const name = text.includes("-") ? text : text.replace(/_/g, "-");
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) throw new Error(`"${text}" is not a valid HTTP header name`);
  return name;
}

/** Read + validate the whole identity configuration; throws on a bad one. */
function configOf(env) {
  const mode = String(env.AUTH_MODE ?? "none").trim().toLowerCase() || "none";
  if (!MODES[mode]) {
    throw new Error(`AUTH_MODE="${mode}" is not supported (expected: ${AUTH_MODES.join(", ")})`);
  }
  const rules = [];
  // an empty value (docker-compose `AUTH_TRUSTED_PROXIES:`) means "not set":
  // falling back to no rule at all would silently stop believing any proxy
  const proxyText = String(env.AUTH_TRUSTED_PROXIES ?? "").trim();
  const proxies = proxyText || DEFAULT_TRUSTED_PROXIES;
  for (const entry of proxies.split(",").map((part) => part.trim()).filter(Boolean)) {
    const parsed = ruleOf(entry);
    if (parsed.error) throw new Error(`AUTH_TRUSTED_PROXIES: ${parsed.error}`);
    rules.push(parsed.rule);
  }
  return {
    mode,
    required: /^(1|true|yes|on)$/i.test(String(env.AUTH_REQUIRED ?? "").trim()),
    rules,
    idHeader: headerName(env.AUTH_HEADER_ID, "x-user-id"),
    nameHeader: headerName(env.AUTH_HEADER_NAME, "x-user-name"),
    emailHeader: headerName(env.AUTH_HEADER_EMAIL, "x-user-email"),
    rolesHeader: headerName(env.AUTH_HEADER_ROLES, "x-user-roles"),
    oidc: mode === "oidc" ? oidcSettingsOf(env) : null,
  };
}

/** True when nobody signed in: no id and no name to attribute anything to. */
export const isAnonymous = (user) => !user || (!user.id && !user.name);

/**
 * Build the identity resolver the server keeps for its lifetime.
 * Throws (before listen) on an unknown mode or a malformed proxy list, so a
 * typo in the environment refuses to start instead of silently trusting
 * everybody or nobody.
 */
export function createIdentity(env = process.env) {
  const config = configOf(env);
  const resolve = MODES[config.mode](config);
  return {
    mode: config.mode,
    required: config.required,
    trustedProxies: config.rules.map((rule) => rule.label),
    /*
     * The request headers this mode reads an identity from. A response that
     * differs per viewer has to name them in Vary, or a proxy may hand one
     * person's page to another; only header mode has any.
     */
    headerNames: config.mode === "header" ? [config.idHeader, config.nameHeader, config.emailHeader, config.rolesHeader] : [],
    /** One line for the start-up log when the proxy list is too generous. */
    warning: warningOf(config),
    /** Where the browser starts a login; null outside oidc mode. */
    loginUrl: config.oidc ? "/auth/login" : null,
    /** Everything the OIDC routes need; null outside oidc mode. */
    oidc: config.oidc ? { ...config.oidc, stateTtl: OIDC_STATE_TTL, stateCookieName: OIDC_STATE_COOKIE, cookieName: SESSION_COOKIE } : null,
    resolveUser(req) {
      const address = req?.socket?.remoteAddress || "";
      return resolve({ address, headers: req?.headers || {} });
    },
    /** One line for the boot log; says out loud who is believed. */
    describe() {
      if (config.mode === "none") return "auth none — every caller is anonymous";
      if (config.mode === "oidc") {
        return `auth oidc — ${config.oidc.issuer} (client ${config.oidc.clientId})${config.required ? ", required" : ""}`;
      }
      const trusted = config.rules.length ? `headers from ${config.rules.map((rule) => rule.label).join(", ")}` : "no trusted proxy: the headers are never believed";
      return `auth ${config.mode} — ${trusted}${config.required ? ", required" : ""}`;
    },
  };
}
