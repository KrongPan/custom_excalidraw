#!/usr/bin/env node
/**
 * server.mjs — boards server for the self-hosted Excalidraw app.
 *
 * Zero dependencies (node:http + node:fs). Serves three things from one origin:
 *   /gallery/…   the generated board catalogue (gallery/site)
 *   /scenes/…    raw scene files (download / #url= deep link)
 *   /, /b/:id    the editor SPA (app/dist), which talks to /api/boards
 *
 * Boards are plain files on the host disk — that is the whole point: nothing
 * lives in the browser anymore. Every board is one folder:
 *
 *   DATA_DIR/<id>/scene.excalidraw           the scene the editor reads/writes
 *   DATA_DIR/<id>/meta.json                  optional title/subtitle/tags
 *   DATA_DIR/<id>/history/changes/<stamp>.excalidraw.gz    every Nth save
 *   DATA_DIR/<id>/history/daily/<YYYY-MM-DD>.excalidraw.gz one per editing day
 *
 *   DATA_DIR     board folders             (default ./gallery/scenes)
 *   APP_DIR      built SPA                 (default ./app/dist)
 *   GALLERY_DIR  built catalogue           (default ./gallery/site)
 *   GALLERY_BUILD path to gallery/build.mjs; when set, the catalogue is
 *                rewritten after every board write/rename/delete (default off)
 *   PORT         listen port               (default 5002)
 *   HISTORY_EVERY snapshot every Nth save  (default 30)
 *   HISTORY_KEEP  change snapshots kept    (default 50; 0 = history off)
 *   HISTORY_DAYS  daily snapshots kept     (default 30)
 *   HISTORY_MIGRATE 0 = skip the boot conversion of old flat history
 *   TZ           zone that splits one editing day (default Asia/Bangkok)
 *   BUILD_COMMIT build stamp shown by /api/health (default "dev")
 *   BUILD_DATE   build stamp shown by /api/health (default "dev")
 *   DATABASE_URL Prisma connection string (default file:<DATA_DIR>/boards.db)
 *
 * Metadata (rooms, members, categories, board meta, history annotations) is in
 * the database through db.mjs; the scene and its history snapshots are files.
 * The old JSON sidecars are imported once and then only read.
 *
 * The old flat layout (`<id>.excalidraw`, `<id>.meta.json`,
 * `.history/<id>/`) is still listed and opened: the first write moves the
 * board into its folder (see migrateLegacy below), and scripts/migrate-scenes.mjs
 * does the same for every board in one go.
 */

import { createServer } from "node:http";
import { createReadStream, existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { copyFile, mkdir, open, readFile, readdir, rename, rm, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, extname, join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import { brotliCompress, constants as zlib, gzip, gunzip } from "node:zlib";
import { WebSocketServer } from "ws";
import { createIdentity, decodeHeaderValue, isAnonymous } from "./identity.mjs";
import { createOidc, validReturnTo } from "./oidc.mjs";
import { mergeScene } from "./src/sceneMerge.js";
import { renderDrawdbShell } from "./drawdbShell.mjs";
import {
  BOARD_TYPE_DRAWDB,
  BOARD_TYPES,
  DiagramError,
  boardTypeOf,
  createDrawdbBoards,
  normalizeBoardType,
} from "./drawdbBoards.mjs";
import * as dbStore from "./db.mjs";

const PORT = Number(process.env.PORT || 5002);
const DATA_DIR = resolve(process.env.DATA_DIR || "./gallery/scenes");
const APP_DIR = resolve(process.env.APP_DIR || "./app/dist");
const GALLERY_DIR = resolve(process.env.GALLERY_DIR || "./gallery/site");
// drawDB is vendored and built separately; its SPA is mounted at /drawdb/.
const DRAWDB_DIR = resolve(process.env.DRAWDB_DIR || "./vendor/drawdb/dist");
const GALLERY_BUILD = process.env.GALLERY_BUILD ? resolve(process.env.GALLERY_BUILD) : "";
/*
 * History is two tiers of gzip snapshots, not one copy per save: autosave made
 * 100 uncompressed copies cover barely two hours of a 2.5 MB board. An
 * operator can retune all three windows; HISTORY_KEEP=0 turns history off.
 */
const intEnv = (raw, fallback, min) => {
  const value = Number(raw);
  return Number.isInteger(value) && value >= min ? value : fallback;
};
const HISTORY_EVERY = intEnv(process.env.HISTORY_EVERY, 30, 1);
const HISTORY_KEEP = intEnv(process.env.HISTORY_KEEP, 50, 0);
const HISTORY_DAYS = intEnv(process.env.HISTORY_DAYS, 30, 0);
const HISTORY_MIGRATE = process.env.HISTORY_MIGRATE !== "0";
/* Day boundaries follow the server's TZ; the shipped default is Bangkok. */
const HISTORY_TZ = process.env.TZ || "Asia/Bangkok";
const MAX_BODY = 32 * 1024 * 1024;

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/;
const SCENE_RE = /\.excalidraw$/i;

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".ico": "image/x-icon",
  ".wasm": "application/wasm",
  ".excalidraw": "application/json; charset=utf-8",
};
const typeOf = (p) => TYPES[extname(p).toLowerCase()] || "application/octet-stream";

/*
 * Compression is for text the browser will parse again anyway. PNG, JPEG and
 * woff2 are already packed containers: running them through brotli costs CPU
 * and saves nothing. `.excalidraw` is JSON, so a scene download does benefit.
 */
const COMPRESSIBLE = new Set([".html", ".js", ".mjs", ".css", ".json", ".map", ".svg", ".txt", ".excalidraw"]);
/* Below this the framing overhead eats the win; above it a scene is too big to buffer. */
const COMPRESS_MIN = 1024;
const COMPRESS_MAX = 8 * 1024 * 1024;
const COMPRESS_CACHE_MAX = 64 * 1024 * 1024;
/* The image is stamped at build time so /api/health can tell which build answered. */
const BUILD = { commit: process.env.BUILD_COMMIT || "dev", date: process.env.BUILD_DATE || "dev" };

const log = (...a) => console.log(new Date().toISOString(), ...a);

/*
 * "Last seen" is a database write per person, not per request: identity is
 * resolved on every request, and rewriting the row for every keystroke save
 * would put an unnecessary writer on the volume.
 */
const userSeenAt = new Map();
const USER_SEEN_MS = 60 * 1000;
function recordUser(user) {
  const id = typeof user?.id === "string" ? user.id : "";
  if (!id || isAnonymous(user)) return;
  const now = Date.now();
  const previous = userSeenAt.get(id);
  // a login that changed the stored name or email is written at once: the
  // directory and the member list should show the new one on the next request
  const renamed =
    previous != null && (previous.name !== (user.name || null) || previous.email !== (user.email || null));
  if (previous != null && !renamed && now - previous.at < USER_SEEN_MS) return;
  userSeenAt.set(id, { at: now, name: user.name || null, email: user.email || null });
  dbStore.touchUser(user).catch((error) => log("user not recorded", id, error?.message));
}

/*
 * A bad request must never take every board down with it. Node's default for a
 * rejected promise is to exit, and the request path below is async: one
 * malformed URL used to kill the process. A rejection is logged and the server
 * keeps serving; an exception that escapes the event loop entirely is still
 * fatal, but at least it is visible before the exit.
 */
process.on("unhandledRejection", (reason) => {
  log("unhandled rejection", reason?.stack || reason?.message || reason);
});
process.on("uncaughtException", (error) => {
  log("uncaught exception", error?.stack || error?.message || error);
  process.exit(1);
});

const formatBytes = (n) =>
  n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / (1024 * 1024)).toFixed(1)} MB`;

/*
 * Who is calling is decided in identity.mjs (AUTH_MODE=none|header). A
 * misconfigured identity refuses the start instead of serving everybody as
 * nobody — silently dropping an AUTH_MODE typo would look like it worked.
 */
let identity;
try {
  identity = createIdentity(process.env);
} catch (error) {
  console.error(`identity: ${error.message}`);
  process.exit(1);
}

/*
 * `AUTH_MODE=none` is the deployment with no user system at all: nobody is
 * signed in, and every request keeps the pre-identity behaviour. Any other
 * mode has a real caller to answer, so a request that arrives without one is a
 * stranger — it may read the rooms marked `everyone`, and it owns nothing.
 */
const AUTH_OFF = identity.mode === "none";

/* The OIDC routes exist only in oidc mode; the other modes never mount them. */
const oidc = identity.oidc ? createOidc(identity) : null;

/*
 * A browser puts Origin on a cross-site POST and on every WebSocket handshake;
 * another site must not be able to drive this one with the visitor's cookies.
 * Same host is us, an entry of ALLOWED_ORIGINS is an origin the operator trusts
 * (a proxy that rewrites Host, a separate front-end), and a request with no
 * Origin at all is not a browser crossing sites — curl, the build scripts and
 * the tests send none — so it passes. A malformed entry refuses the start for
 * the same reason a bad AUTH_MODE does: silently ignoring it would look right
 * and refuse every legitimate cross-origin caller.
 */
const ALLOWED_ORIGINS = (() => {
  const out = new Set();
  for (const entry of String(process.env.ALLOWED_ORIGINS || "").split(",")) {
    const value = entry.trim();
    if (!value) continue;
    let url;
    try {
      url = new URL(value);
    } catch {
      console.error(`ALLOWED_ORIGINS: "${value}" is not an origin like https://boards.example.com`);
      process.exit(1);
    }
    out.add(url.origin);
  }
  return out;
})();

/** Whether this request may act on the site: same origin, allowed, or no browser. */
function originAllowed(req) {
  const raw = req.headers.origin;
  if (raw === undefined || raw === "") return true;
  let origin;
  try {
    origin = new URL(String(raw));
  } catch {
    return false; // "null" from a sandboxed frame or a file:// page
  }
  if (ALLOWED_ORIGINS.has(origin.origin)) return true;
  // scheme is not compared: TLS usually terminates at the proxy, so the page
  // is https:// while this hop is plain http — the host is what the browser
  // sent and what we answer on
  const host = String(req.headers.host || "");
  return host !== "" && origin.host === host;
}

/*
 * A rendered page depends on who is asking: the cookie picks the remembered
 * room, and in header mode the identity headers decide which rooms exist for
 * that caller. Vary has to say so, or a proxy cache could answer one viewer
 * with another viewer's page.
 */
const IDENTITY_VARY = identity.headerNames.join(", ");

/**
 * GET /api/me: the resolved user, or the fact that nobody is signed in. Only
 * oidc mode adds the two fields the client needs to offer login/logout; with
 * AUTH_MODE=none or header the body stays exactly what it always was.
 */
const meView = (user) => {
  const auth = identity.mode === "oidc" ? { authMode: identity.mode, loginUrl: identity.loginUrl } : {};
  return isAnonymous(user)
    ? { anonymous: true, ...auth }
    : { id: user.id, name: user.name, email: user.email, roles: user.roles, source: user.source, ...auth };
};

/* ------------------------------------------------------------------ helpers */

function send(res, code, body, headers = {}) {
  res.writeHead(code, { "X-Content-Type-Options": "nosniff", ...headers });
  res.end(body);
}

