#!/usr/bin/env node
/**
 * gallery/build.mjs — turn a folder of board folders into a browsable catalog.
 *
 * Why this exists: the self-hosted Excalidraw image is a static frontend with no
 * storage of its own. Boards live as folders on disk; this script is the missing
 * "index": it scans gallery/scenes/, renders a PNG preview of each board, and
 * writes a static gallery page next to the app.
 *
 * Usage
 *   node gallery/build.mjs              # render missing/stale thumbnails, write site/
 *   node gallery/build.mjs --force      # re-render every thumbnail
 *   node gallery/build.mjs --no-render  # catalog only (thumbnails must exist)
 *   SCENES_DIR=/tmp/x SITE_DIR=/tmp/y node gallery/build.mjs --no-render
 *
 * Per-board metadata
 *   gallery/scenes/boards.db            the live source: Board + BoardCategory
 *   gallery/scenes/<id>/meta.json       legacy import-only fallback
 *   The catalogue reads the database read-only (the same rows app/db.mjs owns)
 *   so a board created after the JSON import still has its title, type, room and
 *   group. Without either, the title is derived from the folder name.
 *
 * Board layout (one folder per board, written by app/server.mjs)
 *   <scenes>/<id>/scene.excalidraw            the board
 *   <scenes>/<id>/meta.json                   optional sidecar
 *   <scenes>/<id>/history/<stamp>.excalidraw  saved snapshots — never scanned
 *
 * Old flat boards (`<scenes>/<id>.excalidraw` + `<id>.meta.json`) are still
 * picked up so a never-migrated board does not vanish from the catalogue.
 *
 * Output (gallery/site/, mounted read-only at /site in the container)
 *   index.html            catalog page
 *   manifest.json         the same data, machine readable
 *   thumbs/<slug>.png     preview images
 *   scenes/<slug>.excalidraw   copies the app downloads / deep-links to
 */

