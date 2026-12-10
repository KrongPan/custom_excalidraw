// drawDB boards: one server-side diagram document per board, versioned so two
// tabs cannot silently overwrite each other. The same directory also holds a
// PNG preview and a small gzipped history, so a restored snapshot is a normal
// save that the open editor reloads.
import { mkdir, readFile, readdir, rm, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";

export const BOARD_TYPE_EXCALIDRAW = "excalidraw";
export const BOARD_TYPE_DRAWDB = "drawdb";
export const BOARD_TYPES = Object.freeze([
  BOARD_TYPE_EXCALIDRAW,
  BOARD_TYPE_DRAWDB,
]);

const DIAGRAM_FILE = "drawdb.json";
const PREVIEW_FILE = "drawdb-preview.png";
const CHANGES_DIR = "history/drawdb-changes";
const DAILY_DIR = "history/drawdb-daily";

const MAX_DIAGRAM_BYTES = 20 * 1024 * 1024;
const MAX_PREVIEW_BYTES = 5 * 1024 * 1024;
const CHANGE_INTERVAL_MS = 30_000;
const CHANGE_KEEP = 50;
const DAILY_KEEP_MS = 30 * 24 * 60 * 60 * 1000;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function normalizeBoardType(value) {
  if (value === BOARD_TYPE_DRAWDB) return BOARD_TYPE_DRAWDB;
  if (value === BOARD_TYPE_EXCALIDRAW) return BOARD_TYPE_EXCALIDRAW;
  return null;
}

// Boards written before types existed are Excalidraw boards.
export function boardTypeOf(meta) {
  return meta?.type === BOARD_TYPE_DRAWDB
    ? BOARD_TYPE_DRAWDB
    : BOARD_TYPE_EXCALIDRAW;
}

export class DiagramError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function bad(status, message) {
  throw new DiagramError(status, message);
}

export function placeholderPreviewSvg(title = "drawDB") {
  const safe = String(title)
    .replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
    .slice(0, 80);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400" viewBox="0 0 640 400">
  <rect width="640" height="400" fill="#f7f8fc"/>
  <g fill="none" stroke="#4a5bd6" stroke-width="8" stroke-linecap="round">
    <ellipse cx="320" cy="145" rx="58" ry="20" fill="#e7e9fb"/>
    <path d="M262 145v80M378 145v80"/>
    <ellipse cx="320" cy="225" rx="58" ry="20" fill="#e7e9fb"/>
    <path d="M262 185v80M378 185v80"/>
    <ellipse cx="320" cy="265" rx="58" ry="20" fill="#e7e9fb"/>
  </g>
  <text x="320" y="330" text-anchor="middle" fill="#5b6070" font-family="system-ui, sans-serif" font-size="20">${safe}</text>
</svg>`;
}

export function createDrawdbBoards({ dataDir, withBoardLock, writeAtomic, readMeta, readVersion, writeVersion }) {
  const boardDir = (id) => join(dataDir, id);
  const diagramPath = (id) => join(boardDir(id), DIAGRAM_FILE);
  const previewPath = (id) => join(boardDir(id), PREVIEW_FILE);
  const lastChangeAt = new Map();

  async function readEnvelope(id) {
    let raw;
    try {
      raw = await readFile(diagramPath(id), "utf8");
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
    try {
      const env = JSON.parse(raw);
      // Older files carry `version` here. It is read once by the database
      // import and ignored afterwards; the optimistic-lock version lives in
      // the Board row now.
      if (env && env.diagram && typeof env.diagram === "object") return env;
    } catch {
      // A torn or hand-edited file must not take the board down; the next save
      // starts from the database's version and the history still has the old
      // snapshots.
    }
    return null;
  }

  function validateDiagram(diagram) {
    if (!diagram || typeof diagram !== "object" || Array.isArray(diagram)) {
      bad(400, "diagram must be an object");
    }
    if (!Array.isArray(diagram.tables) || diagram.tables.length > 5000) {
      bad(400, "diagram.tables must be an array");
    }
    if (!Array.isArray(diagram.references) || diagram.references.length > 5000) {
      bad(400, "diagram.references must be an array");
    }
    for (const table of diagram.tables) {
      if (!table || typeof table !== "object" || Array.isArray(table)) {
        bad(400, "diagram.tables entries must be objects");
      }
    }
    return diagram;
  }

  async function readDiagram(id) {
    const [env, version] = await Promise.all([readEnvelope(id), readVersion(id)]);
    if (!env) return { version, updatedAt: null, updatedBy: null, diagram: null };
    return {
      version,
      updatedAt: env.updatedAt ?? null,
      updatedBy: env.updatedBy ?? null,
      diagram: env.diagram,
    };
  }

  async function saveDiagram(id, expectedVersion, diagram, actor) {
    validateDiagram(diagram);
    const serialized = JSON.stringify(diagram);
    if (Buffer.byteLength(serialized) > MAX_DIAGRAM_BYTES) {
      bad(413, "diagram is too large");
    }

    return withBoardLock(id, async () => {
      const currentVersion = await readVersion(id);
      if (expectedVersion !== currentVersion) {
        return { conflict: true, version: currentVersion };
      }
      const nextVersion = currentVersion + 1;
      const envelope = {
        updatedAt: new Date().toISOString(),
        updatedBy: actor ?? null,
        diagram,
      };
      await mkdir(boardDir(id), { recursive: true });
      await writeAtomic(diagramPath(id), JSON.stringify(envelope));
      await writeVersion(id, nextVersion);
      await recordSnapshot(id, diagram).catch((error) => {
        console.error("drawdb history:", error.message);
      });
      return {
        conflict: false,
        version: nextVersion,
        updatedAt: envelope.updatedAt,
      };
    });
  }

  async function writePreview(id, buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      bad(400, "preview body is empty");
    }
    if (buffer.length > MAX_PREVIEW_BYTES) bad(413, "preview is too large");
    if (!buffer.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
      bad(415, "preview must be a PNG");
    }
    await mkdir(boardDir(id), { recursive: true });
    await writeAtomic(previewPath(id), buffer);
  }

  async function readPreview(id) {
    try {
      return await readFile(previewPath(id));
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  }

  async function previewTitle(id) {
    try {
      const meta = await readMeta(id);
      return meta?.title || id;
    } catch {
      return id;
    }
  }

  async function latestChangeMs(id) {
    try {
      const names = await readdir(join(boardDir(id), CHANGES_DIR));
      let latest = 0;
      for (const name of names) {
        const info = await stat(join(boardDir(id), CHANGES_DIR, name));
        if (info.mtimeMs > latest) latest = info.mtimeMs;
      }
      return latest;
    } catch {
      return 0;
    }
  }

  function snapshotName(now) {
    return `change-${new Date(now).toISOString().replace(/[:.]/g, "-")}.json.gz`;
  }

  async function recordSnapshot(id, diagram) {
    const now = Date.now();
    const changes = join(boardDir(id), CHANGES_DIR);
    const daily = join(boardDir(id), DAILY_DIR);
    await mkdir(changes, { recursive: true });
    await mkdir(daily, { recursive: true });
    const compressed = gzipSync(JSON.stringify(diagram));

    const previous = lastChangeAt.get(id) || 0;
    const latest = previous || (await latestChangeMs(id));
    if (!latest || now - latest >= CHANGE_INTERVAL_MS) {
      await writeAtomic(join(changes, snapshotName(now)), compressed);
      lastChangeAt.set(id, now);
    }

    // One snapshot per hour keeps a day of edits browsable without a chain of
    // hundreds of files when autosave runs the whole afternoon.
    const hour = new Date(now).toISOString().slice(0, 13);
    const dailyFile = join(daily, `drawdb-${hour}.json.gz`);
    try {
      await stat(dailyFile);
    } catch {
      await writeAtomic(dailyFile, compressed);
    }
    await pruneHistory(id);
  }

  async function pruneHistory(id) {
    const changes = join(boardDir(id), CHANGES_DIR);
    const daily = join(boardDir(id), DAILY_DIR);
    const now = Date.now();
    for (const [dir, keep] of [
      [changes, CHANGE_KEEP],
      [daily, Infinity],
    ]) {
      let names;
      try {
        names = await readdir(dir);
      } catch {
        continue;
      }
      const files = [];
      for (const name of names) {
        if (!/^[A-Za-z0-9._-]+\.json\.gz$/.test(name)) continue;
        const path = join(dir, name);
        const info = await stat(path);
        files.push({ path, mtimeMs: info.mtimeMs });
      }
      files.sort((a, b) => b.mtimeMs - a.mtimeMs);
      for (const [index, file] of files.entries()) {
        const tooMany = index >= keep;
        const tooOld = dir === daily && now - file.mtimeMs > DAILY_KEEP_MS;
        if (tooMany || tooOld) await rm(file.path, { force: true });
      }
    }
  }

  function safeSnapshotName(name) {
    return (
      typeof name === "string" &&
      /^[A-Za-z0-9._-]+\.json\.gz$/.test(name) &&
      basename(name) === name
    );
  }

  async function listSnapshots(id) {
    const out = { changes: [], daily: [] };
    for (const [key, dir] of [
      ["changes", CHANGES_DIR],
      ["daily", DAILY_DIR],
    ]) {
      let names;
      try {
        names = await readdir(join(boardDir(id), dir));
      } catch {
        continue;
      }
      const rows = [];
      for (const name of names) {
        if (!safeSnapshotName(name)) continue;
        const info = await stat(join(boardDir(id), dir, name));
        rows.push({ name, at: new Date(info.mtimeMs).toISOString(), bytes: info.size });
      }
      rows.sort((a, b) => (a.at < b.at ? 1 : -1));
      out[key] = rows;
    }
    return out;
  }

  async function readSnapshot(id, name) {
    if (!safeSnapshotName(name)) bad(400, "bad snapshot name");
    for (const dir of [CHANGES_DIR, DAILY_DIR]) {
      try {
        const gz = await readFile(join(boardDir(id), dir, name));
        const parsed = JSON.parse(gunzipSync(gz).toString("utf8"));
        validateDiagram(parsed);
        return parsed;
      } catch (error) {
        if (error.code === "ENOENT") continue;
        if (error instanceof DiagramError) throw error;
        bad(400, "snapshot is not a diagram");
      }
    }
    bad(404, "snapshot not found");
  }

  async function restoreSnapshot(id, name, actor) {
    const diagram = await readSnapshot(id, name);
    return saveDiagram(id, await readVersion(id), diagram, actor);
  }

  return {
    read: readDiagram,
    save: saveDiagram,
    readEnvelope,
    writePreview,
    readPreview,
    previewTitle,
    listSnapshots,
    restoreSnapshot,
    placeholder: placeholderPreviewSvg,
  };
}