/** A browser redirect that must not be stored by any cache. */
function redirect(res, location, headers = {}) {
  res.writeHead(302, {
    Location: location,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...headers,
  });
  res.end();
}
const json = (res, code, value) =>
  send(res, code, JSON.stringify(value), { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
const fail = (res, code, message, extra = {}) => json(res, code, { error: message, ...extra });

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw Object.assign(new Error("body too large"), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** The raw body, for binary uploads (the drawDB preview PNG). */
async function readBufferBody(req, limit = MAX_BODY) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error("body too large"), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * The body of a write request as one JSON object. Answers 400 itself and
 * returns null when the body is missing, unparseable, or not an object.
 */
async function readJsonObject(req, res) {
  let body;
  try {
    body = JSON.parse(await readBody(req));
  } catch {
    fail(res, 400, "body is not valid JSON");
    return null;
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    fail(res, 400, "expected a JSON object");
    return null;
  }
  return body;
}

/** Reject any path that escapes `root` (path traversal guard). */
function within(root, relPath) {
  const target = resolve(root, "." + (relPath.startsWith("/") ? relPath : `/${relPath}`));
  return target === root || target.startsWith(root + sep) ? target : null;
}

/* ------------------------------------------------------------ file responses */

const brotli = promisify(brotliCompress);
const gzipped = promisify(gzip);
const gunzipped = promisify(gunzip);
/* "<path>|<mtime>|<encoding>" -> Buffer. The SPA entry is 1.4MB and every visit
 * asks for it, so the work must happen once per file version, not per request. */
const compressed = new Map();
let compressedBytes = 0;

function rememberCompressed(key, body) {
  compressed.delete(key); // re-insert so the eviction order stays least-recent
  compressed.set(key, body);
  compressedBytes += body.length;
  for (const k of compressed.keys()) {
    if (compressedBytes <= COMPRESS_CACHE_MAX) break;
    compressedBytes -= compressed.get(k).length;
    compressed.delete(k);
  }
}

/** "br" when the client takes it (≈20% smaller than gzip), else "gzip", else null. */
function preferredEncoding(req) {
  const header = String(req?.headers?.["accept-encoding"] || "").toLowerCase();
  if (!header) return null;
  const q = new Map();
  for (const part of header.split(",")) {
    const [rawName, ...params] = part.trim().split(";");
    if (!rawName) continue;
    const weight = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
    q.set(rawName.trim(), weight ? Number(weight.slice(2)) || 0 : 1);
  }
  // highest weight wins; brotli wins a tie because it is the smaller encoding
  let best = null;
  let bestWeight = 0;
  for (const encoding of ["br", "gzip"]) {
    const weight = q.has(encoding) ? q.get(encoding) : (q.get("*") ?? 0);
    if (weight > bestWeight) {
      best = encoding;
      bestWeight = weight;
    }
  }
  return best;
}

async function compressBody(encoding, body, size) {
  if (encoding === "br") {
    return brotli(body, { params: { [zlib.BROTLI_PARAM_QUALITY]: 5, [zlib.BROTLI_PARAM_SIZE_HINT]: size } });
  }
  return gzipped(body, { level: 6 });
}

/**
 * The wire form of one file: a build-time `.br`/`.gz` written next to it
 * (`server.mjs --precompress`), else a compressed copy kept in memory, else the
 * file itself. A sidecar older than its source is ignored — it would be stale.
 */
async function wireForm(req, filePath, info) {
  const ext = extname(filePath).toLowerCase();
  if (!COMPRESSIBLE.has(ext) || info.size < COMPRESS_MIN || info.size > COMPRESS_MAX) return { encoding: null };
  const encoding = preferredEncoding(req);
  if (!encoding) return { encoding: null };
  const key = `${filePath}|${Math.round(info.mtimeMs)}|${encoding}`;
  const cached = compressed.get(key);
  if (cached) return { encoding, body: cached };

  const sidecar = `${filePath}${encoding === "br" ? ".br" : ".gz"}`;
  const sidecarInfo = await stat(sidecar).catch(() => null);
  if (sidecarInfo?.isFile() && sidecarInfo.mtimeMs >= info.mtimeMs && sidecarInfo.size < info.size) {
    const body = await readFile(sidecar);
    rememberCompressed(key, body);
    return { encoding, body };
  }

  const body = await compressBody(encoding, await readFile(filePath), info.size);
  if (body.length >= info.size) return { encoding: null }; // already dense: send it raw
  rememberCompressed(key, body);
  return { encoding, body };
}

/** Weak validator: the same bytes compressed and uncompressed are one entity. */
const etagOf = (info) => `W/"${Math.round(info.mtimeMs).toString(36)}-${info.size.toString(36)}"`;

function matchesEtag(header, etag) {
  if (!header) return false;
  const bare = etag.replace(/^W\//, "");
  return String(header)
    .split(",")
    .some((part) => {
      const tag = part.trim();
      return tag === "*" || tag.replace(/^W\//, "") === bare;
    });
}

async function serveFile(req, res, filePath, { cache = "no-cache", download = null, status = 200, revalidate = true } = {}) {
  let info;
  try {
    info = await stat(filePath);
  } catch {
    return false;
  }
  if (!info.isFile()) return false;

  const headers = {
    "Content-Type": typeOf(filePath),
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": cache,
    ...(download ? { "Content-Disposition": `attachment; filename="${download}"` } : {}),
    // the body varies by encoding even when the URL does not
    ...(COMPRESSIBLE.has(extname(filePath).toLowerCase()) ? { Vary: "Accept-Encoding" } : {}),
  };

  // Hashed /assets/* never revalidate; everything else answers a repeat visit
  // with 304 instead of re-sending the whole catalogue, thumbnail or font.
  if (revalidate) {
    const etag = etagOf(info);
    headers.ETag = etag;
    headers["Last-Modified"] = new Date(info.mtimeMs).toUTCString();
    if (matchesEtag(req?.headers?.["if-none-match"], etag)) {
      res.writeHead(304, headers);
      res.end();
      return true;
    }
  }

  const wire = await wireForm(req, filePath, info);
  if (wire.encoding) {
    headers["Content-Encoding"] = wire.encoding;
    headers["Content-Length"] = wire.body.length;
    res.writeHead(status, headers);
    res.end(wire.body);
    return true;
  }

  headers["Content-Length"] = info.size;
  res.writeHead(status, headers);
  await new Promise((ok, no) => {
    const s = createReadStream(filePath);
    s.on("error", no);
    s.on("end", ok);
    s.pipe(res);
  }).catch(() => {});
  return true;
}

async function fileExists(filePath) {
  try {
    return (await stat(filePath)).isFile();
  } catch {
    return false;
  }
}

function notFoundPage(pathname) {
  const safe = String(pathname).replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[c]);
  return `<!doctype html><html lang="th"><meta charset="utf-8"><title>ไม่พบหน้านี้ · Excalidraw boards</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#121212;color:#e8e8ea;font:16px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif}
main{text-align:center;padding:40px}h1{font-size:22px;margin:0 0 8px}p{color:#9a9aa2;margin:0 0 22px}
code{background:#1e1e24;padding:2px 6px;border-radius:5px;color:#c9c9d1}
a{display:inline-block;background:#4a5bd6;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:600}</style>
<main><h1>ไม่พบหน้านี้</h1><p><code>${safe}</code> ไม่มีอยู่ในเซิร์ฟเวอร์นี้</p><a href="/">กลับไปหน้าแกลเลอรี</a></main></html>`;
}

/* ----------------------------------------------------------------- storage */

/*
 * Every board is one folder and every path below is derived here — no route or
 * handler joins DATA_DIR by hand, so the layout can change in one place.
 *
 *   <DATA_DIR>/<id>/scene.excalidraw
 *   <DATA_DIR>/<id>/meta.json
 *   <DATA_DIR>/<id>/theme            one line, the theme the scene was saved in
 *   <DATA_DIR>/<id>/history/<ISO stamp>.excalidraw
 *
 * Legacy (pre-folder) boards keep working: they are read from the flat paths
 * until their first write, which calls migrateLegacy() and moves the scene,
 * the sidecar and the old `.history/<id>/` snapshots into the folder.
 */
const boardDir = (id) => join(DATA_DIR, id);
const scenePath = (id) => join(boardDir(id), "scene.excalidraw");
const metaPath = (id) => join(boardDir(id), "meta.json");
const historyDir = (id) => join(boardDir(id), "history");

const legacyScenePath = (id) => join(DATA_DIR, `${id}.excalidraw`);
const legacyMetaPath = (id) => join(DATA_DIR, `${id}.meta.json`);
const legacyHistoryDir = (id) => join(DATA_DIR, ".history", id);

async function dirExists(path) {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** The scene file this board currently lives in (folder first, then legacy). */
async function sceneFile(id) {
  const current = scenePath(id);
  if (await fileExists(current)) return current;
  const legacy = legacyScenePath(id);
  if (await fileExists(legacy)) return legacy;
  return null;
}

const boardExists = async (id) => (await sceneFile(id)) !== null;

/** The theme a scene names, when it is one of the two the app serves. */
function themeOf(scene) {
  const theme = scene?.appState?.theme;
  return theme === "dark" || theme === "light" ? theme : null;
}

/**
 * The theme the board is showing right now, read off the file on disk.
 * A history snapshot is a past moment of the drawing; the theme is the
 * reader's choice, so restoring one has to keep the board's current theme
 * instead of carrying the snapshot's along with the elements.
 */
async function currentTheme(id) {
  try {
    const file = await sceneFile(id);
    if (!file) return null;
    return themeOf(JSON.parse(await readFile(file, "utf8")));
  } catch {
    return null;
  }
}

/** Move one flat file into place; rename keeps mtime, copy+unlink is the fallback. */
async function moveInto(from, to) {
  try {
    await rename(from, to);
  } catch {
    await copyFile(from, to);
    await unlink(from).catch(() => {});
  }
}

/** Move `DATA_DIR/.history/<id>/` snapshots into `<id>/history/`. */
async function migrateLegacyHistory(id) {
  const from = legacyHistoryDir(id);
  let names;
  try {
    names = await readdir(from);
  } catch {
    return;
  }
  const snapshots = names.filter((name) => !name.startsWith(".") && SCENE_RE.test(name));
  if (!snapshots.length) {
    await rmdir(from).catch(() => {}); // only removes an empty directory
    return;
  }
  await mkdir(historyDir(id), { recursive: true });
  let failed = 0;
  for (const name of snapshots) {
    const target = join(historyDir(id), name);
    if (await fileExists(target)) continue; // the folder copy is the live one
    await moveInto(join(from, name), target).catch(() => {
      failed += 1;
    });
  }
  // anything that could not move stays where it is (ENOTEMPTY), so history is
  // never silently dropped
  if (!failed) await rmdir(from).catch(() => {});
  await rmdir(join(DATA_DIR, ".history")).catch(() => {});
}

/**
 * Move a legacy flat board into its folder, in place, before the first write.
 * Reads never call this: listing and opening a never-written board stays
 * side-effect free. Returns true when something was moved.
 */
async function migrateLegacy(id) {
  const hadScene = await fileExists(legacyScenePath(id));
  const hadMeta = await fileExists(legacyMetaPath(id));
  if (!hadScene && !hadMeta) {
    await migrateLegacyHistory(id);
    return false;
  }
  if (!hadScene) {
    // a stray sidecar without a scene belongs to no board: do not invent one
    return false;
  }
  await mkdir(boardDir(id), { recursive: true });
  if (await fileExists(scenePath(id))) {
    // a half-finished migration left both: the folder copy is authoritative
    await unlink(legacyScenePath(id)).catch(() => {});
  } else {
    await moveInto(legacyScenePath(id), scenePath(id));
  }
  // meta.json is imported into the database and is never moved or rewritten:
  // the old file stays where the old image expects it for a rollback.
  await migrateLegacyHistory(id);
  return true;
}

/* ----------------------------------------------------------------- history */

/*
 * Two tiers of gzip snapshots live under `<id>/history/`:
 *
 *   changes/<ISO stamp>.excalidraw.gz   the scene replaced on every
 *                                       HISTORY_EVERY-th save (default 30)
 *   daily/<YYYY-MM-DD>.excalidraw.gz    the last scene of a previous editing
 *                                       day, taken on the first save of a new
 *                                       day and dated by that file's mtime day
 *
 * The save counter in history/.counter is on disk, so the 30th save is still
 * the 30th after a restart. Both tiers skip a snapshot whose bytes equal the
 * newest snapshot they already hold; pruning keeps HISTORY_KEEP changes and
 * HISTORY_DAYS dailies. Snapshots are written tmp+rename and every failure is
 * swallowed: history may never block the save itself.
 */
const changesDir = (id) => join(historyDir(id), "changes");
const dailyDir = (id) => join(historyDir(id), "daily");
const counterPath = (id) => join(historyDir(id), ".counter");

/* These patterns are also the download route's whitelist: no `/`, no `..`,
 * nothing that could walk out of the tier directory. */
const CHANGE_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}-[0-9]{2}-[0-9]{2}-[0-9]{3}Z(?:-[0-9]+)?\.excalidraw\.gz$/;
const DAILY_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}\.excalidraw\.gz$/;

const dayFormat = (() => {
  const options = { year: "numeric", month: "2-digit", day: "2-digit" };
  try {
    return new Intl.DateTimeFormat("en-CA", { ...options, timeZone: HISTORY_TZ });
  } catch {
    return new Intl.DateTimeFormat("en-CA", options); // unknown TZ: fall back to the host
  }
})();
/** Local calendar day (`YYYY-MM-DD`) of a timestamp, in HISTORY_TZ. */
const dayOf = (ms) => dayFormat.format(new Date(ms));

/** Timestamp inside a flat snapshot name (`2026-11-25T03-38-26-351Z.excalidraw`), or NaN. */
function stampMsOf(name) {
  const ms = Date.parse(`${name.slice(0, 10)}T${name.slice(11, 19).replace(/-/g, ":")}Z`);
  return Number.isFinite(ms) ? ms : NaN;
}

/** Files of one tier that pass the name whitelist, in the order given. */
async function tierFiles(dir, pattern, order) {
  let names;
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const files = [];
  for (const name of names) {
    if (!pattern.test(name)) continue;
    const info = await stat(join(dir, name)).catch(() => null);
    if (!info?.isFile()) continue;
    files.push({ name, path: join(dir, name), bytes: info.size, mtimeMs: info.mtimeMs });
  }
  return files.sort(order);
}
const listChanges = (id) =>
  tierFiles(changesDir(id), CHANGE_RE, (a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));
const listDaily = (id) => tierFiles(dailyDir(id), DAILY_RE, (a, b) => b.name.localeCompare(a.name));

async function readSaveCount(id) {
  try {
    const count = Number((await readFile(counterPath(id), "utf8")).trim());
    return Number.isInteger(count) && count >= 0 ? count : 0;
  } catch {
    return 0;
  }
}

/** Count this save before deciding what to snapshot; the count lives on disk. */
async function bumpSaveCount(id) {
  const count = (await readSaveCount(id)) + 1;
  await mkdir(historyDir(id), { recursive: true });
  await writeAtomic(counterPath(id), `${count}\n`);
  return count;
}

/*
 * `history/index.json` annotates the two tiers: which actor a snapshot belongs
 * to, and when it was taken.
 *
 *   { "version": 1, "files": { "<name>": { "by": { id, name } | null, "savedAt": "…" } } }
 *
 * The .gz files stay byte-for-byte what they were — snapshots from before the
 * index simply have no entry and read as "unknown" — and nothing that lists a
 * tier consults this file, so a lost or hand-mangled index costs names, never
 * history. Writes are best effort: a save must not fail over an annotation.
 */

async function readHistoryIndex(id) {
  try {
    return await dbStore.getHistoryIndex(id);
  } catch {
    return {}; // database unavailable: every snapshot reads as "unknown"
  }
}

/** Index entry of one snapshot, or null when it predates the index. */
const indexEntry = (files, name) => {
  const entry = files[name];
  if (!entry || typeof entry !== "object") return null;
  return { by: actorRecord(entry.by), savedAt: typeof entry.savedAt === "string" ? entry.savedAt : null };
};

/**
 * Note one snapshot in the index. Keys whose file is gone are dropped on the
 * way, so pruning a tier or hand-deleting a .gz cannot leave the sidecar
 * describing snapshots nobody can redbStore.
 */
async function noteSnapshot(id, name, actor) {
  try {
    const files = await readHistoryIndex(id);
    files[name] = { by: actor || null, savedAt: new Date().toISOString() };
    const live = new Set([
      ...(await listChanges(id)).map((file) => file.name),
      ...(await listDaily(id)).map((file) => file.name),
      name, // noted right after its own write, before any prune
    ]);
    for (const key of Object.keys(files)) if (!live.has(key)) delete files[key];
    await dbStore.putHistoryIndex(id, files);
  } catch (error) {
    log("history index not updated", id, name, error?.message);
  }
}

async function writeSnapshot(id, dir, name, bytes, actor = null) {
  await mkdir(dir, { recursive: true });
  const packed = await gzipped(bytes, { level: 6 });
  await writeAtomic(join(dir, name), packed);
  await noteSnapshot(id, name, actor);
  return packed.length;
}

/** True when `entry` already holds exactly `bytes` (gzip output is not comparable raw). */
async function sameBytes(entry, bytes) {
  if (!entry) return false;
  try {
    return (await gunzipped(await readFile(entry.path))).equals(bytes);
  } catch {
    return false;
  }
}

/** `<ISO stamp>.excalidraw.gz`, with a counter when two saves land in one ms. */
async function changeName(id, stamp) {
  let name = `${stamp}.excalidraw.gz`;
  for (let i = 1; await fileExists(join(changesDir(id), name)); i += 1) {
    name = `${stamp}-${i}.excalidraw.gz`;
  }
  return name;
}

async function pruneChanges(id) {
  for (const old of (await listChanges(id)).slice(HISTORY_KEEP)) {
    await unlink(old.path).catch(() => {});
  }
}

async function pruneDaily(id) {
  for (const old of (await listDaily(id)).slice(HISTORY_DAYS)) {
    await unlink(old.path).catch(() => {});
  }
}

/** Change tier: keep the scene this save is about to replace. */
async function changeSnapshot(id, bytes, actor = null) {
  if (await sameBytes((await listChanges(id))[0], bytes)) return false; // the scene did not move
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  await writeSnapshot(id, changesDir(id), await changeName(id, stamp), bytes, actor);
  await pruneChanges(id);
  return true;
}

/**
 * Daily tier: the first save of a new local day keeps the scene it replaced,
 * i.e. the last state of the day before. A day without edits leaves no file,
 * and a day whose content duplicates the newest daily is skipped.
 */
async function dailySnapshot(id, day, bytes, actor = null) {
  const name = `${day}.excalidraw.gz`;
  if (await fileExists(join(dailyDir(id), name))) return false; // that day is already on disk
  if (await sameBytes((await listDaily(id))[0], bytes)) return false;
  await writeSnapshot(id, dailyDir(id), name, bytes, actor);
  await pruneDaily(id);
  return true;
}

/**
 * Convert the pre-tier history (uncompressed `<stamp>.excalidraw` files right
 * in history/) once: the newest file of each local day becomes a daily, the
 * newest HISTORY_KEEP of the rest become changes, and the rest is deleted.
 * Days are the local day (HISTORY_TZ) of each file's mtime, never of its name.
 * Idempotent, so boot can run it on every start; a board that was still on the
 * flat layout gets the same treatment on its first write.
 */
async function migrateHistoryBoard(id) {
  if (HISTORY_KEEP === 0) return null; // history off: leave the disk alone
  let names;
  try {
    names = await readdir(historyDir(id));
  } catch {
    return null;
  }
  const old = [];
  for (const name of names) {
    if (name.startsWith(".") || !SCENE_RE.test(name)) continue;
    const info = await stat(join(historyDir(id), name)).catch(() => null);
    if (!info?.isFile()) continue;
    old.push({ name, path: join(historyDir(id), name), bytes: info.size, mtimeMs: info.mtimeMs });
  }
  if (!old.length) return null;
  old.sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));
  const bytesBefore = old.reduce((sum, file) => sum + file.bytes, 0);

  /* the newest snapshot of each local day, retention window newest days first */
  const byDay = new Map();
  for (const file of old) {
    const day = dayOf(file.mtimeMs);
    if (!byDay.has(day)) byDay.set(day, file);
  }
  const days = [...byDay.keys()].sort().reverse().slice(0, HISTORY_DAYS);
  /* a copy/restore that reset every mtime collapses the days silently; the
     name stamps still tell the real span, so say it out loud */
  const nameDays = new Set(
    old.map((file) => stampMsOf(file.name)).filter((ms) => Number.isFinite(ms)).map(dayOf),
  );
  const crushed = days.length === 1 && nameDays.size > 1 ? ` (mtimes all ${days[0]}, but the snapshot names span ${nameDays.size} days — did a copy drop the mtimes?)` : "";
  const keptDays = new Set(days);
  let daily = 0;
  for (const day of days) {
    if (await fileExists(join(dailyDir(id), `${day}.excalidraw.gz`))) continue;
    await writeSnapshot(id, dailyDir(id), `${day}.excalidraw.gz`, await readFile(byDay.get(day).path));
    daily += 1;
  }

  /* the newest remaining files become change snapshots, duplicates skipped */
  let changes = 0;
  let newest = (await listChanges(id))[0] || null;
  for (const file of old) {
    if (changes >= HISTORY_KEEP) break;
    const day = dayOf(file.mtimeMs);
    if (keptDays.has(day) && byDay.get(day) === file) continue; // already a daily
    const bytes = await readFile(file.path);
    if (await sameBytes(newest, bytes)) continue;
    const name = await changeName(id, new Date(file.mtimeMs).toISOString().replace(/[:.]/g, "-"));
    await writeSnapshot(id, changesDir(id), name, bytes);
    newest = { name, path: join(changesDir(id), name), bytes: 0 };
    changes += 1;
  }

  for (const file of old) await unlink(file.path).catch(() => {});
  await pruneDaily(id);
  await pruneChanges(id);
  const kept = (await listChanges(id)).reduce((sum, file) => sum + file.bytes, 0);
  const dailyBytes = (await listDaily(id)).reduce((sum, file) => sum + file.bytes, 0);
  const removed = old.length - daily - changes;
  log(
    `history migrate ${id}: ${old.length} old -> ${daily} daily + ${changes} changes (${removed} removed), ` +
      `${formatBytes(bytesBefore)} -> ${formatBytes(kept + dailyBytes)}${crushed}`,
  );
  return { id, old: old.length, daily, changes, removed, bytesBefore, bytesAfter: kept + dailyBytes };
}

/** Boot-time conversion of every board's flat history; runs before listen. */
async function migrateAllHistories() {
  if (!HISTORY_MIGRATE) {
    log("history migrate skipped (HISTORY_MIGRATE=0)");
    return;
  }
  let names;
  try {
    names = await readdir(DATA_DIR);
  } catch {
    return;
  }
  let boards = 0;
  let before = 0;
  let after = 0;
  for (const name of names) {
    if (name.startsWith(".") || !ID_RE.test(name)) continue;
    const summary = await migrateHistoryBoard(name).catch((error) => {
      log("history migrate failed", name, error?.message);
      return null;
    });
    if (!summary) continue;
    boards += 1;
    before += summary.bytesBefore;
    after += summary.bytesAfter;
  }
  if (boards) log(`history migrate: ${boards} board(s), ${formatBytes(before)} -> ${formatBytes(after)}`);
}

/**
 * Keep the scene this save is about to overwrite, in whichever tier is due.
 * Never throws: a full disk or a corrupt snapshot must not cost the edit.
 */
async function recordHistory(id, actor = null) {
  if (HISTORY_KEEP === 0) return; // history is off: no dir, no counter, no snapshots
  try {
    await migrateHistoryBoard(id); // a board that still had flat snapshots converts now
    const source = await sceneFile(id);
    if (!source) return;
    const info = await stat(source);
    if (!info.isFile() || info.size === 0) return;
    const saves = await bumpSaveCount(id);
    const replacedDay = dayOf(info.mtimeMs);
    const changeDue = saves % HISTORY_EVERY === 0;
    const dailyDue =
      HISTORY_DAYS > 0 &&
      replacedDay < dayOf(Date.now()) &&
      !(await fileExists(join(dailyDir(id), `${replacedDay}.excalidraw.gz`)));
    if (!changeDue && !dailyDue) return;
    const bytes = await readFile(source);
    if (dailyDue) await dailySnapshot(id, replacedDay, bytes, actor);
    if (changeDue) await changeSnapshot(id, bytes, actor);
  } catch (error) {
    log("history snapshot failed", id, error?.message);
  }
}

/**
 * Keep the scene that is on disk right now, whatever the save counter says.
 * A restore calls this first: the version it is about to replace has to stay
 * recoverable even when the automatic every-N-saves snapshot is not due.
 */
async function snapshotNow(id, actor = null) {
  if (HISTORY_KEEP === 0) return false; // history is off: no tier to keep it in
  const source = await sceneFile(id);
  if (!source) return false;
  const info = await stat(source).catch(() => null);
  if (!info?.isFile() || info.size === 0) return false;
  return changeSnapshot(id, await readFile(source), actor);
}

function emptyScene() {
  return {
    type: "excalidraw",
    version: 2,
    source: "boards-server",
    elements: [],
    appState: { gridSize: 20, gridStep: 5, gridModeEnabled: false, viewBackgroundColor: "#ffffff" },
    files: {},
  };
}

function slugify(name) {
  const base = String(name || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 60);
  return base || "board";
}

async function uniqueId(wanted) {
  const base = slugify(wanted);
  for (let i = 0; i < 500; i += 1) {
    const id = i === 0 ? base : `${base}-${i + 1}`;
    if (!(await boardExists(id))) return id;
  }
  return `${base}-${Date.now().toString(36)}`;
}

/*
 * A writer that dies between writeFile and rename leaves `<scene>.tmp-<pid>-…`
 * behind and nothing will ever finish it: those cost megabytes per crash in the
 * live data dir. Only that exact prefix is swept, and only once it is surely
 * abandoned — ten minutes is far longer than any write here takes.
 */
const TMP_PREFIX = "scene.excalidraw.tmp-";
const TMP_MAX_AGE_MS = 10 * 60 * 1000;

async function sweepSceneTemps(dir, now = Date.now()) {
  let names;
  try {
    names = await readdir(dir);
  } catch {
    return 0; // not a board folder
  }
  let removed = 0;
  for (const name of names) {
    if (!name.startsWith(TMP_PREFIX)) continue;
    const file = join(dir, name);
    const info = await stat(file).catch(() => null);
    if (!info?.isFile() || now - info.mtimeMs < TMP_MAX_AGE_MS) continue;
    await unlink(file).catch(() => {});
    removed += 1;
  }
  return removed;
}

/** Sweep every board folder; runs once at boot, before the first request. */
async function sweepAllSceneTemps(now = Date.now()) {
  let names;
  try {
    names = await readdir(DATA_DIR);
  } catch {
    return 0;
  }
  let removed = 0;
  for (const name of names) {
    if (name.startsWith(".")) continue;
    removed += await sweepSceneTemps(join(DATA_DIR, name), now);
  }
  if (removed) log(`swept ${removed} abandoned scene temp file(s)`);
  return removed;
}

async function writeAtomic(path, contents) {
  const tmp = `${path}.tmp-${process.pid}-${Date.now().toString(36)}`;
  // fsync the file before the rename: rename is atomic, but without this a
  // power loss can leave the new name pointing at unwritten (empty) blocks.
  const handle = await open(tmp, "w");
  try {
    await handle.writeFile(contents);
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await rename(tmp, path);
  } catch (error) {
    await unlink(tmp).catch(() => {});
    throw error;
  }
  // the directory entry is a second thing to make durable; not every platform
  // lets you open a directory, so this is best effort and never fails a save.
  try {
    const dir = await open(dirname(path), "r");
    try {
      await dir.sync();
    } finally {
      await dir.close();
    }
  } catch {
    /* platform without directory fsync */
  }
}

/** Write a board: keep the old copy in history, then atomically replace the file. */
async function saveScene(id, scene, actor = null) {
  await mkdir(DATA_DIR, { recursive: true });
  await migrateLegacy(id); // a legacy flat board moves into its folder on the first write
  await recordHistory(id, actor);
  await mkdir(boardDir(id), { recursive: true });
  await sweepSceneTemps(boardDir(id)); // leftovers of a crashed writer, before adding another
  await writeAtomic(scenePath(id), `${JSON.stringify(scene, null, 2)}\n`);
  await stampMetaActor(id, actor); // who last wrote the board rides with the board
}

/** Serialise writes per board: two editors saving at once must not interleave. */
const boardLocks = new Map();
function withBoardLock(id, fn) {
  const prev = boardLocks.get(id) || Promise.resolve();
  const next = prev.then(fn, fn);
  boardLocks.set(
    id,
    next.catch(() => {}),
  );
  return next;
}
/* drawDB diagrams share the board folder with the Excalidraw scene, so one
 * room/identity check governs both editors and the provider never learns how
 * the lock is implemented. */
const drawdb = createDrawdbBoards({
  dataDir: DATA_DIR,
  withBoardLock,
  writeAtomic,
  readMeta,
  readVersion: (id) => dbStore.getDrawdbVersion(id),
  writeVersion: (id, version) => dbStore.setDrawdbVersion(id, version),
});


/* ----------------------------------------------------------------- actors */

/*
 * Who wrote something. A resolved user (identity.mjs) is an identity; in
 * AUTH_MODE=none the editor's own display name is all there is, so it becomes
 * a "soft" actor — a label for the history list, never proof of who did it.
 * Nothing to attribute (no user, no name) records null rather than `{}`, and
 * every reader treats a missing field as "unknown" so old boards keep working.
 */
const ACTOR_ID_MAX = 200;
const ACTOR_NAME_MAX = 80;

/** A stored/normalised actor: { id, name }, { id: null, name, soft: true } or null. */
function actorRecord(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const id = typeof raw.id === "string" ? raw.id.trim().slice(0, ACTOR_ID_MAX) : "";
  const name = typeof raw.name === "string" ? [...raw.name.trim()].slice(0, ACTOR_NAME_MAX).join("") : "";
  if (!id && !name) return null;
  return id ? { id, name: name || null } : { id: null, name, soft: true };
}

/**
 * The actor behind one write: the signed-in user when there is one, otherwise
 * the name the client claimed for itself (`softName`). A soft name never
 * upgrades a real identity — one tab could otherwise write as somebody else.
 */
function actorOf(user, softName) {
  if (!isAnonymous(user)) return actorRecord({ id: user.id, name: user.name });
  return actorRecord({ id: null, name: softName || "" });
}

/*
 * The client's own display name rides along as a header on the write calls in
 * "none" mode (the editor already knows it — it is the same name the presence
 * list shows). It is percent-encoded there because header values are Latin-1,
 * and it is only ever a label: actorOf() ignores it once a real identity exists.
 */
const CLIENT_NAME_HEADER = "x-boards-name";
const actorOfRequest = (req) => actorOf(req.user, decodeHeaderValue(req.headers?.[CLIENT_NAME_HEADER]));

const sameActor = (a, b) => (a?.id || null) === (b?.id || null) && (a?.name || null) === (b?.name || null);

/**
 * Record the writer in the board's sidecar. Runs under the board lock, after
 * the bytes are on disk: an unwritable sidecar must cost nothing but a log
 * line, and a save by the person who wrote last time writes no file at all
 * (autosave would otherwise rewrite meta.json every few hundred ms).
 */
async function stampMetaActor(id, actor, { created = false } = {}) {
  if (!actor) return false;
  try {
    const current = await readMeta(id);
    const next = { ...current };
    let changed = false;
    if (created && !actorRecord(current.createdBy)) {
      next.createdBy = actor;
      changed = true;
    }
    // creating a board is not an update: createdBy says who made it, and
    // updatedBy stays absent until somebody actually changes it
    if (!created && !sameActor(current.updatedBy, actor)) {
      next.updatedBy = actor;
      next.updatedAt = new Date().toISOString();
      changed = true;
    }
    if (!changed) return false;
    await writeMeta(id, next);
    return true;
  } catch (error) {
    log("actor not recorded", id, error?.message);
    return false;
  }
}

/* --------------------------------------------------------------------- meta */

/*
 * Board metadata lives in the database (app/db.mjs), not in a sidecar file:
 * { title, subtitle, tags, groupId, roomId, type }. `type` is `excalidraw`
 * unless the board was created as drawDB, and every legacy board defaults to
 * Excalidraw. A board belongs to at most one group; the older `groupIds`
 * array is still read on the way in (its first live entry wins) so rows
 * written by the many-to-many release keep working.
 */

const META_TITLE_MAX = 120;

async function readMeta(id) {
  return dbStore.getBoardMeta(id);
}

/** Replace the sidecar's database row; the old meta.json is left untouched. */
async function writeMeta(id, meta) {
  await dbStore.putBoardMeta(id, meta);
}

async function clearMeta(id) {
  await dbStore.clearBoardMeta(id);
}

/**
 * The one group of a board, or null. `groupId` is the stored form; a sidecar
 * written by the many-to-many release still carries `groupIds`, and the first
 * live entry of it wins. When a live group set is given, an id that no longer
 * exists in `.groups.json` reads as "no group" — it is never written back by
 * the next patch.
 */
const isGroupId = (value) => typeof value === "string" && value.length > 0;

function groupIdOf(meta, live = null) {
  const raw = Array.isArray(meta?.groupIds) ? meta.groupIds.filter(isGroupId) : [];
  if (raw.length) {
    // the first id that still exists — a dead one in front does not shadow the rest
    return live ? raw.find((id) => live.has(id)) || null : raw[0];
  }
  const single = isGroupId(meta?.groupId) ? meta.groupId : null;
  if (!single) return null;
  return live && !live.has(single) ? null : single;
}

/** The ids `.groups.json` currently holds; membership is filtered against it. */
async function liveGroupIds() {
  const { groups } = await readGroupStore();
  return new Set(groups.map((group) => group.id));
}

/**
 * Public shape: the title always exists (falls back to the board id) and
 * `groupId` is the board's one group (or null). `groupIds` rides along as
 * []/[id] so cards built by the many-to-many release and older clients keep
 * reading a membership out of it.
 */
function metaView(id, meta, { groupId = groupIdOf(meta), roomId, tagDetails = [] } = {}) {
  // the room the board sits in, as the caller resolved it (the default room
  // stands in for a board whose meta.json predates rooms)
  const filed = typeof meta?.roomId === "string" ? meta.roomId.trim() : "";
  return {
    id,
    title: typeof meta?.title === "string" && meta.title ? meta.title : id,
    subtitle: typeof meta?.subtitle === "string" ? meta.subtitle : "",
    // the legacy string array stays for clients that already read it; the new
    // rows are additive and carry their own source (board or group)
    tags: Array.isArray(meta?.tags) ? meta.tags.map(String) : [],
    tagDetails: Array.isArray(tagDetails) ? tagDetails : [],
    groupId: groupId || null,
    groupIds: groupId ? [groupId] : [],
    roomId: roomId || (ROOM_ID_RE.test(filed) ? filed : null),
    type: boardTypeOf(meta),
  };
}

async function apiMetaGet(res, req, id) {
  const access = await enterBoard(req, res, id);
  if (!access) return;
  json(
    res,
    200,
    metaView(id, access.meta, {
      groupId: groupIdOf(access.meta, await liveGroupIds()),
      roomId: access.room?.id,
      tagDetails: await dbStore.getEffectiveTags(id),
    }),
  );
}

async function apiMetaPatch(res, req, id) {
  const access = await enterBoard(req, res, id);
  if (!access) return;
  if (!refuseWrite(res, req, access)) return; // rename, move and filing are writes
  const actor = actorOfRequest(req);

  let body;
  try {
    body = JSON.parse(await readBody(req));
  } catch {
    return fail(res, 400, "body is not valid JSON");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return fail(res, 400, "expected a JSON object");
  }

  // one endpoint, independent keys: a rename does not touch the group and a
  // membership write does not rename (unknown keys stay ignored, as before)
  const hasTitle = "title" in body;
  const hasGroupIds = "groupIds" in body;
  const hasGroupId = "groupId" in body;
  const hasRoom = "roomId" in body;
  const hasMembership = hasGroupIds || hasGroupId;
  if (hasGroupIds && hasGroupId) return fail(res, 400, "send either groupIds or groupId");
  // a move clears the group: it belongs to the room the board is leaving
  if (hasRoom && hasMembership) return fail(res, 400, "a move clears the group: send either roomId or groupId");
  if (!hasTitle && !hasMembership && !hasRoom) {
    return fail(res, 400, 'expected "title", "groupId"/"groupIds" or "roomId" to be set');
  }

  let title = "";
  if (hasTitle) {
    if (typeof body.title !== "string") return fail(res, 400, 'expected "title" to be a string');
    title = body.title.trim();
    if ([...title].length > META_TITLE_MAX) {
      return fail(res, 400, `title is longer than ${META_TITLE_MAX} characters`);
    }
  }

  // groupId: the board's whole membership — null (or "") ungroups it, a string
  // files it in exactly that group. The array shape of the many-to-many
  // release is still accepted while old clients are around, but it may hold at
  // most one id: a board belongs to one group now. Members are only checked for
  // existence further down, under the group lock: "grp_nope" is an unknown id
  // (404), not a malformed one (400), which is what the UI toasts.
  let wantedGroup; // undefined = untouched, null = ungrouped, "<id>" = exactly that
  if (hasGroupIds) {
    if (!Array.isArray(body.groupIds) || body.groupIds.some((id) => typeof id !== "string")) {
      return fail(res, 400, 'expected "groupIds" to be an array of strings');
    }
    if (body.groupIds.length > 1) {
      return fail(res, 400, "a board holds one group: send at most one id in \"groupIds\"");
    }
    if (!body.groupIds.length) {
      wantedGroup = null;
    } else {
      const wanted = body.groupIds[0].trim();
      if (!wanted) return fail(res, 400, 'expected "groupIds" to be an array of strings');
      wantedGroup = wanted;
    }
  } else if (hasGroupId) {
    // the same key the UI sends: one id, or null to leave every group
    if (body.groupId === null) {
      wantedGroup = null;
    } else if (typeof body.groupId === "string") {
      const wanted = body.groupId.trim();
      if (!wanted) wantedGroup = null;
      else if (!GROUP_ID_RE.test(wanted)) return fail(res, 400, "invalid group id");
      else wantedGroup = wanted;
    } else {
      return fail(res, 400, 'expected "groupId" to be a string or null');
    }
  }

  // a move needs the target to exist and to admit the caller — membership of
  // the room it is leaving was already settled by enterBoard
  let wantedRoom; // undefined = stay, else the room id to file the board under
  if (hasRoom) {
    const raw = typeof body.roomId === "string" ? body.roomId.trim() : "";
    if (!ROOM_ID_RE.test(raw)) return fail(res, 400, "invalid room id");
    const { rooms } = await readRoomStore();
    const room = rooms.find((entry) => entry.id === raw);
    if (!room || !canSeeRoom(room, req.user)) return fail(res, 404, `room not found: ${raw}`);
    wantedRoom = room.id;
  }

  // read-modify-write under the board lock so a rename cannot race a scene save;
  // a membership write additionally takes the group lock so a group cannot be
  // deleted between the existence check and the sidecar write, and a move takes
  // the room lock so the room cannot vanish underneath it. Groups → board is
  // the order apiGroupDelete uses, so the two can never deadlock.
  const apply = () =>
    withBoardLock(id, async () => {
      const { groups } = await readGroupStore();
      const live = new Set(groups.map((group) => group.id));
      await migrateLegacy(id); // a rename is a write: the board joins its folder too
      const current = await readMeta(id);
      const { rooms } = await readRoomStore();
      const currentRoom = roomOfMeta(rooms, current);
      // an unrelated patch keeps the board where it is, but a group that is
      // gone is filtered out here — a stale id is never written back
      const nextGroup = hasRoom ? null : wantedGroup !== undefined ? wantedGroup : groupIdOf(current, live);
      if (nextGroup) {
        const group = groups.find((entry) => entry.id === nextGroup);
        if (!group) return { missing: nextGroup };
        // a board only ever holds a group of its own room
        if (roomOfGroup(rooms, group)?.id !== currentRoom?.id) return { missing: nextGroup };
      }

      const next = {};
      // the kind is part of the board, not a create-time flag: a rename or a
      // move must not turn a drawDB board back into an Excalidraw one. Only an
      // explicit sidecar value is carried, so a legacy board keeps its old
      // shape (absence still means Excalidraw).
      if (current.type === "drawdb" || current.type === "excalidraw") next.type = current.type;
      const nextTitle = hasTitle ? title : typeof current.title === "string" ? current.title : "";
      if (nextTitle) next.title = nextTitle;
      if (typeof current.subtitle === "string" && current.subtitle) next.subtitle = current.subtitle;
      if (Array.isArray(current.tags) && current.tags.length) next.tags = current.tags;
      // one key holds the membership. `groupIds` from the many-to-many release
      // is dropped here, so a rewritten sidecar is already the single shape; a
      // title-only patch on an ungrouped board keeps its old sidecar shape.
      if (nextGroup) next.groupId = nextGroup;
      else if (hasMembership || hasRoom) next.groupId = null;
      // the room is part of the sidecar like the groups: a move rewrites it,
      // everything else leaves the board where it was — and a sidecar that lost
      // its roomId (hand-edited, copied in) gets the room it is read as, so a
      // board can never drift into the open default room by accident
      const storedRoomId = typeof current.roomId === "string" ? current.roomId.trim() : "";
      const nextRoomId = hasRoom
        ? wantedRoom
        : ROOM_ID_RE.test(storedRoomId)
          ? storedRoomId
          : currentRoom?.id || "";
      if (nextRoomId) next.roomId = nextRoomId;

      // the actors are annotations, not content: a rename keeps who created the
      // board and records who renamed it, in the same shape a save uses
      const createdBy = actorRecord(current.createdBy);
      if (createdBy) next.createdBy = createdBy;
      const updatedBy = actor || actorRecord(current.updatedBy);
      if (updatedBy) {
        next.updatedBy = updatedBy;
        const updatedAt = actor ? new Date().toISOString() : current.updatedAt;
        if (typeof updatedAt === "string" && updatedAt) next.updatedAt = updatedAt;
      }

      // a board row always exists, so write it even when only the type is set
      await writeMeta(id, next);
      return { meta: next, groupId: nextGroup, roomId: nextRoomId || null, moved: hasRoom };
    });

  // the lock serialises this process; the transaction makes the board row and
  // its category link one change, so a crash cannot leave a half-moved board
  const outcome = await dbStore.transaction(() =>
    hasRoom ? withRoomsLock(apply) : hasMembership ? withGroupsLock(apply) : apply(),
  );
  if (outcome?.missing !== undefined) return fail(res, 404, `group not found: ${outcome.missing}`);

  const view = metaView(id, outcome.meta, {
    groupId: outcome.groupId,
    roomId: outcome.roomId,
    tagDetails: await dbStore.getEffectiveTags(id),
  });
  // a meta frame's envelope type must stay "meta", so stamp it last
  broadcast(id, { ...view, type: "meta" });
  log("meta", id, view.title, outcome.moved ? `→ ${outcome.roomId}` : "");
  scheduleGalleryRebuild();
  json(res, 200, view);
}

/* ------------------------------------------------------------------- groups */

/*
 * `DATA_DIR/.groups.json` is the one file behind the board categories
 * ("กลุ่ม"): a plain JSON document, hand-editable like the board folders.
 *
 *   { "version": 1, "groups": [ { id, name, color, createdAt, updatedAt } ] }
 *
 * The file is optional — no file (or a broken one) simply means zero groups and
 * is never created by a read. A board points at its one group through its own
 * meta.json (`groupId`), so membership lives with the board and this file only
 * holds the taxonomy. Deleting a group rewrites those sidecars to drop it.
 */
const GROUPS_VERSION = 1;
const GROUP_COLORS = ["violet", "blue", "teal", "amber", "rose", "slate"];
const GROUP_NAME_MAX = 40;
const GROUP_ID_RE = /^grp_[0-9a-f]{8}$/;

/* Every group write is a read-modify-write of the same file, so they share one
 * queue: the per-board lock under a key no board id can ever equal (board ids
 * must start with an alphanumeric character, ID_RE). */
const GROUPS_LOCK = "::groups";
const withGroupsLock = (fn) => withBoardLock(GROUPS_LOCK, fn);

/** One stored group, normalised; null when the record is unusable. */
function groupRecord(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  if (!GROUP_ID_RE.test(id) || !name) return null;
  const now = new Date().toISOString();
  const filed = typeof raw.roomId === "string" ? raw.roomId.trim() : "";
  const record = {
    id,
    name,
    color: GROUP_COLORS.includes(raw.color) ? raw.color : "violet",
    // a group created before rooms existed carries no roomId and is read as
    // living in the default room, exactly like a board in that position
    ...(ROOM_ID_RE.test(filed) ? { roomId: filed } : {}),
    createdAt: typeof raw.createdAt === "string" && raw.createdAt ? raw.createdAt : now,
    updatedAt: typeof raw.updatedAt === "string" && raw.updatedAt ? raw.updatedAt : now,
  };
  // absent on groups created before identities existed: keep the key off
  const createdBy = actorRecord(raw.createdBy);
  const updatedBy = actorRecord(raw.updatedBy);
  if (createdBy) record.createdBy = createdBy;
  if (updatedBy) record.updatedBy = updatedBy;
  return record;
}

/** The category store from the database, normalised to the public shape. */
async function readGroupStore() {
  try {
    const { groups } = await dbStore.getGroupStore();
    return { version: GROUPS_VERSION, groups: groups.map(groupRecord).filter(Boolean) };
  } catch (error) {
    log("categories could not be read:", error?.message);
    return { version: GROUPS_VERSION, groups: [] };
  }
}

async function writeGroupStore(groups) {
  await dbStore.putGroupStore(groups);
}

const sameGroupName = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * How many boards sit in each group — one disk scan for the whole list. A board
 * belongs to one group, so it counts once.
 */
async function groupCounts() {
  const counts = new Map();
  const live = await liveGroupIds();
  for (const [id] of await listBoards()) {
    const groupId = groupIdOf(await readMeta(id), live);
    if (groupId) counts.set(groupId, (counts.get(groupId) || 0) + 1);
  }
  return counts;
}

/**
 * Public shape of a group; `count` is added by the list endpoint only. The
 * actors are optional annotations: a group nobody signed for keeps the shape
 * it had before identities existed, so older clients see no new keys at all.
 * `roomId` is the effective room the caller resolved for it (the default room
 * for a group that predates rooms).
 */
function groupView(group, roomId = null) {
  const view = {
    id: group.id,
    name: group.name,
    color: group.color,
    roomId: roomId || null,
    createdAt: group.createdAt,
    updatedAt: group.updatedAt,
  };
  const createdBy = actorRecord(group.createdBy);
  const updatedBy = actorRecord(group.updatedBy);
  if (createdBy) view.createdBy = createdBy;
  if (updatedBy) view.updatedBy = updatedBy;
  return view;
}

/** `grp_` + 8 hex chars, never colliding with an existing group. */
async function newGroupId(groups) {
  const taken = new Set(groups.map((group) => group.id));
  for (let i = 0; i < 500; i += 1) {
    const id = `grp_${randomBytes(4).toString("hex")}`;
    if (!taken.has(id)) return id;
  }
  throw new Error("could not allocate a group id");
}

/** Validate the writable fields of a group body; `{ error }` means 400. */
function groupInput(body, { required = false } = {}) {
  const out = {};
  if ("name" in body) {
    if (typeof body.name !== "string") return { error: 'expected "name" to be a string' };
    const name = body.name.trim();
    if (!name) return { error: "name is required" };
    if ([...name].length > GROUP_NAME_MAX) return { error: `name is longer than ${GROUP_NAME_MAX} characters` };
    out.name = name;
  } else if (required) {
    return { error: 'expected "name" to be a string' };
  }
  if ("color" in body && body.color !== null && body.color !== undefined) {
    if (!GROUP_COLORS.includes(body.color)) return { error: `color must be one of ${GROUP_COLORS.join(", ")}` };
    out.color = body.color;
  }
  return out;
}

/** The group a route asked for, or null once the 404 is written: another room's
 * group does not exist as far as this caller is concerned. */
async function enterGroup(req, res, id) {
  const { rooms } = await readRoomStore();
  const { groups } = await readGroupStore();
  const group = groups.find((entry) => entry.id === id) || null;
  const room = roomOfGroup(rooms, group);
  if (!group || !canSeeRoom(room, req.user)) {
    fail(res, 404, `group not found: ${id}`);
    return null;
  }
  return { group, room };
}

async function apiGroupsList(res, req) {
  const { groups } = await readGroupStore();
  const counts = await groupCounts();
  const { rooms } = await readRoomStore();
  const only = roomQuery(req);
  if (only === null) return fail(res, 400, "invalid room id");
  if (only !== undefined) {
    const room = rooms.find((entry) => entry.id === only) || null;
    if (!canSeeRoom(room, req.user)) return fail(res, 404, `room not found: ${only}`);
  }
  // groups (or boards) follow the same rule as a single request: no user
  // system sees everything, an identity-less caller sees the `everyone` rooms.
  const out = [];
  for (const group of groups) {
    const room = roomOfGroup(rooms, group);
    if (!canSeeBoardRoom(req.user, room)) continue;
    if (only !== undefined && room?.id !== only) continue;
    out.push({ ...groupView(group, room?.id), count: counts.get(group.id) || 0 });
  }
  // a group's own tags ride along: the section header can draw them without a
  // second request per group
  const details = await dbStore.groupTagsForGroups(out.map((group) => group.id));
  for (const group of out) group.tagDetails = details[group.id] || [];
  json(res, 200, { groups: out });
}

async function apiGroupCreate(res, req) {
  let body;
  try {
    body = JSON.parse(await readBody(req));
  } catch {
    return fail(res, 400, "body is not valid JSON");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return fail(res, 400, "expected a JSON object");

  const input = groupInput(body, { required: true });
  if (input.error) return fail(res, 400, input.error);

  const actor = actorOfRequest(req);
  const outcome = await withGroupsLock(async () => {
    const { groups } = await readGroupStore();
    const { rooms } = await readRoomStore();
    const target = await targetRoom(req, rooms, body.roomId);
    if (target.status) return target;
    if (!target.room) return { status: 400, error: "no room to file the group in" };
    // a viewer may read a group but not start one in the room
    if (!canWriteRoom(roomRole(target.room, req.user))) return { status: 403, error: VIEWER_NOTICE };
    // a name is only taken inside its own room: two teams may both have a "งาน"
    if (groups.some((group) => roomOfGroup(rooms, group)?.id === target.room.id && sameGroupName(group.name, input.name))) {
      return { conflict: true };
    }
    const now = new Date().toISOString();
    const group = {
      id: await newGroupId(groups),
      name: input.name,
      color: input.color || "violet",
      roomId: target.room.id,
      createdAt: now,
      updatedAt: now,
    };
    if (actor) group.createdBy = actor;
    groups.push(group); // group order is array order: new groups append
    await writeGroupStore(groups);
    return { group, roomId: target.room.id };
  });

  if (outcome.status) return fail(res, outcome.status, outcome.error);
  if (outcome.conflict) return fail(res, 409, `group name already exists: ${input.name}`);
  log("group created", outcome.group.id, outcome.group.name);
  scheduleGalleryRebuild();
  json(res, 201, { group: groupView(outcome.group, outcome.roomId) });
}

async function apiGroupPatch(res, req, id) {
  const access = await enterGroup(req, res, id);
  if (!access) return;
  if (!refuseWrite(res, req, access)) return;
  let body;
  try {
    body = JSON.parse(await readBody(req));
  } catch {
    return fail(res, 400, "body is not valid JSON");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return fail(res, 400, "expected a JSON object");

  const input = groupInput(body);
  if (input.error) return fail(res, 400, input.error);
  if (input.name === undefined && input.color === undefined) return fail(res, 400, 'expected "name" or "color" to be set');

  const actor = actorOfRequest(req);
  const outcome = await withGroupsLock(async () => {
    const { groups } = await readGroupStore();
    const { rooms } = await readRoomStore();
    const group = groups.find((entry) => entry.id === id);
    if (!group) return { missing: true };
    const roomId = roomOfGroup(rooms, group)?.id;
    if (input.name !== undefined) {
      const clash = groups.some(
        (entry) => entry !== group && roomOfGroup(rooms, entry)?.id === roomId && sameGroupName(entry.name, input.name),
      );
      if (clash) return { conflict: true };
      group.name = input.name;
    }
    if (input.color !== undefined) group.color = input.color;
    group.updatedAt = new Date().toISOString();
    if (actor) group.updatedBy = actor;
    await writeGroupStore(groups);
    return { group, roomId };
  });

  if (outcome.missing) return fail(res, 404, `group not found: ${id}`);
  if (outcome.conflict) return fail(res, 409, `group name already exists: ${input.name}`);
  log("group updated", outcome.group.id, outcome.group.name);
  scheduleGalleryRebuild();
  json(res, 200, { group: groupView(outcome.group, outcome.roomId) });
}

async function apiGroupDelete(res, req, id) {
  const access = await enterGroup(req, res, id);
  if (!access) return;
  // membership is enough to work in a room; removing a category from under
  // everybody in it is an owner's call (a group that lost its room — an older
  // file, or a room deleted by hand — keeps the old rule, like a board's)
  if (access.room && roomRole(access.room, req.user) !== "owner") {
    return fail(res, 403, "only a room owner can delete a group");
  }
  const outcome = await dbStore.transaction(() =>
    withGroupsLock(async () => {
      const { groups } = await readGroupStore();
      const index = groups.findIndex((group) => group.id === id);
      if (index === -1) return { missing: true };

      // collect the boards first: dropping the category drops every join row,
      // so after the store write there is nothing left to find by id
      const filed = [];
      for (const [boardId] of await listBoards()) {
        if (groupIdOf(await readMeta(boardId)) === id) filed.push(boardId);
      }

      groups.splice(index, 1);
      await writeGroupStore(groups);

      // Every board filed under the group loses it and reads as ไม่มีกลุ่ม.
      // Only the membership key is rewritten: title/subtitle/tags stay exactly
      // as they were, and a leftover `groupIds` array from the many-to-many
      // release goes with it.
      let moved = 0;
      for (const boardId of filed) {
        await withBoardLock(boardId, async () => {
          await migrateLegacy(boardId);
          // the category row (and with it every join row) is already gone, so
          // read the board fresh: whatever it holds now is what must survive
          const current = await readMeta(boardId);
          const { groupIds: _dropped, ...rest } = current;
          await writeMeta(boardId, { ...rest, groupId: null });
          moved += 1;
        });
      }
      return { moved };
    }),
  );

  if (outcome.missing) return fail(res, 404, `group not found: ${id}`);
  log("group deleted", id, `(${outcome.moved} board(s) moved)`);
  scheduleGalleryRebuild();
  json(res, 200, { deleted: id, moved: outcome.moved });
}

/* --------------------------------------------------------------------- tags */

/**
 * The room a tag route names, or null once the answer is written. Tag
 * management is room-scoped: somebody who cannot see the room cannot learn its
 * tags, so the refusal is the same 404 the room routes use.
 */
async function enterTagRoom(req, res, roomId) {
  if (!ROOM_ID_RE.test(roomId)) {
    fail(res, 400, "invalid room id");
    return null;
  }
  const { rooms } = await readRoomStore();
  const room = rooms.find((entry) => entry.id === roomId) || null;
  if (!room || !canSeeRoom(room, req.user)) {
    fail(res, 404, `room not found: ${roomId}`);
    return null;
  }
  return room;
}

/** A room's tag list is edited by everybody in it except a viewer. */
async function enterTagRoomWrite(req, res, roomId) {
  const room = await enterTagRoom(req, res, roomId);
  if (!room) return null;
  if (!canWriteRoom(roomRole(room, req.user))) {
    fail(res, 403, VIEWER_NOTICE);
    return null;
  }
  return room;
}

/** The store's errors carry the reason; map the ones that are not a 400. */
function tagFailure(res, error) {
  const message = error instanceof Error ? error.message : String(error);
  if (/^unknown (room|tag|board|group)\b/.test(message)) return fail(res, 404, message);
  if (/belongs to another room/.test(message)) return fail(res, 409, message);
  if (/cannot swap inherited tag/.test(message)) return fail(res, 409, message);
  if (/is not on the board/.test(message)) return fail(res, 404, message);
  if (/same tag/.test(message)) return fail(res, 409, message);
  return fail(res, 400, message);
}

async function readJsonBody(req, res) {
  let body;
  try {
    body = JSON.parse(await readBody(req));
  } catch {
    fail(res, 400, "body is not valid JSON");
    return null;
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    fail(res, 400, "expected a JSON object");
    return null;
  }
  return body;
}

async function apiRoomTags(res, req, roomId) {
  const room = await enterTagRoom(req, res, roomId);
  if (!room) return;
  const [tags, usage] = await Promise.all([dbStore.listTags(room.id), dbStore.countTagUsage(room.id)]);
  json(res, 200, {
    tags: tags.map((tag) => ({
      ...tag,
      boardCount: usage[tag.id]?.boards || 0,
      groupCount: usage[tag.id]?.groups || 0,
    })),
  });
}

async function apiTagCreate(res, req, roomId) {
  const room = await enterTagRoomWrite(req, res, roomId);
  if (!room) return;
  const body = await readJsonBody(req, res);
  if (!body) return;
  try {
    const tag = await dbStore.createTag(room.id, {
      name: body.name,
      color: body.color,
      order: body.order,
      kanban: body.kanban,
    });
    log("tag created", tag.id, tag.name);
    scheduleGalleryRebuild();
    json(res, 201, { tag });
  } catch (error) {
    tagFailure(res, error);
  }
}

async function apiTagPatch(res, req, roomId, tagId) {
  const room = await enterTagRoomWrite(req, res, roomId);
  if (!room) return;
  const body = await readJsonBody(req, res);
  if (!body) return;
  try {
    const tag = await dbStore.updateTag(room.id, tagId, body);
    log("tag updated", tag.id, tag.name);
    scheduleGalleryRebuild();
    json(res, 200, { tag });
  } catch (error) {
    tagFailure(res, error);
  }
}

async function apiTagDelete(res, req, roomId, tagId) {
  const room = await enterTagRoom(req, res, roomId);
  if (!room) return;
  // removing a tag takes it off every board and group in the room at once,
  // which is the same weight as deleting a group: an owner's call
  if (roomRole(room, req.user) !== "owner") return fail(res, 403, "only a room owner can delete a tag");
  try {
    const removed = await dbStore.deleteTag(room.id, tagId);
    log("tag deleted", tagId, `(${removed.removedBoardLinks} board(s), ${removed.removedGroupLinks} group(s))`);
    scheduleGalleryRebuild();
    json(res, 200, removed);
  } catch (error) {
    tagFailure(res, error);
  }
}

async function apiBoardTags(res, req, id) {
  const access = await enterBoard(req, res, id);
  if (!access) return;
  json(res, 200, { tags: await dbStore.getEffectiveTags(id) });
}

async function apiBoardTagAdd(res, req, id) {
  const access = await enterBoard(req, res, id);
  if (!access) return;
  if (!refuseWrite(res, req, access)) return;
  const body = await readJsonBody(req, res);
  if (!body) return;
  if (typeof body.tagId !== "string" || !body.tagId.trim()) {
    return fail(res, 400, 'expected "tagId" to be a string');
  }
  try {
    await dbStore.addBoardTag(id, body.tagId.trim());
    json(res, 200, { tags: await dbStore.getEffectiveTags(id) });
  } catch (error) {
    tagFailure(res, error);
  }
}

async function apiBoardTagRemove(res, req, id, tagId) {
  const access = await enterBoard(req, res, id);
  if (!access) return;
  if (!refuseWrite(res, req, access)) return;
  // an inherited tag is not on the board: refusing to remove it keeps the
  // group's meaning intact, and the picker already shows it disabled
  const inherited = (await dbStore.getEffectiveTags(id)).find(
    (tag) => tag.id === tagId && tag.source === "group",
  );
  if (inherited) {
    return fail(res, 409, `tag ${tagId} is inherited from group ${inherited.sourceId}; change it on the group`);
  }
  try {
    await dbStore.removeBoardTag(id, tagId);
    json(res, 200, { tags: await dbStore.getEffectiveTags(id) });
  } catch (error) {
    tagFailure(res, error);
  }
}

async function apiBoardTagSwap(res, req, id) {
  const access = await enterBoard(req, res, id);
  if (!access) return;
  if (!refuseWrite(res, req, access)) return;
  const body = await readJsonBody(req, res);
  if (!body) return;
  const from = typeof body.from === "string" ? body.from.trim() : "";
  const to = typeof body.to === "string" ? body.to.trim() : "";
  if (!from || !to) return fail(res, 400, 'expected "from" and "to" tag ids');
  try {
    const tags = await dbStore.swapBoardTag(id, from, to);
    json(res, 200, { tags });
  } catch (error) {
    tagFailure(res, error);
  }
}

async function apiGroupTags(res, req, id) {
  const access = await enterGroup(req, res, id);
  if (!access) return;
  const details = await dbStore.groupTagsForGroups([id]);
  json(res, 200, { tags: details[id] || [] });
}

async function apiGroupTagAdd(res, req, id) {
  const access = await enterGroup(req, res, id);
  if (!access) return;
  if (!refuseWrite(res, req, access)) return;
  const body = await readJsonBody(req, res);
  if (!body) return;
  if (typeof body.tagId !== "string" || !body.tagId.trim()) {
    return fail(res, 400, 'expected "tagId" to be a string');
  }
  try {
    await dbStore.addGroupTag(id, body.tagId.trim());
    const details = await dbStore.groupTagsForGroups([id]);
    json(res, 200, { tags: details[id] || [] });
  } catch (error) {
    tagFailure(res, error);
  }
}

async function apiGroupTagRemove(res, req, id, tagId) {
  const access = await enterGroup(req, res, id);
  if (!access) return;
  if (!refuseWrite(res, req, access)) return;
  try {
    await dbStore.removeGroupTag(id, tagId);
    const details = await dbStore.groupTagsForGroups([id]);
    json(res, 200, { tags: details[id] || [] });
  } catch (error) {
    tagFailure(res, error);
  }
}

/* ---------------------------------------------------------------- people */

/** The shortest query that searches: one letter would list the whole company. */
const USER_SEARCH_MIN = 2;
const USER_SEARCH_MAX = 10;
/** Longest accepted search text; anything longer is a client bug, not a search. */
const USER_SEARCH_MAX_LENGTH = 64;

/**
 * The people directory is not a company-wide phone book: only somebody who owns
 * a room has a reason to look people up to add them, and an admin may always.
 * Everybody else signed in gets 403. The room dialog only shows its search box
 * to owners, so a viewer never meets that refusal in normal use.
 */
const DIRECTORY_REFUSAL = "only a room owner or an admin can search the people directory";
const DIRECTORY_REFUSAL_TH = "เฉพาะเจ้าของห้องหรือผู้ดูแลระบบเท่านั้นที่ค้นหาบุคลากรได้";

function ownsAnyRoom(rooms, user) {
  if (!isRealUser(user)) return false;
  return rooms.some((room) => roomRole(room, user) === "owner");
}

async function maySearchDirectory(user) {
  if (isRoomAdmin(user)) return true;
  const { rooms } = await readRoomStore();
  return ownsAnyRoom(rooms, user);
}

/**
 * GET /api/users?q= — the people directory behind the room dialog's search.
 * A signed-in caller is required (a stranger has no business enumerating the
 * company), an over-long query is a client bug and answers 400, and only an
 * owner or an admin may search at all. The endpoint is absent under
 * AUTH_MODE=none, where there is no user system to search.
 */
async function apiUsersSearch(res, req, url) {
  if (AUTH_OFF) return fail(res, 404, "user search is not available without a user system");
  if (!isRealUser(req.user)) return fail(res, 401, "authentication required");
  const q = String(url.searchParams.get("q") || "").trim();
  if (q.length > USER_SEARCH_MAX_LENGTH) {
    return fail(res, 400, `search text must be at most ${USER_SEARCH_MAX_LENGTH} characters`);
  }
  if (!(await maySearchDirectory(req.user))) {
    return fail(res, 403, DIRECTORY_REFUSAL, { messageTh: DIRECTORY_REFUSAL_TH });
  }
  if (q.length < USER_SEARCH_MIN) return json(res, 200, { users: [], q });
  let users;
  try {
    users = await dbStore.searchUsers(q, USER_SEARCH_MAX);
  } catch (error) {
    log("user search failed", q, error?.message);
    return fail(res, 500, "user search failed");
  }
  json(res, 200, { users });
}

/* -------------------------------------------------------------------- rooms */

/*
 * A room (workspace) is the unit of visibility: every board belongs to exactly
 * one room and only its members may see or change it. Rooms are one
 * hand-editable JSON file next to the boards, like the group taxonomy:
 *
 *   { "version": 1, "rooms": [ { id, name, color,
 *       members: [ { userId, role: "owner"|"member", addedBy, addedAt } ],
 *       everyone, createdBy, createdAt, updatedBy, updatedAt } ] }
 *
 * `everyone: true` makes every signed-in user an implicit member — that is how
 * the default room the boot migration creates ("ทั่วไป") behaves. A board
 * points at its room through meta.json (`roomId`) and a board without one is
 * read as sitting in the default room, so a folder copied in by hand never
 * turns up invisible.
 *
 * Membership is only checked for a real identity (`user.id` set): in
 * AUTH_MODE=none nobody is signed in, `roomRole` answers "owner" and every
 * request behaves exactly as it did before rooms existed, which keeps the live
 * open container working. A member of room A gets a plain 404 for a board of
 * room B — never a 403, so nothing leaks the existence of another team's work.
 */
const ROOMS_VERSION = 1;
const ROOM_COLORS = GROUP_COLORS;
const ROOM_NAME_MAX = GROUP_NAME_MAX;
const ROOM_ROLES = ["owner", "member", "editor", "viewer"];
const ROOM_ID_RE = /^room_[0-9a-f]{8}$/;
const ROOM_DEFAULT_NAME = "ทั่วไป";
const MEMBER_ID_MAX = 200;

/* The role that sees and manages every room, whatever the member list says. */
const ROOM_ADMIN_ROLE = (String(process.env.ROOM_ADMIN_ROLE || "").trim() || "boards-admin").slice(0, 40);

/* Room writes are read-modify-write cycles of the same file: one queue, under a
 * key no board id can ever equal (board ids start with an alphanumeric). */
const ROOMS_LOCK = "::rooms";
const withRoomsLock = (fn) => withBoardLock(ROOMS_LOCK, fn);

const isRealUser = (user) => Boolean(user && user.id);
const hasRole = (user, role) => Array.isArray(user?.roles) && user.roles.includes(role);
const isRoomAdmin = (user) => isRealUser(user) && hasRole(user, ROOM_ADMIN_ROLE);

/**
 * Memberships are stored and served with two roles, editor and viewer, but the
 * API also accepts the older word "member" for an editor: a client written
 * before viewers existed keeps working, and the first time such a row is
 * rewritten it comes back as "editor".
 */
const memberRole = (role) => (role === "member" ? "editor" : role);
const memberRoleKnown = (role) => typeof role === "string" && ROOM_ROLES.includes(role);

/**
 * What the caller is inside one room: "owner", "editor", "viewer" or null when
 * the room is none of their business. In AUTH_MODE=none nothing is enforced, so
 * such a caller is answered "owner" and every room call succeeds as before.
 * With a user system on, a request that carries no identity is a stranger who
 * owns nothing: the `everyone` room is open to it as an editor.
 *
 * A viewer may read everything in the room and write nothing. That is enforced
 * here rather than in each handler, so a new route that only asks `enterRoom`
 * cannot forget it.
 */
function roomRole(room, user) {
  if (!room) return null;
  if (AUTH_OFF) return "owner";
  if (!isRealUser(user)) return room.everyone ? "editor" : null;
  const member = room.members.find((entry) => entry.userId === user.id);
  if (member) return memberRole(member.role) || "editor";
  if (isRoomAdmin(user)) return "owner";
  return room.everyone ? "editor" : null;
}

/** Roles that may change something in the room: everything but a viewer. */
const canWriteRoom = (role) => role === "owner" || role === "editor";

/**
 * The role the API echoes. Legacy rooms stored "member", and older clients read
 * that string, so a stored member keeps its old name on the wire even though
 * everything internal treats it as an editor. Anything else is already new.
 */
function publicRoomRole(room, user) {
  const role = roomRole(room, user);
  if (role !== "editor") return role;
  if (!isRealUser(user)) return "member";
  const member = room.members.find((entry) => entry.userId === user.id);
  // only an old explicit member row keeps its old name; a signed-in person who
  // reaches the everyone room by default is an editor
  return member && member.role === "member" ? "member" : "editor";
}

const canSeeRoom = (room, user) => roomRole(room, user) !== null;

/**
 * Whether a board (or the room it sits in) is this caller's business. One
 * exception to plain room membership: a board whose room no longer exists would
 * otherwise vanish for everybody, so an admin keeps seeing it and can fix it.
 */
function canSeeBoardRoom(user, room) {
  if (AUTH_OFF) return true;
  // a board with no room can only be reached by an admin, signed in or not —
  // an identity-less caller never gets the orphan-board shortcut
  if (!room) return isRoomAdmin(user);
  return canSeeRoom(room, user);
}
const visibleRooms = (rooms, user) => rooms.filter((room) => canSeeRoom(room, user));

/** The implicit room of everybody: the first one flagged `everyone`. */
const defaultRoomOf = (rooms) => rooms.find((room) => room.everyone === true) || null;

/** The room a board sits in: its meta.roomId when that room still exists. */
function roomOfMeta(rooms, meta) {
  const wanted = String(meta?.roomId || "");
  if (ROOM_ID_RE.test(wanted)) {
    const room = rooms.find((entry) => entry.id === wanted);
    if (room) return room;
  }
  return defaultRoomOf(rooms);
}

/** Same for a group, which carries its room itself. */
function roomOfGroup(rooms, group) {
  const wanted = String(group?.roomId || "");
  if (ROOM_ID_RE.test(wanted)) {
    const room = rooms.find((entry) => entry.id === wanted);
    if (room) return room;
  }
  return defaultRoomOf(rooms);
}

/** ?room=<id> on the list routes: undefined (no filter), null (invalid) or an id. */
function roomQuery(req) {
  const raw = new URL(req.url, "http://localhost").searchParams.get("room");
  if (raw === null) return undefined;
  const value = raw.trim();
  if (!value) return undefined;
  return ROOM_ID_RE.test(value) ? value : null;
}

/**
 * The room a new board or group is filed in: `roomId` from the body when given
 * (and the caller must be in it — the id alone is never enough), otherwise the
 * default room. Answers `{ room }`, `{ room: null }` when there is no default
 * room at all, or `{ status, error }` for the caller to send.
 */
async function targetRoom(req, rooms, raw) {
  if (raw === undefined || raw === null || raw === "") {
    const room = defaultRoomOf(rooms);
    // the default room is a convenience, never somewhere to file work the
    // person filing it cannot see afterwards — that includes a caller with no
    // identity once a user system is on
    if (room && !canSeeRoom(room, req.user)) {
      return { status: 400, error: "roomId is required" };
    }
    return { room };
  }
  const wanted = typeof raw === "string" ? raw.trim() : "";
  if (!ROOM_ID_RE.test(wanted)) return { status: 400, error: "invalid room id" };
  const room = rooms.find((entry) => entry.id === wanted) || null;
  // "not a member" for an unknown id too: the answer never confirms a room exists
  if (!room || !canSeeRoom(room, req.user)) return { status: 403, error: "not a member of that room" };
  return { room };
}

/** One stored member, normalised; null when the record is unusable. */
function memberRecord(raw) {
  if (!raw || typeof raw !== "object") return null;
  if (typeof raw.userId !== "string") return null;
  const userId = [...raw.userId.trim()].slice(0, MEMBER_ID_MAX).join("");
  if (!userId) return null;
  // "member" is the pre-viewer word for an editor; everything unknown falls
  // back to the narrowest role that can still work, never to owner
  const role = memberRoleKnown(raw.role) ? memberRole(raw.role) : "editor";
  const record = { userId, role };
  const addedBy = actorRecord(raw.addedBy);
  if (addedBy) record.addedBy = addedBy;
  record.addedAt = typeof raw.addedAt === "string" && raw.addedAt ? raw.addedAt : new Date().toISOString();
  return record;
}

/** One stored room, normalised; null when the record is unusable. */
function roomRecord(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  if (!ROOM_ID_RE.test(id) || !name) return null;
  const now = new Date().toISOString();
  const seen = new Set();
  const members = [];
  for (const entry of Array.isArray(raw.members) ? raw.members : []) {
    const member = memberRecord(entry);
    if (!member || seen.has(member.userId)) continue;
    seen.add(member.userId);
    members.push(member);
  }
  const record = {
    id,
    name: [...name].slice(0, ROOM_NAME_MAX).join(""),
    color: ROOM_COLORS.includes(raw.color) ? raw.color : "violet",
    members,
    everyone: raw.everyone === true,
    createdAt: typeof raw.createdAt === "string" && raw.createdAt ? raw.createdAt : now,
    updatedAt: typeof raw.updatedAt === "string" && raw.updatedAt ? raw.updatedAt : now,
  };
  // absent on rooms that never met an identity: keep the key off
  const createdBy = actorRecord(raw.createdBy);
  const updatedBy = actorRecord(raw.updatedBy);
  if (createdBy) record.createdBy = createdBy;
  if (updatedBy) record.updatedBy = updatedBy;
  return record;
}

/** The room store; a missing or unreadable file reads as zero rooms. */
async function readRoomStore() {
  try {
    const { rooms, mtimeMs } = await dbStore.getRoomStore();
    return { version: ROOMS_VERSION, rooms: rooms.map(roomRecord).filter(Boolean), mtimeMs };
  } catch (error) {
    log("rooms could not be read:", error?.message);
    return { version: ROOMS_VERSION, rooms: [], mtimeMs: 0 };
  }
}

async function writeRoomStore(rooms) {
  await dbStore.putRoomStore(rooms);
}

const memberView = (member, person = null) => ({
  ...member,
  // a member row only stores the id; the dialog shows the name and email the
  // people directory has for that id (and falls back to the id when it has none)
  name: person?.name || null,
  email: person?.email || null,
});

/** One directory query for the whole member list, never one per row. */
async function membersView(members) {
  let people = [];
  try {
    people = await dbStore.usersByIds(members.map((member) => member.userId));
  } catch (error) {
    log("member directory lookup failed", error?.message);
  }
  const byId = new Map(people.map((person) => [person.id, person]));
  return members.map((member) => memberView(member, byId.get(member.userId)));
}

/**
 * Public shape of a room: what the caller may know about it right now. `role` is
 * the caller's own ("owner" for an admin who is not on the list), `memberCount`
 * counts explicit members only — the `everyone` room has no such list.
 */
function roomView(room, { role = null, boardCount = 0 } = {}) {
  return {
    id: room.id,
    name: room.name,
    color: room.color,
    everyone: room.everyone,
    role,
    memberCount: room.members.length,
    boardCount,
  };
}

/** `room_` + 8 hex chars, never colliding with an existing room. */
async function newRoomId(rooms) {
  const taken = new Set(rooms.map((room) => room.id));
  for (let i = 0; i < 500; i += 1) {
    const id = `room_${randomBytes(4).toString("hex")}`;
    if (!taken.has(id)) return id;
  }
  throw new Error("could not allocate a room id");
}

/** Validate the writable fields of a room body; `{ error }` means 400. */
function roomInput(body, { required = false } = {}) {
  const out = {};
  if ("name" in body) {
    if (typeof body.name !== "string") return { error: 'expected "name" to be a string' };
    const name = body.name.trim();
    if (!name) return { error: "name is required" };
    if ([...name].length > ROOM_NAME_MAX) return { error: `name is longer than ${ROOM_NAME_MAX} characters` };
    out.name = name;
  } else if (required) {
    return { error: 'expected "name" to be a string' };
  }
  if ("color" in body && body.color !== null && body.color !== undefined) {
    if (!ROOM_COLORS.includes(body.color)) return { error: `color must be one of ${ROOM_COLORS.join(", ")}` };
    out.color = body.color;
  }
  if ("everyone" in body && body.everyone !== null && body.everyone !== undefined) {
    if (typeof body.everyone !== "boolean") return { error: 'expected "everyone" to be a boolean' };
    out.everyone = body.everyone;
  }
  return out;
}

/** How many boards sit in each room — one disk scan for the whole list. */
async function roomBoardCounts(rooms) {
  const counts = new Map();
  for (const [id] of await listBoards()) {
    const room = roomOfMeta(rooms, await readMeta(id));
    if (room) counts.set(room.id, (counts.get(room.id) || 0) + 1);
  }
  return counts;
}

/** How many groups sit in each room. */
async function roomGroupCounts(rooms) {
  const counts = new Map();
  const { groups } = await readGroupStore();
  for (const group of groups) {
    const room = roomOfGroup(rooms, group);
    if (room) counts.set(room.id, (counts.get(room.id) || 0) + 1);
  }
  return counts;
}

/**
 * The gate every board route goes through. Answers `{ meta, room }` when the
 * caller may touch the board; otherwise writes the 404 itself and answers null —
 * a board in another room must not even prove that it exists.
 *
 * The room comes back with the board because deleting is the room owner's call
 * and needs the role the gate has just worked out.
 */
async function enterBoard(req, res, id) {
  if (!(await boardExists(id))) {
    fail(res, 404, `board not found: ${id}`);
    return null;
  }
  const meta = await readMeta(id);
  const { rooms } = await readRoomStore();
  const room = roomOfMeta(rooms, meta);
  if (!canSeeBoardRoom(req.user, room)) {
    fail(res, 404, `board not found: ${id}`); // another room's board never proves it exists
    return null;
  }
  return { meta, room };
}

/** Same question without a response, for the static and socket routes. */
async function canSeeBoard(user, id) {
  if (AUTH_OFF) return true;
  if (!(await boardExists(id))) return true; // nothing to protect; the route answers as before
  const { rooms } = await readRoomStore();
  return canSeeBoardRoom(user, roomOfMeta(rooms, await readMeta(id)));
}

const VIEWER_NOTICE = "viewers can read this room but not change it";

/**
 * The write half of the gate: may this caller change the thing the gate just
 * let them read? A viewer gets a flat 403 (they already know the board exists,
 * so nothing leaks), and so does an identity-less caller of an `everyone` room —
 * "everybody may read" is not "everybody may write".
 *
 * `access` is what enterBoard/enterGroup returned, so a route reads one room
 * once and never works the role out twice.
 */
function refuseWrite(res, req, access) {
  if (canWriteRoom(roomRole(access?.room, req.user))) return true;
  fail(res, 403, VIEWER_NOTICE);
  return false;
}


/* ----------------------------------------------------------------- catalogue
 * Phase B: the catalogue page shows one room. gallery/page.mjs is the template
 * (the same file gallery/build.mjs writes from), rendered here per request, so
 * the boards of a room the caller is not in never leave this process — not a
 * title, not a preview URL, not a count.
 *
 * GALLERY_PAGE names the template explicitly; otherwise it is looked for next to
 * GALLERY_BUILD, which is the one path the container already knows.
 */
const ROOM_COOKIE = "boards-room";
const PAGE_MODULE_PATH =
  (process.env.GALLERY_PAGE && resolve(process.env.GALLERY_PAGE)) ||
  (GALLERY_BUILD ? join(dirname(GALLERY_BUILD), "page.mjs") : fileURLToPath(new URL("../gallery/page.mjs", import.meta.url)));

let pageModule = null;
let pageModuleError = null;

/** The template, imported once; null when it is not on disk in this install. */
async function loadPageModule() {
  if (pageModule || pageModuleError) return pageModule;
  try {
    pageModule = await import(pathToFileURL(PAGE_MODULE_PATH).href);
  } catch (error) {
    pageModuleError = error;
    log(`catalogue template unavailable at ${PAGE_MODULE_PATH}: ${error?.message || error}`);
  }
  return pageModule;
}

/** One cookie by name, decoded; "" when it is not there or unreadable. */
function cookieFrom(req, name) {
  const raw = req?.headers?.cookie;
  if (typeof raw !== "string" || !raw) return "";
  for (const part of raw.split(";")) {
    const at = part.indexOf("=");
    if (at < 0) continue;
    if (part.slice(0, at).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(at + 1).trim());
    } catch {
      return "";
    }
  }
  return "";
}

/*
 * The build's manifest, cached by its own mtime: it is what the catalogue knows
 * about titles and preview sizes, and it is rewritten after every board write.
 */
let manifestCache = { key: "", value: null };

async function readCatalogueManifest() {
  const file = join(GALLERY_DIR, "manifest.json");
  let info;
  try {
    info = await stat(file);
  } catch {
    return null;
  }
  const key = `${info.mtimeMs}:${info.size}`;
  if (manifestCache.key === key) return manifestCache.value;
  try {
    const parsed = JSON.parse(await readFile(file, "utf8"));
    const boards = Array.isArray(parsed?.boards)
      ? parsed.boards.filter((board) => board && typeof board.slug === "string")
      : [];
    const value = {
      key,
      generatedAt: typeof parsed?.generatedAt === "string" ? parsed.generatedAt : "",
      boards,
      mtimeMs: info.mtimeMs,
    };
    manifestCache = { key, value };
    return value;
  } catch (error) {
    log("catalogue manifest is unreadable:", error?.message);
    manifestCache = { key: "", value: null };
    return null;
  }
}

/** The cache-busting stamp the card puts on its preview URL. */
async function sceneMtime(slug) {
  for (const file of [join(DATA_DIR, slug, "scene.excalidraw"), join(DATA_DIR, `${slug}.excalidraw`)]) {
    try {
      return Math.round((await stat(file)).mtimeMs);
    } catch {
      /* try the next layout */
    }
  }
  return 0;
}

/**
 * The manifest entries that belong to one room, in the order the build sorted
 * them. Room membership is read from each board's sidecar (not from the
 * manifest) so a board moved a second ago is already in its new room.
 */
/**
 * A card for a board the last build never saw: /api/boards writes a board and
 * only then does the build catch up (it may be off entirely), yet the page it is
 * about to be opened from must already list it. The picture, the preview size
 * and the bento weight are the build's job, so this card is deliberately plain.
 */
function plainCatalogueEntry(slug, meta, info, elements, roomId) {
  const title = typeof meta.title === "string" && meta.title.trim() ? meta.title : slug;
  const groupId = groupIdOf(meta);
  return {
    id: slug,
    slug,
    title,
    subtitle: typeof meta.subtitle === "string" ? meta.subtitle : "",
    tags: Array.isArray(meta.tags) ? meta.tags : [],
    groupId,
    groupIds: groupId ? [groupId] : [],
    elements: elements ?? 0,
    frames: 0,
    width: 0,
    height: 0,
    thumbWidth: 0,
    thumbHeight: 0,
    weight: "small",
    size: info.size,
    sizeLabel: formatBytes(info.size),
    updated: info.mtimeMs,
    updatedBy: null,
    thumb: false,
    mtime: Math.round(info.mtimeMs),
    roomId,
    type: boardTypeOf(meta),
  };
}

async function catalogueEntries(boards, rooms, room) {
  const picked = await Promise.all(
    boards.map(async (board, index) => {
      const meta = await readMeta(board.slug);
      const boardRoom = roomOfMeta(rooms, meta);
      if (!boardRoom || boardRoom.id !== room.id) return null;
      const entry = { ...board, roomId: boardRoom.id, type: boardTypeOf(meta) };
      if (typeof entry.mtime !== "number") entry.mtime = await sceneMtime(board.slug);
      return { index, entry };
    }),
  );
  const listed = picked.filter(Boolean).sort((a, b) => a.index - b.index).map((item) => item.entry);

  // boards written since the build ran: without these a freshly created board
  // would be missing from the page it is opened from
  const known = new Set(boards.map((board) => board.slug));
  const missing = (await listBoards()).filter(([id]) => !known.has(id));
  const extra = await Promise.all(
    missing.map(async ([id, path]) => {
      try {
        const meta = await readMeta(id);
        const boardRoom = roomOfMeta(rooms, meta);
        if (!boardRoom || boardRoom.id !== room.id) return null;
        const info = await stat(path);
        const elements = await countElements(id, path, info);
        return plainCatalogueEntry(id, meta, info, elements, boardRoom.id);
      } catch {
        return null; // an unreadable board is the API's problem, not the page's
      }
    }),
  );
  const entries = listed.concat(extra.filter(Boolean));
  const details = await dbStore.effectiveTagsForBoards(entries.map((entry) => entry.id));
  return entries.map((entry) => ({ ...entry, tagDetails: details[entry.id] || [] }));
}

const CATALOGUE_CACHE_LIMIT = 8;
const catalogueCache = new Map();

function cacheCatalogue(key, html) {
  catalogueCache.set(key, html);
  while (catalogueCache.size > CATALOGUE_CACHE_LIMIT) {
    const oldest = catalogueCache.keys().next().value;
    catalogueCache.delete(oldest);
  }
}

/** A signed-in caller who is in no room at all: nothing to show, and no leak. */
function noRoomsPage() {
  return `<!doctype html>
<html lang="th">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ยังไม่มีห้องที่คุณเข้าถึงได้</title>
<style>
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f8f9fa; color: #1e1e1e;
    font: 16px/1.6 "Noto Sans Thai", "IBM Plex Sans Thai", system-ui, sans-serif; }
  main { max-width: 34rem; padding: 2rem; }
  h1 { font-size: 1.35rem; margin: 0 0 0.75rem; }
  p { margin: 0 0 0.75rem; color: #495057; }
</style>
<main>
  <h1>ยังไม่มีห้องที่คุณเข้าถึงได้</h1>
  <p>บัญชีนี้ยังไม่ได้เป็นสมาชิกของห้องไหนเลย — ขอให้ผู้ดูแลระบบเพิ่มคุณเข้าห้องก่อน</p>
  <p>ถ้าเปิดกระดานจากลิงก์โดยตรง ยังทำได้ที่ <code>/b/&lt;id&gt;</code></p>
</main>
</html>
`;
}

/**
 * The board area of the catalogue, as HTML for this request. One render at a
 * time per distinct key; the same page is reused while the manifest, the rooms
 * and the caller's role stay put.
 */
async function renderCatalogue(req, res, { manifest = false } = {}) {
  const template = await loadPageModule();
  if (manifest) return renderManifest(req, res);
  if (!template || typeof template.renderPage !== "function") {
    return fail(res, 500, "catalogue template is missing");
  }
  const store = await readRoomStore();
  const { rooms } = store;
  const visible = visibleRooms(rooms, req.user);
  if (!visible.length) {
    return sendHtml(req, res, noRoomsPage(), { lastModified: store.mtimeMs });
  }
  const asked = roomQuery(req);
  const remembered = cookieFrom(req, ROOM_COOKIE);
  const room =
    (typeof asked === "string" && visible.find((entry) => entry.id === asked)) ||
    visible.find((entry) => entry.id === remembered) ||
    defaultRoomOf(visible) ||
    visible[0];
  const counts = await roomBoardCounts(rooms);
  // The tag names and colours the room currently has, so the first paint can
  // label a card's chips and open the manager without waiting for a request.
  // The group names travel too: an inherited chip's tooltip reads "มาจากกลุ่ม
  // <name>" before /api/groups has answered.
  const roomGroups = (await readGroupStore()).groups.filter(
    (group) => roomOfGroup(rooms, group)?.id === room.id,
  );
  // one role read for the whole page: the client hides what this forbids, and
  // the server refuses it again if the page is out of date
  const role = roomRole(room, req.user);
  const catalogue = {
    rooms: visible.map((entry) =>
      roomView(entry, { role: publicRoomRole(entry, req.user), boardCount: counts.get(entry.id) || 0 }),
    ),
    roomId: room.id,
    tags: await dbStore.listTags(room.id),
    groupNames: Object.fromEntries(roomGroups.map((group) => [group.id, group.name])),
    // a viewer reads the page: no tag editing, no room management, no card menu
    canEditTags: canWriteRoom(role),
    canWrite: canWriteRoom(role),
    role,
    // searching people needs a user system and a server that has one to search
    canSearchUsers: !AUTH_OFF,
    // the "no user system" wording and the room-management controls belong to
    // AUTH_MODE=none, not to every caller without an identity
    noneMode: AUTH_OFF,
    canManage: role === "owner",
    me: isRealUser(req.user) ? { id: req.user.id, name: req.user.name || req.user.id } : null,
    // the header's sign-in/sign-out control, and the client's 401 bounce; only
    // oidc mode has either, and a signed-out visitor only sees a link when the
    // gate is off (with AUTH_REQUIRED on this page is a 401 before it renders)
    authMode: identity.mode === "oidc" ? "oidc" : null,
    loginHref:
      identity.mode === "oidc" && !isRealUser(req.user) && !identity.required && identity.loginUrl
        ? `${identity.loginUrl}?${new URLSearchParams({ returnTo: pathOf(req) })}`
        : null,
  };
  const built = await readCatalogueManifest();
  // The page changes when the build or the room store does; a board title only
  // changes after its write schedules the rebuild, and the ETag hashes the
  // rendered bytes anyway, so this is a floor for Last-Modified, not the key.
  const lastModified = Math.max(store.mtimeMs, built ? built.mtimeMs : 0);
  const key = `${built ? built.key : "none"}|${JSON.stringify(catalogue)}`;
  const headers = {
    // the next visit should land in the room this one ended up in
    ...(remembered === room.id
      ? {}
      : { "Set-Cookie": `${ROOM_COOKIE}=${encodeURIComponent(room.id)}; Path=/; Max-Age=31536000; SameSite=Lax` }),
  };
  const cached = catalogueCache.get(key);
  if (cached) return sendHtml(req, res, cached, { headers, lastModified });
  const entries = built ? await catalogueEntries(built.boards, rooms, room) : [];
  const html = template.renderPage(entries, built ? built.generatedAt : "", catalogue);
  cacheCatalogue(key, html);
  return sendHtml(req, res, html, { headers, lastModified });
}

/** `/gallery/manifest.json`: the same room's boards, never the whole library. */
async function renderManifest(req, res) {
  const built = await readCatalogueManifest();
  if (!built) return fail(res, 404, "manifest not found");
  const { rooms } = await readRoomStore();
  const visible = visibleRooms(rooms, req.user);
  const asked = roomQuery(req);
  const room =
    (typeof asked === "string" && visible.find((entry) => entry.id === asked)) ||
    defaultRoomOf(visible) ||
    visible[0];
  const entries = room ? await catalogueEntries(built.boards, rooms, room) : [];
  return send(res, 200, `${JSON.stringify({ generatedAt: built.generatedAt, roomId: room ? room.id : null, boards: entries })}\n`, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    Vary: ["Cookie", IDENTITY_VARY].filter(Boolean).join(", "),
  });
}

/**
 * A rendered page: the same wire negotiation as serveFile (brotli/gzip by
 * Accept-Encoding), a validator over the exact rendered bytes, and 304 when the
 * caller already holds them. The page differs per viewer, so it is `private`
 * and `no-cache` — a shared proxy may store it only to revalidate, never to
 * answer another person with it.
 */
async function sendHtml(req, res, html, { headers = {}, lastModified = 0 } = {}) {
  const body = Buffer.from(html, "utf8");
  const stamp = Math.round(lastModified).toString(36);
  const digest = createHash("sha256").update(body).digest("hex").slice(0, 20);
  const etag = `W/"${stamp}-${digest}"`;
  const out = {
    "Content-Type": "text/html; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, no-cache",
    ETag: etag,
    "Last-Modified": new Date(lastModified).toUTCString(),
    Vary: ["Cookie", IDENTITY_VARY, "Accept-Encoding"].filter(Boolean).join(", "),
    ...headers,
  };
  if (matchesEtag(req?.headers?.["if-none-match"], etag)) {
    res.writeHead(304, out);
    res.end();
    return;
  }
  const encoding = body.length >= COMPRESS_MIN ? preferredEncoding(req) : null;
  if (encoding) {
    const wire = await compressBody(encoding, body, body.length);
    out["Content-Encoding"] = encoding;
    out["Content-Length"] = wire.length;
    res.writeHead(200, out);
    res.end(req.method === "HEAD" ? undefined : wire);
    return;
  }
  out["Content-Length"] = body.length;
  res.writeHead(200, out);
  res.end(req.method === "HEAD" ? undefined : body);
}

/** One room by id, or null with the answer already written (404 hidden, 403 seen). */
async function enterRoom(req, res, id, { write = false } = {}) {
  const store = await readRoomStore();
  const room = store.rooms.find((entry) => entry.id === id) || null;
  const role = roomRole(room, req.user);
  if (!role) {
    fail(res, 404, `room not found: ${id}`); // not even visible to this caller
    return null;
  }
  if (write && role !== "owner") {
    fail(res, 403, "only a room owner can change this room");
    return null;
  }
  return { room, role, store };
}
async function apiRoomsList(res, req) {
  const { rooms } = await readRoomStore();
  const counts = await roomBoardCounts(rooms);
  json(res, 200, {
    rooms: visibleRooms(rooms, req.user).map((room) =>
      roomView(room, { role: publicRoomRole(room, req.user), boardCount: counts.get(room.id) || 0 }),
    ),
  });
}

async function apiRoomCreate(res, req) {
  const body = await readJsonObject(req, res);
  if (!body) return;
  const wanted = roomInput(body, { required: true });
  if (wanted.error) return fail(res, 400, wanted.error);

  const actor = isRealUser(req.user) ? actorRecord(req.user) : null;
  const now = new Date().toISOString();
  const outcome = await withRoomsLock(async () => {
    const { rooms } = await readRoomStore();
    const clash = rooms.find((entry) => entry.name.trim().toLowerCase() === wanted.name.toLowerCase());
    if (clash) return { clash: clash.id };
    const room = {
      id: await newRoomId(rooms),
      name: wanted.name,
      color: wanted.color || "violet",
      members: [],
      everyone: !isRealUser(req.user), // no identities here: everybody is a member
      createdAt: now,
      updatedAt: now,
    };
    if (actor) {
      room.createdBy = actor;
      room.updatedBy = actor;
      // the creator owns what they created, so somebody can always manage it
      room.members.push({ userId: req.user.id, role: "owner", addedBy: actor, addedAt: now });
    }
    rooms.push(room);
    await writeRoomStore(rooms);
    return room;
  });

  if (outcome.clash) return fail(res, 409, "another room already has that name");
  log("room created", outcome.id, outcome.name);
  scheduleGalleryRebuild();
  json(res, 201, { room: roomView(outcome, { role: publicRoomRole(outcome, req.user) }) });
}

async function apiRoomPatch(res, req, id) {
  // permission first: a caller who may not rename a room is told that, never
  // handed a 400 about the body they were not allowed to send
  const access = await enterRoom(req, res, id, { write: true });
  if (!access) return;
  const body = await readJsonObject(req, res);
  if (!body) return;
  const wanted = roomInput(body);
  if (wanted.error) return fail(res, 400, wanted.error);
  if (Object.keys(wanted).length === 0) return fail(res, 400, "nothing to change");

  const actor = isRealUser(req.user) ? actorRecord(req.user) : null;
  const outcome = await withRoomsLock(async () => {
    const { rooms } = await readRoomStore();
    const room = rooms.find((entry) => entry.id === id);
    if (!room) return { missing: true };
    if (typeof wanted.name === "string" && wanted.name !== room.name) {
      const clash = rooms.find((entry) => entry.id !== id && entry.name.trim().toLowerCase() === wanted.name.toLowerCase());
      if (clash) return { clash: clash.id };
    }
    if (typeof wanted.name === "string") room.name = wanted.name;
    if (typeof wanted.color === "string") room.color = wanted.color;
    if (typeof wanted.everyone === "boolean") room.everyone = wanted.everyone;
    room.updatedAt = new Date().toISOString();
    if (actor) room.updatedBy = actor;
    await writeRoomStore(rooms);
    return { room };
  });

  if (outcome.missing) return fail(res, 404, `room not found: ${id}`);
  if (outcome.clash) return fail(res, 409, "another room already has that name");
  log("room updated", id);
  // the room is still there, so the boards of it re-read their room and role
  await syncRoomSockets(id);
  scheduleGalleryRebuild();
  json(res, 200, { room: roomView(outcome.room, { role: publicRoomRole(outcome.room, req.user) }) });
}

async function apiRoomDelete(res, req, id) {
  const access = await enterRoom(req, res, id, { write: true });
  if (!access) return;

  // counts and delete are one transaction: a board cannot be filed here
  // between "is it empty" and "remove it"
  const outcome = await dbStore.transaction(() =>
    withRoomsLock(async () => {
      const { rooms } = await readRoomStore();
      const index = rooms.findIndex((entry) => entry.id === id);
      if (index < 0) return { missing: true };
      const boards = (await roomBoardCounts(rooms)).get(id) || 0;
      const groups = (await roomGroupCounts(rooms)).get(id) || 0;
      // an empty room is the only one that can go: its boards would have nowhere
      // to live, and their files would become unreachable rather than deleted
      if (boards || groups) return { boards, groups };
      rooms.splice(index, 1);
      await writeRoomStore(rooms);
      return { empty: true };
    }),
  );

  if (outcome.missing) return fail(res, 404, `room not found: ${id}`);
  if (outcome.boards || outcome.groups) {
    return fail(res, 409, `room is not empty (${outcome.boards} board(s), ${outcome.groups} group(s))`);
  }
  log("room deleted", id);
  scheduleGalleryRebuild();
  json(res, 200, { deleted: id });
}

async function apiRoomMembers(res, req, id) {
  const access = await enterRoom(req, res, id);
  if (!access) return;
  const { room } = access;
  json(res, 200, {
    room: roomView(room, { role: publicRoomRole(room, req.user) }),
    members: await membersView(room.members),
  });
}

async function apiRoomMemberAdd(res, req, id) {
  const access = await enterRoom(req, res, id, { write: true });
  if (!access) return;
  const body = await readJsonObject(req, res);
  if (!body) return;
  if (typeof body.userId !== "string") return fail(res, 400, 'expected "userId" to be a string');
  const userId = [...body.userId.trim()].slice(0, MEMBER_ID_MAX).join("");
  if (!userId) return fail(res, 400, "userId is required");
  // "member" is the pre-viewer word for an editor and stays accepted
  const wanted = body.role === undefined || body.role === null ? "editor" : body.role;
  if (!memberRoleKnown(wanted)) return fail(res, 400, `role must be one of ${ROOM_ROLES.join(", ")}`);
  const role = memberRole(wanted);

  const actor = isRealUser(req.user) ? actorRecord(req.user) : null;
  const outcome = await withRoomsLock(async () => {
    const { rooms } = await readRoomStore();
    const room = rooms.find((entry) => entry.id === id);
    if (!room) return { missing: true };
    if (room.members.some((entry) => entry.userId === userId)) return { present: true };
    const member = { userId, role };
    if (actor) member.addedBy = actor;
    member.addedAt = new Date().toISOString();
    room.members.push(member);
    room.updatedAt = member.addedAt;
    if (actor) room.updatedBy = actor;
    await writeRoomStore(rooms);
    return { member };
  });

  if (outcome.missing) return fail(res, 404, `room not found: ${id}`);
  if (outcome.present) return fail(res, 409, `${userId} is already a member of this room`);
  log("room member added", id, userId);
  await syncUserRoomSockets(id, userId);
  json(res, 201, { member: (await membersView([outcome.member]))[0] });
}

/** The one invariant member edits must not break: a room keeps at least one owner. */
const lastOwner = (members, userId) =>
  members.filter((entry) => entry.role === "owner").length === 1 &&
  members.some((entry) => entry.userId === userId && entry.role === "owner");

async function apiRoomMemberPatch(res, req, id, userId) {
  const access = await enterRoom(req, res, id, { write: true });
  if (!access) return;
  const body = await readJsonObject(req, res);
  if (!body) return;
  if (!memberRoleKnown(body.role)) return fail(res, 400, `role must be one of ${ROOM_ROLES.join(", ")}`);
  const wanted = memberRole(body.role);

  const actor = isRealUser(req.user) ? actorRecord(req.user) : null;
  const outcome = await withRoomsLock(async () => {
    const { rooms } = await readRoomStore();
    const room = rooms.find((entry) => entry.id === id);
    if (!room) return { missing: true };
    const member = room.members.find((entry) => entry.userId === userId);
    if (!member) return { absent: true };
    // a demotion is any role that is not owner; the room must keep one
    if (wanted !== "owner" && lastOwner(room.members, userId)) return { orphan: true };
    member.role = wanted;
    room.updatedAt = new Date().toISOString();
    if (actor) room.updatedBy = actor;
    await writeRoomStore(rooms);
    return { member };
  });

  if (outcome.missing) return fail(res, 404, `room not found: ${id}`);
  if (outcome.absent) return fail(res, 404, `${userId} is not a member of this room`);
  if (outcome.orphan) return fail(res, 409, "a room needs at least one owner");
  log("room member updated", id, userId, wanted);
  // the member's open boards follow the new role right away
  await syncUserRoomSockets(id, userId);
  json(res, 200, { member: (await membersView([outcome.member]))[0] });
}

async function apiRoomMemberRemove(res, req, id, userId) {
  const store = await readRoomStore();
  const room = store.rooms.find((entry) => entry.id === id) || null;
  const role = roomRole(room, req.user);
  if (!role) return fail(res, 404, `room not found: ${id}`);
  // leaving is every member's right; removing somebody else is an owner's
  const self = isRealUser(req.user) && req.user.id === userId;
  if (!self && role !== "owner") return fail(res, 403, "only a room owner can remove another member");

  const outcome = await withRoomsLock(async () => {
    const { rooms } = await readRoomStore();
    const target = rooms.find((entry) => entry.id === id);
    if (!target) return { missing: true };
    const index = target.members.findIndex((entry) => entry.userId === userId);
    if (index < 0) return { absent: true };
    if (lastOwner(target.members, userId)) return { orphan: true };
    target.members.splice(index, 1);
    target.updatedAt = new Date().toISOString();
    await writeRoomStore(rooms);
    return { removed: true };
  });

  if (outcome.missing) return fail(res, 404, `room not found: ${id}`);
  if (outcome.absent) return fail(res, 404, `${userId} is not a member of this room`);
  if (outcome.orphan) return fail(res, 409, "a room needs at least one owner");
  log("room member removed", id, userId);
  // a removed member's sockets stop making the room's boards their business
  await syncUserRoomSockets(id, userId);
  json(res, 200, { removed: userId });
}

/**
 * One-time boot migration. With no .rooms.json, create the default room "ทั่วไป"
 * (open to every signed-in user) and file every existing board and group in it.
 * The file is the marker, so a second boot does nothing, and a deployment that
 * already has rooms never grows a second default one.
 */
async function migrateRooms() {
  // The import creates the default room; this stays as the guard for a database
  // that somehow has boards but no room at all.
  if ((await readRoomStore()).rooms.length) return;
  const summary = await dbStore.transaction(() =>
    withRoomsLock(async () => {
      const { rooms: existing } = await readRoomStore();
      if (existing.length) return null; // another boot got there first
      const now = new Date().toISOString();
      const room = {
        id: `room_${randomBytes(4).toString("hex")}`,
        name: ROOM_DEFAULT_NAME,
        color: "violet",
        members: [],
        everyone: true,
        createdAt: now,
        updatedAt: now,
      };
      let boards = 0;
      for (const [id] of await listBoards()) {
        try {
          // metadata-only: the flat scene moves on the board's first save, so a
          // boot never rewrites scene files (and a save can still tell it is
          // the first write over a pre-folder board)
          const meta = await readMeta(id);
          if (ROOM_ID_RE.test(String(meta.roomId || ""))) continue; // filed by hand already
          await writeMeta(id, { ...meta, roomId: room.id });
          boards += 1;
        } catch (error) {
          log("rooms migration: could not file board", id, error?.message);
        }
      }
      let groups = 0;
      const groupStore = await readGroupStore();
      for (const group of groupStore.groups) {
        if (ROOM_ID_RE.test(String(group.roomId || ""))) continue;
        group.roomId = room.id;
        groups += 1;
      }
      if (groups) await writeGroupStore(groupStore.groups);
      await writeRoomStore([room]);
      return { room, boards, groups };
    }),
  );
  if (!summary) return;
  log(
    `rooms: default room ${summary.room.id} "${ROOM_DEFAULT_NAME}" — ${summary.boards} board(s), ${summary.groups} group(s)`,
  );
}

/**
 * One-time boot migration. The many-to-many release let a board sit in several
 * groups at once; a board holds one group now. Every sidecar still written in
 * the old shape (`groupIds`: [...]) is rewritten with the one group it keeps —
 * its first entry that still exists — and with the `groupId` field alone. A
 * board whose stored ids all vanished keeps no group, so it falls back to
 * "ไม่มีกลุ่ม" instead of dangling.
 * Written sidecars no longer match, so a second boot does nothing, and only a
 * boot that actually trimmed something logs.
 */
async function migrateBoardGroups() {
  const trimmed = await dbStore.transaction(async () => {
    const live = await liveGroupIds();
    let count = 0;
    for (const [id] of await listBoards()) {
      try {
        const meta = await readMeta(id);
        const own = groupIdOf(meta, live);
        // already the one-group shape with the one group it resolves to
        if (!Object.hasOwn(meta, "groupIds") && (own ? meta.groupId === own : !Object.hasOwn(meta, "groupId"))) {
          continue;
        }
        const next = { ...meta };
        delete next.groupIds;
        if (own) next.groupId = own;
        else delete next.groupId;
        await writeMeta(id, next);
        count += 1;
      } catch (error) {
        log("group migration: could not trim board", id, error?.message);
      }
    }
    return count;
  });
  if (trimmed) log(`groups: one group per board — trimmed ${trimmed} board(s)`);
}

/**
 * One-time boot migration. Categories belong to one room, but a group written
 * before rooms (or hand-added without a roomId, or pointing at a room that has
 * since been deleted) is global: every room reads it as the default room's, and
 * a board in another room that still names it renders without a category.
 *
 * This files each such group in the room whose boards use it. When boards in
 * several rooms share one global group, the group stays in the first room (the
 * default room when it is one of them) and every other room gets its own copy
 * with the same name and colour, so renaming or deleting one never touches the
 * others; those boards move to the copy. A room that already has a group with
 * that name reuses it instead of growing a duplicate name.
 *
 * The result is idempotent: once every group carries a live roomId there is
 * nothing to do and nothing is written (a second boot leaves the files alone).
 * A backup of `.groups.json` plus `.room-categories-migration.json` — the prior
 * group list and each board's previous groupId — makes the change reversible.
 */
// Boards saved before rooms existed carry no roomId. migrateRooms files them
// when it creates the first room; this covers a deployment whose .rooms.json
// was already written by hand or restored from a backup. Only a truly absent
// room counts: a board naming a deleted room stays an admin-only orphan.

async function migrateRoomlessBoards() {
  return dbStore.transaction(async () => {
    const { rooms } = await readRoomStore();
    if (!rooms.length) return null;
    const home = defaultRoomOf(rooms) || rooms[0];
    const filed = [];
    for (const [id] of await listBoards()) {
      let meta;
      try {
        meta = await readMeta(id);
      } catch {
        continue;
      }
      if (String(meta.roomId || "").trim()) continue;
      filed.push({ id, roomId: home.id });
    }
    if (!filed.length) return null;
    for (const item of filed) {
      const meta = await readMeta(item.id);
      if (String(meta.roomId || "").trim()) continue;
      await writeMeta(item.id, { ...meta, roomId: item.roomId });
    }
    log(`rooms: ${filed.length} roomless board(s) filed into room ${home.id}`);
    return { filed: filed.length, roomId: home.id };
  });
}

async function migrateRoomCategories() {
  const roomsNow = (await readRoomStore()).rooms;
  if (!roomsNow.length) return null; // no rooms yet: nothing to scope
  const store = await readGroupStore();
  if (!store.groups.length) return null;
  const roomIds = new Set(roomsNow.map((room) => room.id));
  const pending = store.groups.filter((group) => !roomIds.has(String(group.roomId || "")));
  if (!pending.length) return null;

  return dbStore.transaction(() =>
    withGroupsLock(async () => {
    const rooms = (await readRoomStore()).rooms;
    if (!rooms.length) return null;
    const live = new Set(rooms.map((room) => room.id));
    const groups = (await readGroupStore()).groups;
    const todo = groups.filter((group) => !live.has(String(group.roomId || "")));
    if (!todo.length) return null; // another boot got there first
    const defaultRoom = defaultRoomOf(rooms);
    const fallbackId = defaultRoom ? defaultRoom.id : rooms[0].id;
    const order = new Map(rooms.map((room, at) => [room.id, at]));
    const byOrder = (a, b) => (order.get(a) ?? 1e9) - (order.get(b) ?? 1e9);

    // Which boards still name each global group, and which room each is in.
    const used = new Map();
    for (const [id] of await listBoards()) {
      let meta;
      try {
        meta = await readMeta(id);
      } catch {
        continue;
      }
      const groupId = groupIdOf(meta);
      if (!groupId || !todo.some((group) => group.id === groupId)) continue;
      const room = roomOfMeta(rooms, meta);
      if (!room) continue;
      const list = used.get(groupId) || [];
      list.push({ id, roomId: room.id });
      used.set(groupId, list);
    }

    const now = new Date().toISOString();
    const added = [];
    const plan = [];
    for (const group of todo) {
      const links = used.get(group.id) || [];
      const roomsInUse = [...new Set(links.map((link) => link.roomId))].sort(byOrder);
      const homeId = roomsInUse.includes(fallbackId) ? fallbackId : roomsInUse[0] || fallbackId;
      const extras = [];
      for (const roomId of roomsInUse) {
        if (roomId === homeId) continue;
        const taken = groups.concat(added).find(
          (entry) => String(entry.roomId || "") === roomId && sameGroupName(entry.name, group.name),
        );
        let target = taken;
        if (!target) {
          target = {
            ...group,
            id: await newGroupId(groups.concat(added)),
            roomId,
            createdAt: now,
            updatedAt: now,
          };
          added.push(target);
        }
        extras.push({
          group: target,
          boards: links.filter((link) => link.roomId === roomId).map((link) => link.id),
        });
      }
      plan.push({ group, homeId, extras });
    }

    // copies first (a crash here leaves the old groups global, so a rerun plans
    // the same thing and reuses the copies already written)
    if (added.length) await writeGroupStore(groups.concat(added));

    let moved = 0;
    for (const item of plan) {
      for (const extra of item.extras) {
        for (const id of extra.boards) {
          const meta = await readMeta(id);
          if (groupIdOf(meta) !== item.group.id) continue; // already moved by a rerun
          await writeMeta(id, { ...meta, groupId: extra.group.id });
          moved += 1;
        }
      }
    }

    // the old groups now say which room they live in; writing last keeps a
    // rerun after a crash planning against the same still-global groups
    for (const item of plan) {
      item.group.roomId = item.homeId;
      item.group.updatedAt = now;
    }
    await writeGroupStore(groups.concat(added));

    if (moved || added.length) {
      log(
        `rooms: categories — ${plan.length} group(s) scoped, ${added.length} copy/copies into other rooms, ${moved} board(s) re-filed`,
      );
    }
    return { scoped: plan.length, added: added.length, moved };
    }),
  );
}

/* ---------------------------------------------------------- catalogue sync */

/**
 * Rewrite the catalogue (index.html + manifest.json) shortly after a board
 * changes, so the home page never lists a board that is gone or misses a new
 * one. The container sets GALLERY_BUILD=/srv/tools/build.mjs; without it
 * (plain `node server.mjs` in development) the host runs gallery/build.mjs.
 *
 * Debounced and fire-and-forget: a burst of keystroke saves costs one rebuild,
 * and a failure only logs — saving a board never fails because of the catalog.
 */
let galleryTimer = null;
let galleryRunning = false;
const GALLERY_BUILD_AVAILABLE = Boolean(GALLERY_BUILD) && existsSync(GALLERY_BUILD);

function scheduleGalleryRebuild() {
  if (!GALLERY_BUILD_AVAILABLE) return;
  if (galleryTimer) clearTimeout(galleryTimer);
  galleryTimer = setTimeout(() => {
    galleryTimer = null;
    if (galleryRunning) return scheduleGalleryRebuild(); // one at a time
    galleryRunning = true;
    const child = spawn(process.execPath, [GALLERY_BUILD, "--no-render"], {
      env: { ...process.env, SCENES_DIR: DATA_DIR, SITE_DIR: GALLERY_DIR },
      stdio: "ignore",
    });
    child.on("error", (err) => {
      galleryRunning = false;
      log("catalogue rebuild failed:", err.message);
    });
    child.on("exit", (code) => {
      galleryRunning = false;
      if (code !== 0) log("catalogue rebuild exited with", code);
    });
  }, 1200);
  galleryTimer.unref?.();
}

/* ---------------------------------------------------------------- search */

/*
 * A search that crosses rooms: the existing search box filters the one room
 * rendered on the page, while this one answers "where is that board, in any
 * room I can read?".
 *
 * Visibility is not re-derived here. The caller's own rooms are computed with
 * the room list's predicate (`visibleRooms`, which is `roomRole` per room), and
 * every board is filed the same way the catalogue files it: `roomOfMeta`
 * against that visible set — a board whose room is not in it is simply not a
 * candidate, exactly like a row of `/api/boards`. Rooms that 404 (somebody
 * else's private room) therefore never contribute an id, a name or a title.
 *
 * The text match runs here rather than in SQL: SQLite's LIKE folds ASCII only
 * and treats `%`/`_` as wildcards, and both are wrong for a board title.
 */
const SEARCH_QUERY_MAX = 64;
const SEARCH_RESULT_LIMIT = 50;

/**
 * Case folding that keeps Thai intact and folds A–Z: an upper form that is
 * still one character is used, everything else is lowered per character (the
 * same rule the people directory search follows).
 */
const foldSearch = (value) =>
  String(value == null ? "" : value)
    .replace(/[a-z]/g, (ch) => ch.toUpperCase())
    .toLowerCase();

/** Where in `text` the needle sits, case folded, or -1. */
function indexFolded(text, foldedNeedle) {
  if (!foldedNeedle) return -1;
  const folded = foldSearch(text);
  const at = folded.indexOf(foldedNeedle);
  // folding is per character, so the folded index is also an index into text
  return at;
}

/**
 * A board's match, or null. Best match first: the title beats the group name,
 * which beats a tag. Inside a field an exact title outranks a prefix, which
 * outranks a match in the middle.
 */
function boardMatch(board, foldedNeedle) {
  const title = board.title;
  const titleAt = indexFolded(title, foldedNeedle);
  if (titleAt >= 0) {
    const foldedTitle = foldSearch(title);
    const score = foldedTitle === foldedNeedle ? 300 : titleAt === 0 ? 200 : 100;
    return { score, field: "title", at: titleAt };
  }
  const groupAt = board.groupName ? indexFolded(board.groupName, foldedNeedle) : -1;
  if (groupAt >= 0) return { score: 40, field: "group", at: groupAt };
  for (const tag of board.tags) {
    const tagAt = indexFolded(tag.name, foldedNeedle);
    if (tagAt >= 0) return { score: 20, field: "tag", at: tagAt };
  }
  return null;
}

async function apiSearch(res, req, url) {
  const q = String(url.searchParams.get("q") || "").trim();
  // over the cap: a client bug, and writing a 400 keeps the client honest
  if ([...q].length > SEARCH_QUERY_MAX) {
    return fail(res, 400, `search text must be at most ${SEARCH_QUERY_MAX} characters`);
  }
  const foldedNeedle = foldSearch(q);
  if (!foldedNeedle) return json(res, 200, { q, boards: [], total: 0, limit: SEARCH_RESULT_LIMIT });

  const { rooms } = await readRoomStore();
  // a board in a room that is gone reads as a board of the default room, the
  // same way the room list files it (roomOfMeta below), so nothing is stray
  const visible = visibleRooms(rooms, req.user);
  const roomNames = new Map(visible.map((room) => [room.id, room.name]));

  // the one read predicate of the room list: a board of a room the caller
  // cannot see is not a candidate at all
  const live = await liveGroupIds();
  const { groups } = await readGroupStore();
  const groupNames = new Map(groups.map((group) => [group.id, group.name]));
  const candidates = [];
  for (const [id, path] of await listBoards()) {
    try {
      const meta = await readMeta(id);
      const room = roomOfMeta(rooms, meta);
      if (!canSeeBoardRoom(req.user, room)) continue;
      if (!room || !roomNames.has(room.id)) continue;
      // roomOfMeta answers the default room for a deleted room id; only a
      // board whose stored room is exactly this one may claim its name
      if (meta?.roomId && String(meta.roomId) !== room.id) continue;
      // drawDB keeps its document next to the placeholder scene; its mtime is
      // what the catalogue sorts by, so it is what this ranks by too
      let file = path;
      if (boardTypeOf(meta) === BOARD_TYPE_DRAWDB) {
        const diagram = join(boardDir(id), "drawdb.json");
        if (await fileExists(diagram)) file = diagram;
      }
      let updated = 0;
      try {
        updated = (await stat(file)).mtimeMs;
      } catch {
        /* racing delete: the row is still listed, without a date */
      }
      candidates.push({
        id,
        title: meta?.title ? String(meta.title) : id,
        type: boardTypeOf(meta),
        roomId: room.id,
        roomName: roomNames.get(room.id),
        groupId: groupIdOf(meta, live),
        groupName: "",
        tags: [],
        updated,
      });
    } catch {
      /* racing delete */
    }
  }
  if (!candidates.length) return json(res, 200, { q, boards: [], total: 0, limit: SEARCH_RESULT_LIMIT });

  // the tags that hold on each board: its own plus the ones inherited from its
  // group, which is what the catalogue card shows and the reader would type
  const tagDetails = await dbStore.effectiveTagsForBoards(candidates.map((board) => board.id));
  for (const board of candidates) {
    if (board.groupId) board.groupName = groupNames.get(board.groupId) || "";
    board.tags = (tagDetails[board.id] || []).map((tag) => ({
      id: tag.id,
      name: tag.name,
      color: tag.color,
      source: tag.source === "group" ? "group" : "board",
    }));
  }

  const matched = [];
  for (const board of candidates) {
    const match = boardMatch(board, foldedNeedle);
    if (match) matched.push({ board, match });
  }
  matched.sort(
    (a, b) =>
      b.match.score - a.match.score ||
      b.board.updated - a.board.updated ||
      (a.board.title < b.board.title ? -1 : a.board.title > b.board.title ? 1 : 0) ||
      (a.board.id < b.board.id ? -1 : a.board.id > b.board.id ? 1 : 0),
  );
  const foldedQ = foldSearch(q);
  const boards = matched.slice(0, SEARCH_RESULT_LIMIT).map(({ board, match }) => ({
    id: board.id,
    title: board.title,
    type: board.type,
    roomId: board.roomId,
    roomName: board.roomName,
    groupId: board.groupId,
    groupName: board.groupName,
    tags: board.tags,
    updatedAt: board.updated ? new Date(board.updated).toISOString() : null,
    // where the question actually landed, so the panel marks the same letters
    // the ranking used instead of guessing from the title
    match: { field: match.field, at: match.at ?? 0, length: foldedQ.length, text: foldedQ },
  }));
  json(res, 200, { q, boards, total: matched.length, limit: SEARCH_RESULT_LIMIT });
}

/* --------------------------------------------------------------------- api */

/** Every board in DATA_DIR — folder layout first, never-migrated flat boards after. */
async function listBoards() {
  let names;
  try {
    names = await readdir(DATA_DIR);
  } catch {
    return [];
  }
  const found = new Map(); // id -> absolute scene file
  for (const name of names) {
    if (name.startsWith(".") || !ID_RE.test(name)) continue;
    const dir = join(DATA_DIR, name);
    if (!(await dirExists(dir))) continue;
    const scene = join(dir, "scene.excalidraw");
    if (await fileExists(scene)) found.set(name, scene);
  }
  for (const name of names) {
    if (name.startsWith(".") || !SCENE_RE.test(name)) continue;
    const id = name.replace(SCENE_RE, "");
    if (found.has(id) || !ID_RE.test(id)) continue;
    const file = join(DATA_DIR, name);
    if (await fileExists(file)) found.set(id, file);
  }
  return [...found.entries()];
}

/*
 * The catalogue's per-card element count. Parsing every scene on every
 * /api/boards costs ~1ms per board and grows with the library, yet a scene only
 * changes when its file changes — so the count is cached against its mtime.
 */
const countCache = new Map(); // id -> { mtimeMs, elements }

async function countElements(id, path, info) {
  const cached = countCache.get(id);
  if (cached && cached.mtimeMs === info.mtimeMs) return cached.elements;
  let elements = null;
  try {
    const scene = JSON.parse(await readFile(path, "utf8"));
    elements = Array.isArray(scene.elements) ? scene.elements.filter((e) => !e.isDeleted).length : null;
  } catch {
    /* unreadable scene: still list it */
  }
  countCache.set(id, { mtimeMs: info.mtimeMs, elements });
  return elements;
}

async function apiList(res, req) {
  const boards = [];
  const live = await liveGroupIds();
  const { rooms } = await readRoomStore();
  const only = roomQuery(req);
  if (only === null) return fail(res, 400, "invalid room id");
  if (only !== undefined) {
    const room = rooms.find((entry) => entry.id === only) || null;
    if (!canSeeRoom(room, req.user)) return fail(res, 404, `room not found: ${only}`);
  }
  // groups (or boards) follow the same rule as a single request: no user
  // system sees everything, an identity-less caller sees the `everyone` rooms.
  for (const [id, path] of await listBoards()) {
    try {
      let info = await stat(path);
      const meta = await readMeta(id);
      const type = boardTypeOf(meta);
      const room = roomOfMeta(rooms, meta);
      // a board of somebody else's room is not in this list, not even as a row
      if (!canSeeBoardRoom(req.user, room)) continue;
      if (only !== undefined && room?.id !== only) continue;
      const groupId = groupIdOf(meta, live);
      // drawDB keeps its document next to the placeholder scene; its size and
      // mtime are what the card's "232 B" and sort order should follow.
      if (type === BOARD_TYPE_DRAWDB) {
        try {
          info = await stat(join(boardDir(id), "drawdb.json"));
        } catch {
          /* created but never saved: keep the placeholder scene's stat */
        }
      }
      const elements = type === BOARD_TYPE_DRAWDB ? 0 : await countElements(id, path, info);
      boards.push({
        id,
        title: meta?.title ? String(meta.title) : id,
        subtitle: meta?.subtitle ? String(meta.subtitle) : "",
        // one group per board; groupIds stays as []/[id] so a card built by
        // the many-to-many release still reads a membership out of it
        groupId,
        groupIds: groupId ? [groupId] : [],
        roomId: room?.id || null,
        bytes: info.size,
        updated: info.mtimeMs,
        elements,
        type,
      });
    } catch {
      /* racing delete */
    }
  }
  boards.sort((a, b) => b.updated - a.updated);
  // one query for the whole list: own tags plus inherited group tags, marked
  // by source, so the catalogue never needs a second request per card
  const tagDetails = await dbStore.effectiveTagsForBoards(boards.map((board) => board.id));
  for (const board of boards) board.tagDetails = tagDetails[board.id] || [];
  json(res, 200, { boards });
}

async function apiCreate(res, req) {
  let wanted = "";
  let roomWanted;
  let type = "excalidraw";
  try {
    const raw = await readBody(req);
    if (raw.trim()) {
      const body = JSON.parse(raw);
      wanted = body?.name || "";
      roomWanted = body?.roomId;
      if (body?.type !== undefined) {
        const normalized = normalizeBoardType(body.type);
        if (!normalized) {
          return fail(res, 400, `expected "type" to be one of ${BOARD_TYPES.join(", ")}`);
        }
        type = normalized;
      }
    }
  } catch {
    /* empty body is fine */
  }
  // a board needs a room: the one named in the body (the caller must be in it)
  // or the default room when it takes the caller
  const { rooms } = await readRoomStore();
  const target = await targetRoom(req, rooms, roomWanted);
  if (target.status) return fail(res, target.status, target.error);
  if (!target.room && !AUTH_OFF) return fail(res, 400, 'expected "roomId" of a room you are in');
  // targetRoom() has already answered "not a member"; a viewer is a member who
  // may read, and a new board is a write
  if (target.room && !canWriteRoom(roomRole(target.room, req.user))) return fail(res, 403, VIEWER_NOTICE);
  const id = await uniqueId(wanted || `board-${new Date().toISOString().slice(0, 16).replace(/[:T-]/g, "")}`);
  const scene = emptyScene();
  clearDeleted(id);
  boardScenes.delete(id);
  boardEpochs.delete(id);
  await mkdir(boardDir(id), { recursive: true });
  await writeAtomic(scenePath(id), `${JSON.stringify(scene, null, 2)}\n`);
  // the room and kind are written before the actor: stampMetaActor merges into
  // the same row, and the row already exists thanks to the scene write above
  await writeMeta(id, {
    ...(target.room ? { roomId: target.room.id } : {}),
    type,
  });
  await stampMetaActor(id, actorOfRequest(req), { created: true });
  log("created", id, target.room ? `in ${target.room.id}` : "");
  scheduleGalleryRebuild();
  json(res, 201, { id, scene, roomId: target.room?.id || null, type });
}


/* ------------------------------------------------------------- drawDB boards */

/**
 * A drawDB endpoint is still a board endpoint: the room check runs first, and a
 * board created before drawDB existed answers 400, not a half-written diagram.
 */
async function drawdbBoard(req, res, id, { write = false } = {}) {
  const access = await enterBoard(req, res, id);
  if (!access) return null;
  if (boardTypeOf(access.meta) !== BOARD_TYPE_DRAWDB) {
    fail(res, 400, "board is not a drawDB board");
    return null;
  }
  // the document, its preview and its history are all written through here
  if (write && !refuseWrite(res, req, access)) return null;
  return access;
}

function drawdbError(res, error) {
  if (error instanceof DiagramError) return fail(res, error.status, error.message);
  throw error;
}

async function apiDrawdbGet(res, req, id) {
  const access = await drawdbBoard(req, res, id);
  if (!access) return;
  const envelope = await drawdb.read(id);
  // the hosted drawDB client opens read-only when this is false; its save is
  // refused here as well, so hiding the toolbar is a courtesy, not the gate
  json(res, 200, { ...envelope, canWrite: canWriteRoom(roomRole(access.room, req.user)) });
}

async function apiDrawdbPut(res, req, id) {
  if (!(await drawdbBoard(req, res, id, { write: true }))) return;
  const body = await readJsonObject(req, res);
  if (!body) return;
  if (!Number.isInteger(body.version) || body.version < 0) {
    return fail(res, 400, 'expected "version" to be a non-negative integer');
  }
  try {
    const saved = await drawdb.save(id, body.version, body.diagram, actorOfRequest(req));
    if (saved.conflict) {
      return fail(res, 409, "diagram changed in another tab", { version: saved.version });
    }
    json(res, 200, { version: saved.version, updatedAt: saved.updatedAt });
  } catch (error) {
    drawdbError(res, error);
  }
}

async function apiDrawdbPreviewPut(res, req, id) {
  if (!(await drawdbBoard(req, res, id, { write: true }))) return;
  let buffer;
  try {
    buffer = await readBufferBody(req, 6 * 1024 * 1024);
  } catch (error) {
    return fail(res, error.status || 400, error.message);
  }
  try {
    await drawdb.writePreview(id, buffer);
    json(res, 200, { ok: true, bytes: buffer.length });
  } catch (error) {
    drawdbError(res, error);
  }
}

async function apiDrawdbExport(res, req, id) {
  if (!(await drawdbBoard(req, res, id))) return;
  const envelope = await drawdb.read(id);
  if (!envelope.diagram) return fail(res, 404, "diagram not found");
  send(res, 200, `${JSON.stringify(envelope.diagram, null, 2)}\n`, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Disposition": `attachment; filename="${id}.drawdb.json"`,
    "Cache-Control": "no-store",
  });
}