import { DatabaseSync } from "node:sqlite";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { renderPage } from "./page.mjs";
import { spawn } from "node:child_process";
import { basename, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = resolve(fileURLToPath(import.meta.url), "..");
const ROOT = resolve(HERE, "..");
/* Both roots are overridable so a test can build a throwaway catalog. */
const SCENES = resolve(process.env.SCENES_DIR || join(HERE, "scenes"));
const SITE = resolve(process.env.SITE_DIR || join(HERE, "site"));
const THUMBS = join(SITE, "thumbs");
const OUT_SCENES = join(SITE, "scenes");
/* The brand marks live in the repo so both the SPA and this catalogue can use
   them; copied into the site on every build because the site is disposable. */
const LOGO_DIR = resolve(process.env.LOGO_DIR || join(ROOT, "assets", "logo"));
const LOGO_FILES = ["logo-32.png", "logo-64.png", "logo-180.png"];

const CLI = process.env.EXCALIDRAW_BIN || "excalidraw";
const FORCE = process.argv.includes("--force");
const NO_RENDER = process.argv.includes("--no-render");
const CONCURRENCY = Number(process.env.RENDER_CONCURRENCY || 2);
const THUMB_MAX_WIDTH = Number(process.env.THUMB_MAX_WIDTH || 1100);

/** Anything older than this is not a real "last edited" stamp (epoch ms). */
const MIN_PLAUSIBLE_MS = Date.UTC(2020, 0, 1);

/* --------------------------------------------------------------- utilities */

const pad = (n) => String(n).padStart(2, "0");

function slugify(name) {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** "inventory-board-2026-11-24" -> "Inventory board 2026 11 24" (readable fallback) */
function humanize(slug) {
  const words = slug.split("-").filter(Boolean);
  return words
    .map((w, i) => (i === 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w))
    .join(" ");
}

function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** Read width/height straight out of a PNG's IHDR chunk. */
function pngSize(file) {
  try {
    const b = readFileSync(file);
    if (b.length < 24 || b.toString("ascii", 12, 16) !== "IHDR") return null;
    return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ scenes */

function readMetaFile(metaPath) {
  if (!existsSync(metaPath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(metaPath, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch (error) {
    process.stderr.write(`  ! ignoring bad ${basename(metaPath)}: ${error.message}\n`);
    return {};
  }
}

/**
 * The one group a board is filed under, read from its sidecar: `groupId` is the
 * stored form, and a sidecar the many-to-many release wrote still carries
 * `groupIds` — the first id of it is the one the server would keep.
 */
function sceneGroupId(meta) {
  const ids = Array.isArray(meta && meta.groupIds) ? meta.groupIds : [];
  const first = ids.find((id) => typeof id === "string" && id);
  if (first) return first;
  return meta && typeof meta.groupId === "string" ? meta.groupId : "";
}

function isDirectory(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Read the catalogue-facing columns once, read-only. `meta.json` is import-only
 * after the SQLite release, so a fresh board has no sidecar to read.
 */
let dbMetaCache;
function databaseMeta() {
  if (dbMetaCache !== undefined) return dbMetaCache;
  dbMetaCache = new Map();
  const path = join(SCENES, "boards.db");
  if (!existsSync(path)) return dbMetaCache;
  let db;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    const links = new Map();
    for (const link of db.prepare('SELECT boardId, categoryId FROM "BoardCategory" ORDER BY createdAt ASC').all()) {
      if (!links.has(link.boardId)) links.set(link.boardId, link.categoryId);
    }
    for (const row of db.prepare('SELECT id, title, subtitle, tags, type, roomId, updatedByName FROM "Board"').all()) {
      const meta = {};
      if (row.title) meta.title = row.title;
      if (row.subtitle) meta.subtitle = row.subtitle;
      if (row.tags) {
        try {
          const tags = JSON.parse(row.tags);
          if (Array.isArray(tags) && tags.length) meta.tags = tags.map(String);
        } catch {
          /* a broken tags column reads as none */
        }
      }
      if (row.type) meta.type = row.type;
      if (row.roomId) meta.roomId = row.roomId;
      if (row.updatedByName) meta.updatedBy = { name: row.updatedByName };
      if (links.has(row.id)) meta.groupId = links.get(row.id);
      dbMetaCache.set(row.id, meta);
    }
  } catch (error) {
    process.stderr.write(`  ! boards.db unreadable, falling back to meta.json: ${error.message}\n`);
  } finally {
    db?.close();
  }
  return dbMetaCache;
}

function collectScenes() {
  if (!existsSync(SCENES)) {
    // first boot of a fresh install: nothing mounted/created yet, which is the
    // same as an empty library — the empty catalogue below is the answer
    process.stderr.write(`scenes folder not found, treating as empty: ${SCENES}\n`);
    return [];
  }
  const names = readdirSync(SCENES).sort();
  const scenes = [];
  const ids = new Set();
  const slugs = new Map();

  const add = (id, path, metaPath) => {
    if (!id || ids.has(id)) return;
    const slug = slugify(id) || "scene";
    if (slugs.has(slug)) {
      process.stderr.write(`  ! skipping ${id}: slug ${slug} already used by ${slugs.get(slug)}\n`);
      return;
    }
    ids.add(id);
    slugs.set(slug, id);
    // the database wins for every field it has; the sidecar remains a fallback
    // for a data folder that has never been through the importer
    const meta = { ...readMetaFile(metaPath), ...(databaseMeta().get(id) || {}) };
    scenes.push({ id, file: path, path, slug, meta });
  };

  // Current layout: <scenes>/<id>/scene.excalidraw. Snapshots live in
  // <id>/history/, one level below the file we read, so they are never scanned.
  for (const name of names) {
    if (name.startsWith(".")) continue;
    const dir = join(SCENES, name);
    if (!isDirectory(dir)) continue;
    const scene = join(dir, "scene.excalidraw");
    if (existsSync(scene)) add(name, scene, join(dir, "meta.json"));
  }

  // Legacy flat layout: <scenes>/<id>.excalidraw, still read by the server
  // until that board's next save moves it into a folder.
  for (const name of names) {
    if (name.startsWith(".") || extname(name) !== ".excalidraw") continue;
    const id = basename(name, ".excalidraw");
    const file = join(SCENES, name);
    let isFile = false;
    try {
      isFile = statSync(file).isFile();
    } catch {
      /* dangling entry */
    }
    if (isFile) add(id, file, join(SCENES, `${id}.meta.json`));
  }

  // A sidecar whose scene is gone is ignored, but it lingers on disk — say so
  // instead of leaving a puzzle.
  for (const name of names) {
    if (name.startsWith(".") || !name.endsWith(".meta.json")) continue;
    const id = name.slice(0, -".meta.json".length);
    if (!ids.has(id)) {
      process.stderr.write(`  ! orphan ${name}: no ${id}/scene.excalidraw and no ${id}.excalidraw (ignored)\n`);
    }
  }

  return scenes;
}

function describeScene(scene) {
  const raw = JSON.parse(readFileSync(scene.path, "utf8"));
  const elements = Array.isArray(raw.elements) ? raw.elements : [];
  const live = elements.filter((el) => !el.isDeleted);
  const frames = live.filter((el) => el.type === "frame").length;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const el of live) {
    minX = Math.min(minX, el.x ?? 0);
    minY = Math.min(minY, el.y ?? 0);
    maxX = Math.max(maxX, (el.x ?? 0) + (el.width ?? 0));
    maxY = Math.max(maxY, (el.y ?? 0) + (el.height ?? 0));
  }
  const hasBox = Number.isFinite(minX) && Number.isFinite(maxX);

  // Older boards carry `updated: 0` (or a seconds-based value), which would
  // render as "1 Jan 1970". Only trust element timestamps that look like
  // epoch milliseconds; otherwise fall back to the file's own mtime.
  const stamps = live
    .map((el) => el.updated ?? 0)
    .filter((t) => t >= MIN_PLAUSIBLE_MS);
  const updated = stamps.length ? Math.max(...stamps) : 0;

  return {
    elements: live.length,
    frames,
    width: hasBox ? Math.round(maxX - minX) : 0,
    height: hasBox ? Math.round(maxY - minY) : 0,
    size: statSync(scene.path).size,
    updated: updated || statSync(scene.path).mtimeMs,
  };
}

// How much of the bento grid a board deserves: a busy board or a big canvas
// gets the wide/large tile, a tall board gets the extra row. Only the bento
// layout reads data-weight, so this never changes the card or list view.
const WEIGHT_LARGE_ELEMENTS = 60;
const WEIGHT_LARGE_AREA = 1500000;
const WEIGHT_WIDE_ELEMENTS = 25;
const WEIGHT_WIDE_AREA = 600000;
const WEIGHT_TALL_AREA = 250000;
const WEIGHT_TALL_RATIO = 1.6;

function sceneWeight(elements, width, height) {
  const count = Number(elements) || 0;
  const w = Math.max(0, Math.round(Number(width) || 0));
  const h = Math.max(0, Math.round(Number(height) || 0));
  const area = w * h;
  if (count >= WEIGHT_LARGE_ELEMENTS || area >= WEIGHT_LARGE_AREA) return "large";
  if (count >= WEIGHT_WIDE_ELEMENTS || area >= WEIGHT_WIDE_AREA) return "wide";
  if (h > w * WEIGHT_TALL_RATIO && area >= WEIGHT_TALL_AREA) return "tall";
  return "small";
}

/* --------------------------------------------------------------- rendering */

function runProcess(cmd, args) {
  return new Promise((resolvePromise) => {
    let stderr = "";
    let child;
    try {
      child = spawn(cmd, args, { stdio: ["ignore", "ignore", "pipe"] });
    } catch (error) {
      resolvePromise({ ok: false, error: error.message });
      return;
    }
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", (error) => resolvePromise({ ok: false, error: error.message }));
    child.on("close", (code) =>
      resolvePromise({
        ok: code === 0,
        error: code === 0 ? "" : stderr.trim().split("\n").slice(-4).join("\n"),
      }),
    );
  });
}

async function renderThumbnail(scene, thumbPath) {
  const sceneAge = statSync(scene.path).mtimeMs;
  // A drawDB board has no meaningful Excalidraw scene to render: the editor
  // uploads its own PNG, which is the thumbnail this catalogue shows.
  if (scene.meta && scene.meta.type === "drawdb") {
    const preview = join(dirname(scene.path), "drawdb-preview.png");
    if (existsSync(preview)) {
      copyFileSync(preview, thumbPath);
      return { ok: true, cached: false };
    }
    return { ok: false, cached: false, error: "drawDB preview not uploaded yet" };
  }
  if (!FORCE && existsSync(thumbPath) && statSync(thumbPath).mtimeMs >= sceneAge) {
    return { ok: true, cached: true };
  }
  if (NO_RENDER) {
    // --no-render never renders: it only reuses what the host already produced,
    // so a missing preview is "not yet", not a failure
    return { ok: existsSync(thumbPath), cached: true, skipped: true };
  }
  /* Render beside the final file and rename over it: a render killed halfway
     (Ctrl-C, a page closed under the CLI) must never leave a truncated PNG or a
     thumbnail that looks fresher than the board. The temp name lives in SITE,
     not THUMBS, so a concurrent build's orphan sweep cannot delete it. */
  const tmp = join(SITE, `.thumb-${process.pid}-${scene.slug}.png`);
  const result = await runProcess(CLI, [
    "render",
    scene.path,
    "--out",
    tmp,
    "--max-width",
    String(THUMB_MAX_WIDTH),
    "--padding",
    "28",
  ]);
  if (!result.ok) {
    rmSync(tmp, { force: true });
    return { ...result, cached: false };
  }
  renameSync(tmp, thumbPath);
  /* Stamp the PNG with the scene it was rendered from. If the board is saved
     again while the browser renders it, the scene ends up newer than the stamp
     and the next run renders it again — otherwise the picture of an older state
     would count as fresh forever. */
  try {
    utimesSync(thumbPath, new Date(), new Date(Math.ceil(sceneAge)));
  } catch {
    /* the round-to-ms stamp is a nicety; the PNG itself is already correct */
  }
  return { ...result, cached: false };
}

/** Write a page atomically so a reader never opens a half-written file. */
function writeAtomic(file, data) {
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, data);
  renameSync(tmp, file);
}

/** Small worker pool so a handful of boards renders without spawning all at once. */
async function mapWithLimit(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}


/* -------------------------------------------------------------------- main */

/* The room palette, mirroring app/server.mjs: a colour it does not know is not
 * a colour this page can paint. */
const ROOM_COLORS = ["violet", "blue", "teal", "amber", "rose", "slate"];
const ROOM_ID_RE = /^room_[0-9a-f]{8}$/;

/*
 * Rooms in the static page.
 *
 * `.rooms.json` sits next to the scenes and belongs to the rooms API; the build
 * runs offline, so it reads the file directly. The page it writes is the page the
 * everyone room would get — a static copy may only ever show what anybody may
 * see — while manifest.json keeps every board, because app/server.mjs filters it
 * per request and renders the other rooms from the same template.
 */
function readRoomsFile() {
  try {
    const parsed = JSON.parse(readFileSync(join(SCENES, ".rooms.json"), "utf8"));
    const rooms = Array.isArray(parsed?.rooms) ? parsed.rooms : [];
    return rooms.filter((room) => room && ROOM_ID_RE.test(String(room.id || "")));
  } catch {
    return []; // no rooms yet: the page simply has no switcher
  }
}

function catalogueForRoom(entries) {
  const rooms = readRoomsFile();
  if (rooms.length === 0) return { room: null, roomId: "", rooms: [], context: null };

  const known = new Set(rooms.map((room) => room.id));
  const fallback = rooms.find((room) => room.everyone) || rooms[0];
  const counts = new Map();
  for (const entry of entries) {
    // a board filed in a room that no longer exists belongs to the default room,
    // exactly as the API answers for it
    if (!known.has(entry.roomId)) entry.roomId = fallback.id;
    counts.set(entry.roomId, (counts.get(entry.roomId) || 0) + 1);
  }

  const views = rooms.map((room) => ({
    id: room.id,
    name: typeof room.name === "string" && room.name.trim() ? room.name.trim() : "ห้อง",
    color: ROOM_COLORS.includes(room.color) ? room.color : "violet",
    everyone: Boolean(room.everyone),
    role: "owner",
    boardCount: counts.get(room.id) || 0,
  }));

  return {
    room: fallback,
    roomId: fallback.id,
    rooms: views,
    context: { rooms: views, roomId: fallback.id, noneMode: true, canManage: true, me: null },
  };
}

async function main() {
  mkdirSync(THUMBS, { recursive: true });
  mkdirSync(OUT_SCENES, { recursive: true });
  for (const name of LOGO_FILES) {
    const from = join(LOGO_DIR, name);
    if (existsSync(from)) copyFileSync(from, join(SITE, name));
  }

  const scenes = collectScenes();
  if (scenes.length === 0) {
    // a brand-new install has no boards yet: write the empty catalogue instead
    // of failing, so / is a page with a "+ กระดานใหม่" button and not a 404
    process.stderr.write(`no boards in ${SCENES} yet (expected <id>/scene.excalidraw)\n`);
  }

  // Drop thumbnails/copies whose source scene no longer exists. Only the files
  // this build owns are swept: `.thumb-*.png` in SITE belong to a render that
  // may still be running (the watcher plus a container rebuild can overlap).
  const keepPng = new Set(scenes.map((s) => `${s.slug}.png`));
  for (const file of readdirSync(THUMBS)) {
    if (!file.endsWith(".png") || keepPng.has(file)) continue;
    rmSync(join(THUMBS, file), { force: true });
  }
  const keepScene = new Set(scenes.map((s) => `${s.slug}.excalidraw`));
  for (const file of readdirSync(OUT_SCENES)) {
    if (!file.endsWith(".excalidraw") || keepScene.has(file)) continue;
    rmSync(join(OUT_SCENES, file), { force: true });
  }
  // A render that died before its rename leaves one of these behind; they are
  // invisible to the page but should not pile up in the site root.
  for (const file of readdirSync(SITE)) {
    if (!file.startsWith(".thumb-")) continue;
    const path = join(SITE, file);
    if (Date.now() - statSync(path).mtimeMs > 10 * 60_000) rmSync(path, { force: true });
  }

  process.stdout.write(`building ${scenes.length} board(s) from ${SCENES}\n`);

  const rendered = await mapWithLimit(scenes, CONCURRENCY, async (scene) => {
    const info = describeScene(scene);
    const thumbPath = join(THUMBS, `${scene.slug}.png`);
    const result = await renderThumbnail(scene, thumbPath);
    if (!result.ok && result.skipped) {
      process.stdout.write(`  · ${scene.slug} (no preview yet)\n`);
    } else if (!result.ok) {
      process.stdout.write(`  ! ${scene.slug}: thumbnail failed — ${result.error || "unknown"}\n`);
    } else {
      process.stdout.write(`  ${result.cached ? "=" : "✓"} ${scene.slug}\n`);
    }
    copyFileSync(scene.path, join(OUT_SCENES, `${scene.slug}.excalidraw`));
    return { scene, info, thumb: result.ok && existsSync(thumbPath) };
  });

  const entries = rendered
    .map(({ scene, info, thumb }) => {
      const file = join(THUMBS, `${scene.slug}.png`);
      const px = thumb ? pngSize(file) : null;
      const groupId = sceneGroupId(scene.meta);
      const isDrawdb = scene.meta.type === "drawdb";
      // The placeholder scene is only there so listBoards() finds the folder;
      // show the real drawDB document's size/date when it exists.
      let metaSize = info.size;
      let metaUpdated = info.updated;
      if (isDrawdb) {
        try {
          const diagram = statSync(join(dirname(scene.path), "drawdb.json"));
          metaSize = diagram.size;
          metaUpdated = diagram.mtimeMs;
        } catch {
          /* never saved yet */
        }
      }
      return {
        id: scene.id,
        slug: scene.slug,
        title: scene.meta.title || humanize(scene.slug),
        subtitle: scene.meta.subtitle || "",
        tags: scene.meta.tags || [],
        // meta.json may remember the board's one group; the API is
        // authoritative, this only avoids a flash of "ไม่มีกลุ่ม" on first paint
        groupId,
        // []/[id] so a card written by an older page still reads a membership
        groupIds: groupId ? [groupId] : [],
        elements: info.elements,
        frames: info.frames,
        // scene bounds, not the preview bitmap's pixels: every thumb is the
        // same width, so the PNG size said nothing about the drawing
        width: info.width,
        height: info.height,
        thumbWidth: px?.width || 0,
        thumbHeight: px?.height || 0,
        // the bento span follows the scene itself, not the thumbnail bitmap:
        // every thumb is the same size, so it would weigh them all alike
        weight: sceneWeight(isDrawdb ? 0 : info.elements, info.width, info.height),
        size: metaSize,
        sizeLabel: formatBytes(metaSize),
        updated: metaUpdated,
        // who saved last, when meta.json remembers it (null for anonymous saves)
        updatedBy: typeof scene.meta.updatedBy?.name === "string" ? scene.meta.updatedBy.name : null,
        type: isDrawdb ? "drawdb" : "excalidraw",
        // hint only: app/server.mjs re-reads the sidecar and decides per request
        roomId: typeof scene.meta.roomId === "string" ? scene.meta.roomId : "",
        thumb,
        mtime: Math.round(statSync(scene.path).mtimeMs),
      };
    })
    // newest first, then a stable tiebreak so a rebuild never reshuffles cards
    // that were saved in the same minute
    .sort((a, b) => b.updated - a.updated || a.title.localeCompare(b.title, "th"));

  const generatedAt = new Date().toLocaleString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

  // Phase B: the catalogue is one room per page. The build writes the page the
  // everyone room would get — that is the only room a static copy may show — and
  // the manifest behind it keeps every board, because app/server.mjs filters it
  // per request for the other rooms. `mtime` stays in the manifest: it is the
  // cache-buster on the preview URL.
  const catalogue = catalogueForRoom(entries);
  const pageEntries = catalogue.room ? entries.filter((entry) => entry.roomId === catalogue.roomId) : entries;
  writeAtomic(join(SITE, "index.html"), renderPage(pageEntries, generatedAt, catalogue.context));
  writeAtomic(
    join(SITE, "manifest.json"),
    `${JSON.stringify({ generatedAt, rooms: catalogue.room ? catalogue.rooms : [], boards: entries }, null, 2)}\n`,
  );

  const failed = entries.filter((e) => !e.thumb).length;
  process.stdout.write(
    `\n${entries.length} board(s) → ${join(SITE, "index.html")}` +
      `${failed ? ` (${failed} without preview)` : ""}\n`,
  );
}

try {
  await main();
} catch (error) {
  process.stderr.write(`error: ${error.message}\n`);
  process.exit(1);
}
