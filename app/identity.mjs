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
 *
 * A future `oidc` mode is one more resolver in MODES; nothing outside this
 * module changes for it, because server.mjs only ever calls resolveUser() and
 * reads { id, name, email, roles, source }.
 *
 *   AUTH_MODE              none | header                (default none)
 *   AUTH_REQUIRED          1 = refuse anonymous /api/*  (default off)
 *   AUTH_TRUSTED_PROXIES   IP or CIDR list              (default 127.0.0.1,::1)
 *   AUTH_HEADER_ID         header with the user id      (default x-user-id)
 *   AUTH_HEADER_NAME       header with the display name (default x-user-name)
 *   AUTH_HEADER_EMAIL      header with the e-mail      (default x-user-email)
 *   AUTH_HEADER_ROLES      header with comma roles      (default x-user-roles)
 *
 * A user is { id, name, email, roles, source }; an anonymous caller is the
 * same shape with every field empty and source "none", so callers never have
 * to branch on null.
 */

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
    resolveUser(req) {
      const address = req?.socket?.remoteAddress || "";
      return resolve({ address, headers: req?.headers || {} });
    },
    /** One line for the boot log; says out loud who is believed. */
    describe() {
      if (config.mode === "none") return "auth none — every caller is anonymous";
      const trusted = config.rules.length ? `headers from ${config.rules.map((rule) => rule.label).join(", ")}` : "no trusted proxy: the headers are never believed";
      return `auth ${config.mode} — ${trusted}${config.required ? ", required" : ""}`;
    },
  };
}