async function apiDrawdbHistory(res, req, id) {
  if (!(await drawdbBoard(req, res, id))) return;
  json(res, 200, await drawdb.listSnapshots(id));
}

async function apiDrawdbRestore(res, req, id) {
  if (!(await drawdbBoard(req, res, id, { write: true }))) return;
  const body = await readJsonObject(req, res);
  if (!body) return;
  if (typeof body.name !== "string" || !body.name) {
    return fail(res, 400, 'expected "name" of a snapshot');
  }
  try {
    const restored = await drawdb.restoreSnapshot(id, body.name, actorOfRequest(req));
    if (restored.conflict) {
      return fail(res, 409, "diagram changed in another tab", { version: restored.version });
    }
    json(res, 200, { version: restored.version, updatedAt: restored.updatedAt });
  } catch (error) {
    drawdbError(res, error);
  }
}

async function apiGet(res, req, id) {
  const access = await enterBoard(req, res, id);
  if (!access) return;
  // A socket write is debounced 350ms on this side too: a tab that reloads
  // right after an edit must read back its own last edit, not the file the
  // debounce has not written yet.
  await flushQueuedPersist(id);
  const file = await sceneFile(id);
  if (!file) return fail(res, 404, `board not found: ${id}`);
  let raw;
  try {
    raw = await readFile(file, "utf8");
  } catch {
    return fail(res, 404, `board not found: ${id}`);
  }
  // A scene is served byte-for-byte: membership lives in the sidecar and rides
  // on /api/boards and /api/boards/:id/meta, not inside the Excalidraw document
  // (re-encoding a multi-megabyte scene on every open only costs time).
  res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(raw);
}

/*
 * The authoritative scene of a live board, in memory. A save is a whole scene,
 * but only one element may have changed: keeping the last merged scene here
 * lets every later WS frame and HTTP PUT merge against something newer than
 * the debounced file, so a stale sender cannot remove or revert newer elements.
 */
const boardScenes = new Map(); // boardId -> { scene, epoch }
const boardEpochs = new Map(); // boardId -> restore generation, survives the cache
const deletedBoards = new Map(); // boardId -> deletion time (short-lived tombstone)
const DELETED_TTL_MS = 60_000;

function deletedRecently(id) {
  const at = deletedBoards.get(id);
  if (!at) return false;
  if (Date.now() - at < DELETED_TTL_MS) return true;
  deletedBoards.delete(id);
  return false;
}

function markDeleted(id) {
  deletedBoards.set(id, Date.now());
  boardScenes.delete(id);
  boardEpochs.delete(id);
}

function clearDeleted(id) {
  deletedBoards.delete(id);
}

async function loadBoardState(id) {
  const cached = boardScenes.get(id);
  if (cached) return cached;
  let scene = null;
  try {
    const file = await sceneFile(id);
    if (file) scene = JSON.parse(await readFile(file, "utf8"));
  } catch {
    scene = null;
  }
  if (scene?.type !== "excalidraw" || !Array.isArray(scene.elements)) scene = emptyScene();
  const state = { scene, epoch: boardEpochs.get(id) || 0 };
  boardScenes.set(id, state);
  return state;
}

function boardEpochOf(id) {
  return boardEpochs.get(id) || 0;
}

/** Merge and remember an incoming scene; caller holds the board lock. */
async function acceptScene(id, incoming) {
  const state = await loadBoardState(id);
  const merged = mergeScene(state.scene, incoming);
  state.scene = merged.scene;
  boardScenes.set(id, state);
  return { state, merged };
}

async function apiPut(res, req, id) {
  // the gate runs before the body is read: a stranger's multi-megabyte scene
  // must not even be parsed, and a viewer's must not either
  const access = await enterBoard(req, res, id);
  if (!access) return;
  if (!refuseWrite(res, req, access)) return;
  const raw = await readBody(req);
  let scene;
  try {
    scene = JSON.parse(raw);
  } catch {
    return fail(res, 400, "body is not valid JSON");
  }
  if (scene?.type !== "excalidraw" || !Array.isArray(scene.elements)) {
    return fail(res, 400, 'expected a scene object with type "excalidraw" and an elements array');
  }
  // An old client (or a test) may not know about epochs at all. A missing
  // header means "unknown", not generation 0: treating it as 0 would answer
  // 409 to every write made after a redbStore. Its scene still merges by
  // element version, so leaving it out of the stale check is safe.
  const headerEpoch = req.headers["x-board-epoch"];
  const sentEpoch = Number(headerEpoch);
  const epoch =
    headerEpoch !== undefined && Number.isSafeInteger(sentEpoch) && sentEpoch >= 0 ? sentEpoch : null;

  // a tab left open on a board that somebody deleted must not bring it back:
  // only POST /api/boards creates a board, a PUT writes an existing one. The
  // check runs under the lock too, so a PUT already waiting behind a delete
  // cannot recreate the folder it was about to write.
  const outcome = await withBoardLock(id, async () => {
    if (deletedRecently(id) || !(await boardExists(id))) return { missing: true };
    // A flat pre-folder scene carries no tombstones: the first save after the
    // move is the one write allowed to replace it wholesale. Disjoint ids mean
    // the client is replacing the old scene, not editing it, so keeping the old
    // elements would leave zombies. Every later save merges normally.
    const migrated = await migrateLegacy(id);
    const state = await loadBoardState(id);
    if (epoch !== null && epoch < state.epoch) return { stale: true, scene: state.scene, epoch: state.epoch };
    if (
      migrated &&
      state.scene.elements.length &&
      scene.elements.length &&
      !scene.elements.some((el) => state.scene.elements.some((cur) => cur.id === el.id))
    ) {
      state.scene = { ...state.scene, elements: [] };
    }
    const { merged } = await acceptScene(id, scene);
    await saveScene(id, merged.scene, actorOfRequest(req));
    return { scene: merged.scene, epoch: state.epoch };
  });
  if (outcome.missing) return fail(res, 404, `board not found: ${id}`);
  if (outcome.stale) {
    return json(res, 409, {
      error: "board was restored by a newer client; reload the scene",
      epoch: outcome.epoch,
      scene: outcome.scene,
    });
  }
  scheduleGalleryRebuild();
  json(res, 200, {
    id,
    elements: outcome.scene.elements.length,
    savedAt: Date.now(),
    scene: outcome.scene,
    epoch: outcome.epoch,
  });
}

async function apiDelete(res, req, id) {
  const access = await enterBoard(req, res, id);
  if (!access) return;
  // an editor works in the room; only an owner may take a board out of it (and
  // a viewer cannot write at all, so it never gets this far).
  // A board with no room (access.room === null) keeps the old rule: whoever
  // the gate let through.
  if (!refuseWrite(res, req, access)) return;
  if (access.room && roomRole(access.room, req.user) !== "owner") {
    return fail(res, 403, "only a room owner can delete a board");
  }
  // the marker goes down before the lock: a save already waiting for the lock
  // re-checks it and fails instead of recreating the folder after the rm
  markDeleted(id);
  countCache.delete(id);
  await withBoardLock(id, async () => {
    dropQueuedPersist(id);
    // the folder owns the scene, its sidecar and its snapshots: deleting the
    // board means deleting the folder, not just the file it happens to live in
    await rm(boardDir(id), { recursive: true, force: true });
    // legacy leftovers of a board that was never migrated
    await unlink(legacyScenePath(id)).catch(() => {});
    await unlink(legacyMetaPath(id)).catch(() => {});
    await rm(legacyHistoryDir(id), { recursive: true, force: true }).catch(() => {});
    await rmdir(join(DATA_DIR, ".history")).catch(() => {}); // only when empty
    boardScenes.delete(id);
  });
  const peers = rooms.get(id);
  if (peers) {
    for (const socket of peers) {
      try {
        socket.send(JSON.stringify({ type: "deleted", board: id }));
        socket.close(4004, "board deleted");
      } catch {
        /* socket already gone */
      }
    }
    rooms.delete(id);
  }
  // the folder is gone, so the metadata row and its links must go with it;
  // otherwise a stale row keeps answering access checks and previews
  await dbStore.deleteBoardMeta(id);
  log("deleted", id);
  scheduleGalleryRebuild();
  json(res, 200, { id, deleted: true });
}

/* ----------------------------------------------------------------- history */

/*
 * GET /api/boards/:id/history — both tiers this server keeps on disk, newest
 * first. File names and sizes only: a client has no business learning where
 * DATA_DIR is. Excalidraw's own undo stack lives in the tab's memory and is
 * never written anywhere; these snapshots are the only persisted history.
 */
async function apiHistory(res, req, id) {
  const access = await enterBoard(req, res, id);
  if (!access) return;
  // `by` comes from history/index.json: null for snapshots taken before the
  // index existed (or by an anonymous writer), never invented here.
  const files = await readHistoryIndex(id);
  const entry = ({ name, bytes, mtimeMs }) => {
    const note = indexEntry(files, name);
    return {
      name,
      bytes,
      savedAt: note?.savedAt || new Date(mtimeMs).toISOString(),
      by: note?.by || null,
    };
  };
  const changes = (await listChanges(id)).map(entry);
  const daily = (await listDaily(id)).map((file) => ({ ...entry(file), date: file.name.slice(0, 10) }));
  json(res, 200, { id, every: HISTORY_EVERY, keep: HISTORY_KEEP, days: HISTORY_DAYS, changes, daily });
}

/*
 * GET /api/boards/:id/history/<tier>/<name> — one snapshot, decompressed.
 * `tier` and `name` are matched against the same patterns that produced the
 * files, so a crafted name can never leave the tier directory.
 */
async function apiHistoryFile(res, req, id, tier, name) {
  const access = await enterBoard(req, res, id);
  if (!access) return;
  const pattern = tier === "changes" ? CHANGE_RE : tier === "daily" ? DAILY_RE : null;
  if (!pattern) return fail(res, 404, `unknown history tier: ${tier}`);
  if (!pattern.test(name)) return fail(res, 400, "invalid history snapshot name");
  let packed;
  try {
    packed = await readFile(join(tier === "changes" ? changesDir(id) : dailyDir(id), name));
  } catch {
    return fail(res, 404, `history snapshot not found: ${name}`);
  }
  let scene;
  try {
    scene = await gunzipped(packed);
  } catch {
    return fail(res, 500, `history snapshot is corrupt: ${name}`);
  }
  send(res, 200, scene, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
}

/*
 * POST /api/boards/:id/history/restore { tier, name } — put one saved version
 * back on the board and return it.
 *
 * The scene it replaces is snapshotted into the changes tier first, whether or
 * not the every-N-saves counter is due: a restore that cannot be taken back is
 * a trap. The chosen version then goes through the normal save path (per-board
 * lock, history bookkeeping, atomic write), so both tiers keep describing the
 * same board. Every tab gets the result over the websocket as a regular remote
 * update — nobody has to reload.
 *
 * `tier` and `name` are matched against the patterns that produced the files,
 * so a crafted name can never leave the tier directory.
 */
async function apiHistoryRestore(res, req, id) {
  const access = await enterBoard(req, res, id);
  if (!access) return;
  if (!refuseWrite(res, req, access)) return;
  const actor = actorOfRequest(req);
  const raw = await readBody(req);
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    return fail(res, 400, "body is not valid JSON");
  }
  const tier = payload?.tier;
  const name = payload?.name;
  if (tier !== "changes" && tier !== "daily") {
    return fail(res, 400, 'expected { tier: "changes" | "daily", name }');
  }
  const pattern = tier === "changes" ? CHANGE_RE : DAILY_RE;
  if (typeof name !== "string" || !pattern.test(name)) return fail(res, 400, "invalid history snapshot name");

  let scene;
  try {
    const packed = await readFile(join(tier === "changes" ? changesDir(id) : dailyDir(id), name));
    scene = JSON.parse((await gunzipped(packed)).toString("utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") return fail(res, 404, `history snapshot not found: ${name}`);
    log("history restore read failed", id, name, error?.message);
    return fail(res, 500, `history snapshot is corrupt: ${name}`);
  }
  if (scene?.type !== "excalidraw" || !Array.isArray(scene.elements)) {
    return fail(res, 500, `history snapshot is not a scene: ${name}`);
  }

  try {
    // a save still sitting in a socket's debounce belongs to the board being
    // replaced: write it first so it lands in the pre-restore snapshot
    await flushQueuedPersist(id);
    // the theme is not part of what gets restored: read the one the board is
    // in now, after the debounce emptied, and pin it onto the snapshot's scene
    const keepTheme = await currentTheme(id);
    const restored = { ...scene, appState: { ...(scene.appState || {}) } };
    if (keepTheme) restored.appState.theme = keepTheme;
    else delete restored.appState.theme;
    scene = restored;
    const epoch = await withBoardLock(id, async () => {
      if (deletedRecently(id) || !(await boardExists(id))) return null;
      // a frame that slipped in between the flush and this lock is older than
      // the snapshot being installed: drop it instead of writing it afterwards
      dropQueuedPersist(id);
      await snapshotNow(id, actor);
      // restores are intentional overwrites: every later frame from a tab that
      // has not seen this epoch is refused instead of reverting the board
      const next = boardEpochOf(id) + 1;
      boardEpochs.set(id, next);
      await saveScene(id, scene, actor);
      boardScenes.set(id, { scene, epoch: next });
      return next;
    });
    if (epoch === null) return fail(res, 404, `board not found: ${id}`);
    // the frame a live edit produces, minus a sender: every tab applies it the
    // usual way. `restore` marks it as authoritative (replace, do not merge back).
    broadcast(id, { type: "update", scene, restore: true, epoch });
  } catch (error) {
    log("history restore failed", id, name, error?.message);
    return fail(res, 500, `could not restore history snapshot: ${name}`);
  }
  scheduleGalleryRebuild();
  log("history restore", id, tier, name, `${scene.elements.length} element(s)`);
  json(res, 200, scene);
}

/* -------------------------------------------------------------------- live */

/*
 * One WebSocket room per board: /ws/board/<id>
 *
 * Excalidraw has no merge algorithm of its own, so clients send their whole
 * scene and receivers merge element-by-element by `version`/`versionNonce`
 * (the same fields Excalidraw bumps on every edit). That keeps two people
 * drawing at the same time from wiping each other's shapes, and it converges:
 * whoever still holds an element the other side lacks re-sends the merged set.
 *
 * The socket owns persistence while it is open (debounced, 350 ms); the HTTP
 * PUT stays as the fallback for tabs that only ever open one connection.
 */
const rooms = new Map(); // boardId -> Set<ws>
const saveQueue = new Map(); // boardId -> {scene, timer, waiters}
const PEER_COLORS = ["#7c8cff", "#ff8a5c", "#3ecf8e", "#f5c451", "#ff6b9d", "#5cc8ff", "#b18cff"];

// A tab keeps one id in sessionStorage, so a reload can replace its own old
// socket instead of looking like a second person. Malformed ids are ignored.
const SID_RE = /^[A-Za-z0-9_-]{8,64}$/;

// A browser that vanishes without closing its socket (sleep, lost Wi-Fi,
// Tailscale drop) never sends a close frame, so the only way to keep the
// presence honest is to ping and drop whatever stops answering.
const HEARTBEAT_MS = (() => {
  const raw = Number(process.env.HEARTBEAT_MS);
  return Number.isFinite(raw) && raw >= 100 ? raw : 30_000;
})();

const roomOf = (id) => {
  let room = rooms.get(id);
  if (!room) rooms.set(id, (room = new Set()));
  return room;
};

/**
 * Re-read one socket's role after something that can change it — a member
 * promoted, demoted or removed — and tell the tab when it moved. The socket's
 * next write frame re-checks the store anyway; this is what makes the open
 * editor switch between view and edit mode without a reload.
 */
async function syncSocketRole(ws, id) {
  if (!ws || ws.readyState !== 1) return;
  let role;
  try {
    role = roomRole(roomOfMeta((await readRoomStore()).rooms, await readMeta(id)), ws.user);
  } catch (error) {
    log("socket role re-check failed", id, error?.message);
    return; // keep the last known role rather than guessing with writes on
  }
  const canWrite = canWriteRoom(role);
  if (role === ws.role && canWrite === ws.canWrite) return;
  ws.role = role;
  ws.canWrite = canWrite;
  try {
    ws.send(JSON.stringify({ type: "role", board: id, role, canWrite, reason: canWrite ? null : VIEWER_NOTICE }));
  } catch {
    /* the tab is gone; its close handler will clear the presence */
  }
}

/** Re-sync every socket on every board of one room (its rules changed). */
async function syncRoomSockets(roomId) {
  if (AUTH_OFF || !roomId) return;
  const jobs = [];
  for (const [boardId, peers] of rooms) {
    const everyone = [...peers].filter((ws) => ws.readyState === 1);
    if (!everyone.length) continue;
    jobs.push(
      withBoardLock(boardId, async () => {
        let boardRoom = null;
        try {
          boardRoom = roomOfMeta((await readRoomStore()).rooms, await readMeta(boardId));
        } catch (error) {
          log("board room lookup failed", boardId, error?.message);
          return;
        }
        if (boardRoom?.id !== roomId) return;
        for (const ws of everyone) await syncSocketRole(ws, boardId);
      }),
    );
  }
  await Promise.all(jobs).catch((error) => log("room socket resync failed", roomId, error?.message));
}

/** Re-sync every socket of this user on the boards of one room. */
async function syncUserRoomSockets(roomId, userId) {
  if (AUTH_OFF || !roomId || !userId) return;
  const jobs = [];
  for (const [boardId, peers] of rooms) {
    const mine = [...peers].filter((ws) => ws.readyState === 1 && isRealUser(ws.user) && ws.user.id === userId);
    if (!mine.length) continue;
    jobs.push(
      withBoardLock(boardId, async () => {
        let boardRoom = null;
        try {
          boardRoom = roomOfMeta((await readRoomStore()).rooms, await readMeta(boardId));
        } catch (error) {
          log("board room lookup failed", boardId, error?.message);
          return;
        }
        if (boardRoom?.id !== roomId) return;
        for (const ws of mine) await syncSocketRole(ws, boardId);
      }),
    );
  }
  await Promise.all(jobs).catch((error) => log("socket role resync failed", roomId, userId, error?.message));
}

function broadcast(id, message, except) {
  const room = rooms.get(id);
  if (!room) return;
  const text = JSON.stringify(message);
  for (const client of room) {
    if (client === except || client.readyState !== 1) continue;
    client.send(text);
  }
}

const presenceOf = (id) => ({
  type: "presence",
  peers: [...(rooms.get(id) || [])].map((c) => ({ id: c.peerId, name: c.peerName, color: c.peerColor })),
});

const announce = (id) => broadcast(id, presenceOf(id));

/** Debounced write: a burst of dragging becomes one snapshot on disk. */
function queuePersist(id, scene, done, actor = null, epoch = boardEpochOf(id)) {
  let entry = saveQueue.get(id);
  if (!entry) saveQueue.set(id, (entry = { scene: null, actor: null, epoch: 0, timer: 0, waiters: [] }));
  entry.scene = scene;
  entry.actor = actor;
  entry.epoch = Math.max(entry.epoch || 0, epoch);
  entry.waiters.push(done);
  if (entry.timer) return;
  entry.timer = setTimeout(async () => {
    entry.timer = 0;
    const payload = entry.scene;
    const writer = entry.actor;
    const atEpoch = entry.epoch;
    const waiters = entry.waiters.splice(0);
    entry.scene = null;
    entry.actor = null;
    if (!payload) return;
    try {
      const written = await withBoardLock(id, async () => {
        // deleting a board closes its room, but a frame already in flight would
        // otherwise recreate the folder on disk
        if (deletedRecently(id) || !(await boardExists(id))) return false;
        // a restore bumped the epoch after this frame was accepted: it is older
        // than the board now on disk and must not overwrite it
        if (atEpoch < boardEpochOf(id)) return false;
        // merge against the current authority once more: an HTTP PUT may have
        // written a newer scene while this frame was sitting in the debounce
        const { merged } = await acceptScene(id, payload);
        await saveScene(id, merged.scene, writer);
        return merged.scene;
      });
      for (const w of waiters) w(Boolean(written), written);
    } catch (error) {
      log("ws save failed", id, error?.message);
      for (const w of waiters) w(false);
    }
  }, 350);
}

/** Forget a queued write without writing it; its sender is told it failed. */
function dropQueuedPersist(id) {
  const entry = saveQueue.get(id);
  if (!entry) return;
  if (entry.timer) clearTimeout(entry.timer);
  const waiters = entry.waiters.splice(0);
  entry.timer = 0;
  entry.scene = null;
  entry.actor = null;
  saveQueue.delete(id);
  for (const w of waiters) w(false);
}

/**
 * Write the scene a socket still holds in the debounce, before something else
 * replaces it. A restore that skipped this could be undone a moment later by a
 * drag that was already in flight — and worse, the restore's own snapshot would
 * describe a board nobody was looking at.
 */
async function flushQueuedPersist(id) {
  const entry = saveQueue.get(id);
  if (!entry || !entry.scene) return;
  const payload = entry.scene;
  const writer = entry.actor;
  const atEpoch = entry.epoch;
  const waiters = entry.waiters.splice(0);
  entry.scene = null;
  entry.actor = null;
  if (entry.timer) clearTimeout(entry.timer);
  entry.timer = 0;
  saveQueue.delete(id);
  try {
    const written = await withBoardLock(id, async () => {
      if (deletedRecently(id) || !(await boardExists(id))) return false;
      if (atEpoch < boardEpochOf(id)) return false;
      const { merged } = await acceptScene(id, payload);
      await saveScene(id, merged.scene, writer);
      return merged.scene;
    });
    for (const w of waiters) w(Boolean(written), written);
  } catch (error) {
    log("ws save failed", id, error?.message);
    for (const w of waiters) w(false);
  }
}

const live = new WebSocketServer({ noServer: true, maxPayload: MAX_BODY });

live.on("connection", async (ws, request, id) => {
  if (!rooms.has(id)) roomOf(id);
  const room = roomOf(id);
  // The role is read from disk before the welcome, so a tab that sends its
  // first frame immediately can beat the real message handler below. Hold
  // early frames until the socket is ready, then replay them in order.
  const earlyMessages = [];
  const holdEarlyMessage = (raw) => earlyMessages.push(raw);
  ws.on("message", holdEarlyMessage);
  const params = new URL(request.url, "http://x").searchParams;
  // the identity resolved at the upgrade stays on the connection: every save
  // this socket causes is attributed to it, and a real user's name wins over
  // the ?name= the tab picked for itself
  ws.user = request.user || identity.resolveUser(request);
  const claimed = String(params.get("name") || "");
  const sidParam = String(params.get("sid") || "");
  ws.peerSid = SID_RE.test(sidParam) ? sidParam : null;
  ws.peerName =
    String(isAnonymous(ws.user) ? claimed : ws.user.name || "").slice(0, 40) || "ไม่ระบุชื่อ";
  ws.actor = actorOf(ws.user, claimed);
  // The role this socket was accepted with. A viewer's socket still receives
  // every frame — reading is the whole point of the role — but anything it
  // pushes that would change the board is refused below. The store read is
  // awaited before anything is sent, so a tab is never told to be read-only
  // by a frame that arrives after its first welcome.
  let role = null;
  try {
    role = roomRole(roomOfMeta((await readRoomStore()).rooms, await readMeta(id)), ws.user);
  } catch (error) {
    log("socket role lookup failed", id, error?.message);
    // no role means no write: a database hiccup must never grant one
    role = "viewer";
  }
  ws.role = role;
  ws.canWrite = canWriteRoom(role);

  // the same tab reconnecting (reload, network blip) takes its old slot back:
  // dropping the previous socket keeps one person at one place in the room
  if (ws.peerSid) {
    for (const other of room) {
      if (other === ws || other.peerSid !== ws.peerSid) continue;
      other.replaced = true;
      room.delete(other);
      try {
        other.send(JSON.stringify({ type: "replaced" }));
        other.close(4001, "replaced");
      } catch {
        /* already gone */
      }
      setTimeout(() => other.terminate(), 1_000).unref?.();
    }
  }

  const taken = new Set([...room].map((c) => c.peerColor));
  ws.peerId = `p${Math.random().toString(36).slice(2, 9)}`;
  ws.peerColor = PEER_COLORS.find((c) => !taken.has(c)) || PEER_COLORS[room.size % PEER_COLORS.length];
  ws.isAlive = true;
  ws.on("pong", () => {
    ws.isAlive = true;
  });
  room.add(ws);

  const send = (message) => ws.readyState === 1 && ws.send(JSON.stringify(message));
  send({
    type: "welcome",
    board: id,
    // the generation of the board this socket starts from; every send carries
    // it back so a frame from before a history restore can be recognised
    epoch: boardEpochOf(id),
    you: { id: ws.peerId, name: ws.peerName, color: ws.peerColor },
    // the editor opens read-only off this, and the pill says why
    canWrite: ws.canWrite,
    role: ws.role,
  });
  announce(id);

  const onMessage = async (raw) => {
    if (raw.length > MAX_BODY) return;
    let message;
    try {
      message = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (!message || typeof message !== "object") return;

    if (message.type === "update") {
      const scene = message.scene;
      if (scene?.type !== "excalidraw" || !Array.isArray(scene.elements)) return;
      // Echo the save the client is acknowledging, when it sent one. An older
      // tab omits it and keeps the old fire-and-forget behaviour; a newer tab
      // uses it to settle only the write it actually sent, so an edit queued
      // while this one was in flight is not mistaken for saved.
      const saveId = Number.isSafeInteger(message.saveId) ? message.saveId : undefined;
      const ack = (ok) => send({ type: ok ? "saved" : "save-failed", saveId, at: Date.now() });
      // The role is re-read on every write frame: a demotion that landed a
      // moment ago (or a member removed since the connection opened) must stop
      // the very next edit, not the next connection.
      await syncSocketRole(ws, id);
      if (!ws.canWrite) {
        // a viewer's frame is answered, never merged: the "save-failed" ack
        // keeps the sending tab's book honest if one ever did send
        send({ type: "read-only", board: id, reason: VIEWER_NOTICE });
        ack(false);
        return;
      }
      const sentEpoch = Number(message.epoch);
      const atEpoch = Number.isSafeInteger(sentEpoch) && sentEpoch >= 0 ? sentEpoch : 0;
      let result;
      try {
        result = await withBoardLock(id, async () => {
          // a frame for a board that was deleted must not recreate it
          if (deletedRecently(id) || !(await boardExists(id))) return { gone: true };
          const state = await loadBoardState(id);
          if (atEpoch < state.epoch) {
            // sent before the restore that is on the board now: replace the
            // stale tab instead of letting its older full scene win
            return { stale: true, scene: state.scene, epoch: state.epoch };
          }
          const { merged } = await acceptScene(id, scene);
          const missing = new Set((merged.extraElements || []).map((el) => el.id));
          queuePersist(
            id,
            merged.scene,
            (ok, writtenScene) => {
              ack(ok);
              if (!ok || !missing.size || !writtenScene) return;
              // the sender's scene did not contain these elements (it was
              // stale); send them back after its save settles so the sender
              // learns them without being told its unsent edit is already saved
              const elements = writtenScene.elements.filter((el) => missing.has(el.id));
              if (elements.length) {
                send({
                  type: "update",
                  scene: { type: "excalidraw", version: writtenScene.version, elements },
                  epoch: state.epoch,
                  patch: true,
                });
              }
            },
            ws.actor,
            state.epoch,
          );
          return { scene: merged.scene, epoch: state.epoch };
        });
      } catch (error) {
        log("ws update failed", id, error?.message);
        send({ type: "save-failed", saveId, at: Date.now() });
        return;
      }
      // a role that moved while the lock was held was not told yet (the frame
      // in hand was allowed when it arrived): the tab learns before it sends
      // anything else, so what just merged stays and the next edit is refused
      queueMicrotask(() => void syncSocketRole(ws, id));
      if (result.gone) {
        send({ type: "deleted", board: id });
        try {
          ws.close(4004, "board deleted");
        } catch {
          /* already gone */
        }
        return;
      }
      if (result.stale) {
        send({ type: "update", scene: result.scene, restore: true, epoch: result.epoch });
        return;
      }
      // the merged scene goes to the other tabs; the sender already has its
      // own edit and is sent only the ids it was missing, after its save ack.
      // Broadcasting back to the sender would clear its pending edit early.
      broadcast(id, { type: "update", from: ws.peerId, scene: result.scene, epoch: result.epoch }, ws);
      return;
    }

    if (message.type === "pointer") {
      const x = Number(message.x);
      const y = Number(message.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      // a laser packet carries the pointer mode and the button state, so the
      // other tab can draw a trail between the points instead of a dot
      broadcast(
        id,
        {
          type: "pointer",
          from: ws.peerId,
          color: ws.peerColor,
          x,
          y,
          tool: message.tool === "laser" ? "laser" : "pointer",
          button: message.button === "down" ? "down" : "up",
        },
        ws,
      );
    }
  };
  ws.off("message", holdEarlyMessage);
  ws.on("message", onMessage);
  for (const raw of earlyMessages.splice(0)) void onMessage(raw);

  ws.on("close", () => {
    // a replaced socket already left the room and its replacement announced
    // the new presence — saying it again would only repeat the same frame
    if (ws.replaced) return;
    room.delete(ws);
    if (!room.size) rooms.delete(id);
    announce(id);
  });
  ws.on("error", () => {});
});

/* One sweeper for every room: a socket that still has not answered the previous
 * ping is gone as far as anyone can tell, so it leaves the presence right now
 * instead of lingering until the OS notices the dead connection. */
const heartbeat = setInterval(() => {
  for (const room of rooms.values()) {
    for (const ws of room) {
      if (ws.isAlive === false) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      try {
        ws.ping();
      } catch {
        ws.terminate();
      }
    }
  }
}, HEARTBEAT_MS);
heartbeat.unref?.();

/* ------------------------------------------------------------------ routing */

/**
 * Paths that carry board bytes: a scene, a preview, a catalogue listing or a
 * board's editor shell. With AUTH_REQUIRED=1 these answer 401 to a request with
 * no identity, exactly like /api/* — a gate on the /api/ prefix alone lets a
 * scene download or a thumbnail walk around it.
 */
const BOARD_CONTENT_RE = /^\/(?:scenes\/|gallery(?:\/|$)|b\/[^/]+\/?$|d\/[^/]+\/?$|preview\/|drawdb(?:\/|$))/;
const isBoardContent = (path) =>
  path === "/" ||
  path === "/index.html" ||
  // the new-board editor is the same shell, and with no identity there is
  // nothing to create with anyway
  path === "/new" ||
  path === "/new/" ||
  BOARD_CONTENT_RE.test(path);

/* The HTML shells that can redirect to a login page; the catalogue (/gallery)
 * is a page too, but it is built from board data and stays a 401. */
const PAGE_RE = /^\/(?:index\.html|new\/?|b\/[^/]+\/?|d\/[^/]+\/?|drawdb(?:\/.*)?)?$/;
const isPagePath = (path) => PAGE_RE.test(path);

/** The path+query a login should return to, from the raw request target. */
function pathOf(req) {
  try {
    const url = new URL(req.url || "/", "http://localhost");
    return validReturnTo(decodeURIComponent(url.pathname) + url.search) || "/";
  } catch {
    return "/";
  }
}

async function handleRequest(req, res) {
  const method = req.method || "GET";
  let path = req.url || "/";

  try {
    // Node hands us a request target, not a URL; parsing and percent-decoding
    // it happen inside this guard because a stranger controls both. `GET /%zz`
    // used to throw here, before any handler, and take the process down.
    const url = new URL(req.url || "/", "http://localhost");
    path = decodeURIComponent(url.pathname);

    // one resolution per request: every writer below reads req.user, and the
    // websocket upgrade resolves the same way on the same connection
    const user = identity.resolveUser(req);
    req.user = user;
    recordUser(user);

    if (path === "/api/health") return json(res, 200, { ok: true, commit: BUILD.commit, date: BUILD.date, dataDir: DATA_DIR });

    // These two answer even with AUTH_REQUIRED on: a signed-out tab has to be
    // able to learn it is signed out, and a container healthcheck has to stay
    // healthy. Everything else under /api/ is a 401 without an identity.
    if (path === "/api/me") return json(res, 200, meView(user));

    // CSRF: a request a browser marked with an Origin must come from us (or an
    // origin the operator listed). Checked before routing so no handler can
    // forget it, and only for methods that change something.
    if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS" && !originAllowed(req)) {
      return fail(res, 403, "cross-origin request refused");
    }

    // /auth/* stays reachable with AUTH_REQUIRED on — it is how a stranger
    // becomes a user — and is routed before every identity gate below.
    if (oidc && path.startsWith("/auth/")) {
      await oidc.handle(req, res, url);
      return;
    }

    /*
     * With AUTH_REQUIRED in oidc mode a browser asking for a page is sent to
     * the provider instead of being shown a bare 401; the API and the files
     * keep answering 401 so fetch()/scripts see a real refusal, not a page.
     */
    if (identity.required && identity.mode === "oidc" && isAnonymous(user) && isPagePath(path) && (method === "GET" || method === "HEAD")) {
      return redirect(res, `${identity.loginUrl}?${new URLSearchParams({ returnTo: pathOf(req) })}`);
    }

    if (path.startsWith("/api/") && identity.required && isAnonymous(user)) {
      return fail(res, 401, "authentication required");
    }
    // the same rule for the files: a scene, a thumbnail, a catalogue page or a
    // /b/ shell is board content too, and gets the same 401
    if (identity.required && isAnonymous(user) && isBoardContent(path)) {
      return fail(res, 401, "authentication required");
    }

    if (path === "/api/boards") {
      if (method === "GET") return await apiList(res, req);
      if (method === "POST") return await apiCreate(res, req);
      return fail(res, 405, "method not allowed");
    }

    // one search over every room the caller may read: the sidebar finds a
    // board wherever it lives, not just in the room the page is showing
    if (path === "/api/search") {
      if (method === "GET") return await apiSearch(res, req, url);
      return fail(res, 405, "method not allowed");
    }

    // the people directory the room dialog searches (not in AUTH_MODE=none)
    if (path === "/api/users") {
      if (method === "GET") return await apiUsersSearch(res, req, url);
      return fail(res, 405, "method not allowed");
    }

    // rooms (workspaces): the unit of visibility behind every board above
    if (path === "/api/rooms") {
      if (method === "GET") return await apiRoomsList(res, req);
      if (method === "POST") return await apiRoomCreate(res, req);
      return fail(res, 405, "method not allowed");
    }

    const roomMemberMatch = path.match(/^\/api\/rooms\/([^/]+)\/members\/([^/]+)$/);
    if (roomMemberMatch) {
      const [, id, userId] = roomMemberMatch;
      if (!ROOM_ID_RE.test(id)) return fail(res, 400, "invalid room id");
      if (method === "PATCH") return await apiRoomMemberPatch(res, req, id, userId);
      if (method === "DELETE") return await apiRoomMemberRemove(res, req, id, userId);
      return fail(res, 405, "method not allowed");
    }

    const roomMembersMatch = path.match(/^\/api\/rooms\/([^/]+)\/members$/);
    if (roomMembersMatch) {
      const id = roomMembersMatch[1];
      if (!ROOM_ID_RE.test(id)) return fail(res, 400, "invalid room id");
      if (method === "GET") return await apiRoomMembers(res, req, id);
      if (method === "POST") return await apiRoomMemberAdd(res, req, id);
      return fail(res, 405, "method not allowed");
    }

    // per-room tags: the room owns its tag vocabulary, so CRUD lives under it
    const roomTagMatch = path.match(/^\/api\/rooms\/([^/]+)\/tags\/([^/]+)$/);
    if (roomTagMatch) {
      const [, id, tagId] = roomTagMatch;
      if (method === "PATCH") return await apiTagPatch(res, req, id, tagId);
      if (method === "DELETE") return await apiTagDelete(res, req, id, tagId);
      return fail(res, 405, "method not allowed");
    }

    const roomTagsMatch = path.match(/^\/api\/rooms\/([^/]+)\/tags$/);
    if (roomTagsMatch) {
      const id = roomTagsMatch[1];
      if (method === "GET") return await apiRoomTags(res, req, id);
      if (method === "POST") return await apiTagCreate(res, req, id);
      return fail(res, 405, "method not allowed");
    }

    const roomMatch = path.match(/^\/api\/rooms\/([^/]+)$/);
    if (roomMatch) {
      const id = roomMatch[1];
      if (!ROOM_ID_RE.test(id)) return fail(res, 400, "invalid room id");
      if (method === "PATCH") return await apiRoomPatch(res, req, id);
      if (method === "DELETE") return await apiRoomDelete(res, req, id);
      return fail(res, 405, "method not allowed");
    }


    // drawDB: one diagram per board, versioned independently of scene.excalidraw
    const drawdbPreviewMatch = path.match(/^\/api\/boards\/([^/]+)\/diagram\/preview$/);
    if (drawdbPreviewMatch) {
      const id = drawdbPreviewMatch[1];
      if (!ID_RE.test(id)) return fail(res, 400, "invalid board id");
      if (method === "PUT") return await apiDrawdbPreviewPut(res, req, id);
      return fail(res, 405, "method not allowed");
    }

    const drawdbExportMatch = path.match(/^\/api\/boards\/([^/]+)\/diagram\/export$/);
    if (drawdbExportMatch) {
      const id = drawdbExportMatch[1];
      if (!ID_RE.test(id)) return fail(res, 400, "invalid board id");
      if (method === "GET") return await apiDrawdbExport(res, req, id);
      return fail(res, 405, "method not allowed");
    }

    const drawdbRestoreMatch = path.match(/^\/api\/boards\/([^/]+)\/diagram\/history\/restore$/);
    if (drawdbRestoreMatch) {
      const id = drawdbRestoreMatch[1];
      if (!ID_RE.test(id)) return fail(res, 400, "invalid board id");
      if (method === "POST") return await apiDrawdbRestore(res, req, id);
      return fail(res, 405, "method not allowed");
    }

    const drawdbHistoryMatch = path.match(/^\/api\/boards\/([^/]+)\/diagram\/history$/);
    if (drawdbHistoryMatch) {
      const id = drawdbHistoryMatch[1];
      if (!ID_RE.test(id)) return fail(res, 400, "invalid board id");
      if (method === "GET") return await apiDrawdbHistory(res, req, id);
      return fail(res, 405, "method not allowed");
    }

    const drawdbMatch = path.match(/^\/api\/boards\/([^/]+)\/diagram$/);
    if (drawdbMatch) {
      const id = drawdbMatch[1];
      if (!ID_RE.test(id)) return fail(res, 400, "invalid board id");
      if (method === "GET") return await apiDrawdbGet(res, req, id);
      if (method === "PUT") return await apiDrawdbPut(res, req, id);
      return fail(res, 405, "method not allowed");
    }

    // A board's tags are its own plus the ones its group carries. The swap
    // route is declared before the DELETE shape so "swap" is never read as an
    // id (it is a POST, but the ordering makes the intent obvious).
    const boardTagSwapMatch = path.match(/^\/api\/boards\/([^/]+)\/tags\/swap$/);
    if (boardTagSwapMatch) {
      const id = boardTagSwapMatch[1];
      if (!ID_RE.test(id)) return fail(res, 400, "invalid board id");
      if (method === "POST") return await apiBoardTagSwap(res, req, id);
      return fail(res, 405, "method not allowed");
    }

    const boardTagMatch = path.match(/^\/api\/boards\/([^/]+)\/tags\/([^/]+)$/);
    if (boardTagMatch) {
      const [, id, tagId] = boardTagMatch;
      if (!ID_RE.test(id)) return fail(res, 400, "invalid board id");
      if (method === "DELETE") return await apiBoardTagRemove(res, req, id, tagId);
      return fail(res, 405, "method not allowed");
    }

    const boardTagsMatch = path.match(/^\/api\/boards\/([^/]+)\/tags$/);
    if (boardTagsMatch) {
      const id = boardTagsMatch[1];
      if (!ID_RE.test(id)) return fail(res, 400, "invalid board id");
      if (method === "GET") return await apiBoardTags(res, req, id);
      if (method === "POST") return await apiBoardTagAdd(res, req, id);
      return fail(res, 405, "method not allowed");
    }

    const metaMatch = path.match(/^\/api\/boards\/([^/]+)\/meta$/);
    if (metaMatch) {
      const id = metaMatch[1];
      if (!ID_RE.test(id)) return fail(res, 400, "invalid board id");
      if (method === "GET") return await apiMetaGet(res, req, id);
      if (method === "PATCH") return await apiMetaPatch(res, req, id);
      return fail(res, 405, "method not allowed");
    }

    const historyFileMatch = path.match(/^\/api\/boards\/([^/]+)\/history\/(changes|daily)\/([^/]+)$/);
    if (historyFileMatch) {
      const [, id, tier, name] = historyFileMatch;
      if (!ID_RE.test(id)) return fail(res, 400, "invalid board id");
      if (method === "GET") return await apiHistoryFile(res, req, id, tier, name);
      return fail(res, 405, "method not allowed");
    }

    // POST /history/restore: its own route, POST only, next to the downloads
    const restoreMatch = path.match(/^\/api\/boards\/([^/]+)\/history\/restore$/);
    if (restoreMatch) {
      const id = restoreMatch[1];
      if (!ID_RE.test(id)) return fail(res, 400, "invalid board id");
      if (method === "POST") return await apiHistoryRestore(res, req, id);
      return fail(res, 405, "method not allowed");
    }

    const historyMatch = path.match(/^\/api\/boards\/([^/]+)\/history$/);
    if (historyMatch) {
      const id = historyMatch[1];
      if (!ID_RE.test(id)) return fail(res, 400, "invalid board id");
      if (method === "GET") return await apiHistory(res, req, id);
      return fail(res, 405, "method not allowed");
    }

    const boardMatch = path.match(/^\/api\/boards\/([^/]+)$/);
    if (boardMatch) {
      const id = boardMatch[1];
      if (!ID_RE.test(id)) return fail(res, 400, "invalid board id");
      if (method === "GET") return await apiGet(res, req, id);
      if (method === "PUT") return await apiPut(res, req, id);
      if (method === "DELETE") return await apiDelete(res, req, id);
      return fail(res, 405, "method not allowed");
    }

    if (path === "/api/groups") {
      if (method === "GET") return await apiGroupsList(res, req);
      if (method === "POST") return await apiGroupCreate(res, req);
      return fail(res, 405, "method not allowed");
    }

    const groupTagMatch = path.match(/^\/api\/groups\/([^/]+)\/tags\/([^/]+)$/);
    if (groupTagMatch) {
      const [, id, tagId] = groupTagMatch;
      if (method === "DELETE") return await apiGroupTagRemove(res, req, id, tagId);
      return fail(res, 405, "method not allowed");
    }

    const groupTagsMatch = path.match(/^\/api\/groups\/([^/]+)\/tags$/);
    if (groupTagsMatch) {
      const id = groupTagsMatch[1];
      if (method === "GET") return await apiGroupTags(res, req, id);
      if (method === "POST") return await apiGroupTagAdd(res, req, id);
      return fail(res, 405, "method not allowed");
    }

    const groupMatch = path.match(/^\/api\/groups\/([^/]+)$/);
    if (groupMatch) {
      const id = groupMatch[1];
      if (method === "PATCH") return await apiGroupPatch(res, req, id);
      if (method === "DELETE") return await apiGroupDelete(res, req, id);
      return fail(res, 405, "method not allowed");
    }

    if (method !== "GET" && method !== "HEAD") return fail(res, 405, "method not allowed");

    if (path.startsWith("/scenes/")) {
      const raw = path.slice("/scenes/".length);
      // The download URL stayed `/scenes/<id>.excalidraw` while the file on
      // disk moved into `<id>/`; the on-disk shape is not a public URL (it
      // would expose history/), so it just points at the canonical one.
      const onDisk = raw.match(/^([^/]+)\/scene\.excalidraw$/i);
      if (onDisk && ID_RE.test(onDisk[1])) {
        return send(res, 301, "", { Location: `/scenes/${encodeURIComponent(onDisk[1])}.excalidraw` });
      }
      const direct = raw.match(/^([^/]+)\.excalidraw$/i);
      if (direct && ID_RE.test(direct[1])) {
        // a download is a read of the board: same room, same 404 for a stranger
        if (!(await canSeeBoard(req.user, direct[1]))) return fail(res, 404, "scene not found");
        const file = await sceneFile(direct[1]);
        if (file && (await serveFile(req, res, file))) return;
      }
      return fail(res, 404, "scene not found");
    }


    if (path.startsWith("/preview/")) {
      const hit = path.match(/^\/preview\/([^/]+)\.png$/i);
      if (!hit || !ID_RE.test(hit[1])) return fail(res, 404, "preview not found");
      const id = hit[1];
      if (!(await canSeeBoard(req.user, id))) return fail(res, 404, "preview not found");
      const meta = await readMeta(id);
      if (boardTypeOf(meta) !== BOARD_TYPE_DRAWDB) return fail(res, 404, "preview not found");
      const png = await drawdb.readPreview(id);
      if (png) {
        return send(res, 200, png, {
          "Content-Type": "image/png",
          "Cache-Control": "no-cache",
        });
      }
      const svg = drawdb.placeholder(
        typeof meta.title === "string" && meta.title.trim() ? meta.title : id,
      );
      return send(res, 200, svg, {
        "Content-Type": "image/svg+xml; charset=utf-8",
        "Cache-Control": "no-cache",
      });
    }

    if (path === "/gallery" || path.startsWith("/gallery/")) {
      const rel = path.replace(/^\/gallery\/?/, "");
      const candidate = rel === "" || path.endsWith("/") ? join(rel, "index.html") : rel;
      // a thumbnail is a board's preview and a /scenes copy is its content, so
      // both need the board's room before either is handed out
      const thumbBoard = candidate.match(/^thumbs\/([^/]+)\.png$/i);
      if (thumbBoard && ID_RE.test(thumbBoard[1]) && !(await canSeeBoard(req.user, thumbBoard[1]))) {
        return fail(res, 404, "not found in gallery");
      }
      const copyBoard = candidate.match(/^scenes\/([^/]+)\.excalidraw$/i);
      if (copyBoard && ID_RE.test(copyBoard[1]) && !(await canSeeBoard(req.user, copyBoard[1]))) {
        return fail(res, 404, "not found in gallery");
      }
      // the page and its manifest are rendered per request (one room, never the
      // whole library), so they are not read from disk at all
      if (candidate === "index.html") return await renderCatalogue(req, res);
      if (candidate === "manifest.json") return await renderCatalogue(req, res, { manifest: true });
      const file = within(GALLERY_DIR, candidate);
      if (file && (await serveFile(req, res, file))) return;
      const dirIndex = within(GALLERY_DIR, join(candidate, "index.html"));
      if (dirIndex && (await serveFile(req, res, dirIndex))) return;
      return fail(res, 404, "not found in gallery");
    }

    // the catalogue is the landing page, rendered for the room being shown
    if (path === "/" || path === "/index.html") return await renderCatalogue(req, res);

    // app shell + its hashed assets
    const asset = within(APP_DIR, path === "/" ? "index.html" : path);
    const hashed = path.startsWith("/assets/"); // content-addressed: never revalidate
    const assetCache = hashed ? "public, max-age=31536000, immutable" : "no-cache";
    if (asset && (await serveFile(req, res, asset, { cache: assetCache, revalidate: !hashed }))) return;


    // the vendored drawDB SPA. Its router owns /drawdb/editor/diagrams/<id>, so
    // an extension-less unknown path falls back to its index.html instead of
    // the boards 404 (reloading the iframe must not lose the board).
    if (path === "/drawdb" || path.startsWith("/drawdb/")) {
      const rel = path.slice("/drawdb".length) || "/";
      const target = rel === "/" ? "index.html" : rel.replace(/^\//, "");
      const file = within(DRAWDB_DIR, target);
      const hashed = target.startsWith("assets/");
      if (file && (await serveFile(req, res, file, {
        cache: hashed ? "public, max-age=31536000, immutable" : "no-cache",
        revalidate: !hashed,
      }))) return;
      if (!extname(target)) {
        if (await serveFile(req, res, join(DRAWDB_DIR, "index.html"), { cache: "no-cache" })) return;
      }
      return fail(res, 404, "not found");
    }

    // Only these two shapes are editor routes. Everything else is a genuine
    // 404 — serving the editor shell for any unknown path made a mistyped
    // address look like a broken board.
    const shell = join(APP_DIR, "index.html");
    const drawdbRoute = path.match(/^\/d\/([^/]+)\/?$/);
    if (drawdbRoute) {
      const id = drawdbRoute[1];
      const known =
        ID_RE.test(id) &&
        (await boardExists(id)) &&
        (await canSeeBoard(req.user, id));
      if (!known) {
        return send(res, 404, notFoundPage(path), {
          "Content-Type": "text/html; charset=utf-8",
        });
      }
      const meta = await readMeta(id);
      // a board of the other kind opens in the editor that owns it
      if (boardTypeOf(meta) !== BOARD_TYPE_DRAWDB) {
        return redirect(res, `/b/${encodeURIComponent(id)}`);
      }
      const title = typeof meta.title === "string" && meta.title.trim() ? meta.title : id;
      const { rooms } = await readRoomStore();
      const readOnly = !canWriteRoom(roomRole(roomOfMeta(rooms, meta), req.user));
      return send(
        res,
        200,
        renderDrawdbShell({ id, title, updatedAt: meta.updatedAt || null, readOnly }),
        { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" },
      );
    }
    const boardRoute = path.match(/^\/b\/([^/]+)\/?$/);
    if (boardRoute) {
      // `path` is already percent-decoded once, above: decoding it again would
      // turn a literal `%25` inside an id into a second escape (or throw)
      const id = boardRoute[1];
      // whether the shell answers 200 or 404 is itself an answer about the
      // board, so it goes through the same membership check as the API
      const known = ID_RE.test(id) && (await canSeeBoard(req.user, id));
      // one board, one editor: a drawDB board opened at the Excalidraw path
      // moves to the editor that can actually save it
      if (known && boardTypeOf(await readMeta(id)) === BOARD_TYPE_DRAWDB) {
        return redirect(res, `/d/${encodeURIComponent(id)}`);
      }
      // the shell always renders; 404 tells the browser the board is missing.
      // The theme is chosen by the browser, so the shell is theme-neutral.
      const html = await readFile(join(APP_DIR, "index.html"), "utf8");
      return send(res, known ? 200 : 404, html, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-cache",
      });
    }
    if (path === "/new" || path === "/new/") {
      if (await serveFile(req, res, shell)) return;
    }
    return send(res, 404, notFoundPage(path), { "Content-Type": "text/html; charset=utf-8" });
  } catch (error) {
    // A URIError here is a malformed target, not our bug: answer 400 instead
    // of turning it into a 500 (and never let it escape as a rejection).
    const malformed = error instanceof URIError || error?.code === "ERR_INVALID_URL";
    const status = malformed ? 400 : error?.status || 500;
    log(malformed ? "bad request url" : "error", method, path, error?.message);
    if (!res.headersSent) fail(res, status, malformed ? "malformed URL" : error?.message || "internal error");
    else res.end();
  }
}

/*
 * createServer does not await an async listener: a rejection it returns is an
 * unhandled rejection, which Node turns into a process exit. Hand the work to
 * a promise whose rejection is always answered here instead.
 */
const server = createServer((req, res) => {
  handleRequest(req, res).catch((error) => {
    log("request handler crashed", req.method, req.url, error?.stack || error?.message);
    try {
      if (!res.headersSent) fail(res, 500, "internal error");
      else res.end();
    } catch {
      /* the socket is already gone */
    }
  });
});

async function handleUpgrade(request, socket, head) {
  // the same rule as the API, checked before the board id: a tab that cannot
  // identify itself has no business joining a live room either
  request.user = identity.resolveUser(request);
  // a page on another origin must not open a live socket with this visitor's
  // cookies; same answer as a cross-origin POST
  if (!originAllowed(request)) {
    socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
    socket.destroy();
    return;
  }
  if (identity.required && isAnonymous(request.user)) {
    socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
    socket.destroy();
    return;
  }

  let id = null;
  try {
    const match = new URL(request.url, "http://localhost").pathname.match(/^\/ws\/board\/([^/]+)$/);
    if (match) id = decodeURIComponent(match[1]);
  } catch {
    id = null;
  }
  if (!id || !ID_RE.test(id)) {
    // answer the handshake instead of dropping it silently: a malformed path is
    // the caller's mistake, and a 400 is far easier to see in a log than a reset
    socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
    socket.destroy();
    return;
  }
  // a socket both reads and writes the board, so it needs the same membership
  // as the API: another room's board is answered 404, exactly like HTTP
  try {
    if (!(await canSeeBoard(request.user, id))) {
      socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      socket.destroy();
      return;
    }
  } catch (error) {
    log("upgrade membership check failed", id, error?.message);
    socket.destroy();
    return;
  }
  live.handleUpgrade(request, socket, head, (ws) => live.emit("connection", ws, request, id));
}

/*
 * Same guard as the request path: an upgrade listener that returns a rejected
 * promise would otherwise crash the process. Answer the handshake and close.
 */
server.on("upgrade", (request, socket, head) => {
  handleUpgrade(request, socket, head).catch((error) => {
    log("upgrade handler crashed", request.url, error?.stack || error?.message);
    try {
      if (!socket.destroyed) {
        socket.write("HTTP/1.1 500 Internal Server Error\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
        socket.destroy();
      }
    } catch {
      /* the socket is already gone */
    }
  });
});

/* ----------------------------------------------------- build-time precompress */

/**
 * `node server.mjs --precompress <dir>` writes `<file>.br` and `<file>.gz` next
 * to every text asset, so the runtime never brotli-compresses the SPA bundle.
 * The image build runs it once; serveFile prefers those files while fresh.
 */
async function precompress(dir) {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  let written = 0;
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath ?? dir, entry.name);
    if (!COMPRESSIBLE.has(extname(file).toLowerCase())) continue;
    const info = await stat(file);
    if (info.size < COMPRESS_MIN) continue;
    const body = await readFile(file);
    for (const encoding of ["br", "gzip"]) {
      const made = await compressBody(encoding, body, info.size);
      if (made.length >= body.length) continue;
      await writeFile(file + (encoding === "br" ? ".br" : ".gz"), made);
      written += 1;
    }
  }
  log(`precompressed ${written} file(s) under ${dir}`);
}

const precompressAt = process.argv.indexOf("--precompress");
if (precompressAt !== -1) {
  await precompress(resolve(process.argv[precompressAt + 1] || "dist"));
  process.exit(0);
}

async function boot() {
  log(`build ${BUILD.commit} (${BUILD.date})`);
  log(identity.describe());
  if (identity.warning) log(identity.warning); // a trusted range that also covers the LAN
  // one line so an operator can see the CSRF allowlist that is actually in force
  if (ALLOWED_ORIGINS.size) log(`origins ${[...ALLOWED_ORIGINS].join(" ")}`);
  await dbStore.init().catch((error) => {
    log("database unavailable:", error?.message);
    throw error;
  });
  // the old JSON sidecars are imported once, in one transaction, and only read
  const imported = await dbStore.importLegacy(DATA_DIR).catch((error) => {
    log("metadata import failed:", error?.message);
    throw error;
  });
  if (imported) log("metadata: imported the legacy JSON files into the database");
  // a crashed writer's temps must go before anything lists or saves boards
  await sweepAllSceneTemps().catch((error) => log("temp sweep failed:", error?.message));
  // flat history from older releases becomes the two gzip tiers, once
  await migrateAllHistories().catch((error) => log("history migrate failed:", error?.message));
  // rooms arrive with this release: the first boot files every board and group
  // it finds in the default room, so nothing turns invisible on the way up
  await migrateRooms().catch((error) => log("rooms migrate failed:", error?.message));
  // a board keeps one group now: trim the sidecars the many-to-many release wrote
  await migrateBoardGroups().catch((error) => log("group migrate failed:", error?.message));
  // categories are per room: file every global group in the room that uses it
  await migrateRoomCategories().catch((error) => log("group room migrate failed:", error?.message));
  await migrateRoomlessBoards().catch((error) => log("roomless board migrate failed:", error?.message));
  server.listen(PORT, "0.0.0.0", () => {
    log(`boards server on :${PORT}`);
    log(`data   ${DATA_DIR}`);
    log(`db     ${dbStore.databaseUrlFor(DATA_DIR).replace(/\/\/[^/]*@/, "//***@")}`);
    log(`app    ${APP_DIR}`);
    log(`gallery ${GALLERY_DIR}` + (GALLERY_BUILD_AVAILABLE ? ` (rebuilds via ${GALLERY_BUILD})` : ""));
  });
}

await boot();

