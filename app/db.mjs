/**
 * db.mjs — the one module that talks to the database.
 *
 * Boards used to keep their metadata in JSON sidecars under DATA_DIR:
 * `.rooms.json`, each board's `meta.json`, each board's
 * `history/index.json`. Those files are imported once, never written again, so
 * a rollback to the previous image still finds them intact. Every metadata read
 * and write in server.mjs goes through this module; server.mjs never imports
 * Prisma.
 *
 * The scene JSON and the history .gz snapshots stay files on disk. A Board row
 * is only what meta.json used to hold.
 *
 * Portable by construction: the schema has no provider-specific column types,
 * ids are strings as before, dates are DateTime, and only init() issues the
 * SQLite PRAGMAs that the file provider needs (WAL and a busy timeout). Switching
 * to PostgreSQL is a provider line, a new DATABASE_URL and a new baseline
 * migration — see the README.
 */
import { PrismaClient } from "@prisma/client";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const IMPORT_MARKER = "legacy-json-v1";
const DEFAULT_ROOM_NAME = "ทั่วไป";
const ROOM_ID_RE = /^room_[0-9a-f]{8}$/;

const txStore = new AsyncLocalStorage();

/** The client a call must use: the open transaction, else the shared one. */
const client = () => txStore.getStore() || prisma;

let prisma = null;
let databaseUrl = null;
let initialised = null;

export function databaseUrlFor(dataDir) {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  return `file:${join(dataDir, "boards.db")}`;
}

function open() {
  if (prisma) return prisma;
  const url = databaseUrlFor(process.env.DATA_DIR || join(process.cwd(), "gallery", "scenes"));
  databaseUrl = url;
  prisma = new PrismaClient({ datasources: { db: { url } } });
  return prisma;
}

/**
 * Apply `prisma migrate deploy` when the client is pointed at a database that
 * has no tables yet. The container entrypoint runs the same command; doing it
 * here as well is what lets `node server.mjs` (tests, probes, a developer's
 * shell) start against a fresh DATA_DIR. It is a no-op once the schema exists.
 */
async function ensureSchema() {
  try {
    await prisma.$queryRawUnsafe('SELECT 1 FROM "Board" LIMIT 1');
    // a database written before tags existed has Board but no Tag; one written
    // before statuses has Tag but no Status
    await prisma.$queryRawUnsafe('SELECT 1 FROM "Tag" LIMIT 1');
    await prisma.$queryRawUnsafe('SELECT 1 FROM "Status" LIMIT 1');
    return;
  } catch {
    /* fresh or older database: fall through to the migration runner */
  }
  const here = dirname(fileURLToPath(import.meta.url));
  const cli = join(here, "node_modules", "prisma", "build", "index.js");
  if (!existsSync(cli)) throw new Error(`prisma CLI not found at ${cli}; run "prisma migrate deploy" first`);
  // the schema engine needs the database to itself; a live client holds it open
  await prisma.$disconnect();
  prisma = null;
  execFileSync(process.execPath, [cli, "migrate", "deploy"], {
    cwd: here,
    env: { ...process.env, DATABASE_URL: databaseUrl, PRISMA_HIDE_UPDATE_MESSAGE: "1" },
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
  });
  open();
}

/** Connect, put SQLite in the mode the volume needs, and prove it answers. */
export async function init() {
  if (initialised) return initialised;
  open();
  initialised = (async () => {
    await ensureSchema();
    if (databaseUrl.startsWith("file:")) {
      // WAL keeps catalogue reads from blocking a save and survives restarts;
      // the timeout turns a writer collision into a retry instead of SQLITE_BUSY.
      await prisma.$queryRawUnsafe("PRAGMA journal_mode=WAL"); // PRAGMA answers with a row
      await prisma.$queryRawUnsafe("PRAGMA busy_timeout=5000");
      // tag joins rely on ON DELETE CASCADE; SQLite leaves FKs off by default
      await prisma.$queryRawUnsafe("PRAGMA foreign_keys=ON");
    }
    await prisma.$queryRawUnsafe("SELECT 1");
  })();
  return initialised;
}

export async function close() {
  if (!prisma) return;
  await prisma.$disconnect();
  prisma = null;
  initialised = null;
}

/**
 * Run fn atomically. Nested calls join the transaction already open, so store
 * helpers can be called from inside without opening a second one.
 */
let writeQueue = Promise.resolve();

export async function transaction(fn) {
  if (txStore.getStore()) return fn(txStore.getStore());
  open();
  // SQLite has one writer. Prisma's interactive transactions queue on the single
  // connection anyway, and a burst that overflows that queue dies with a socket
  // timeout, so the queue is explicit here: one transaction at a time, in call
  // order, and every caller still gets its own commit or rollback.
  const run = () => prisma.$transaction((tx) => txStore.run(tx, () => fn(tx)));
  const result = writeQueue.then(run, run);
  writeQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

const iso = (value) => {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};
/** How many user rows one directory search may scan before it answers with what it has. */
const SEARCH_SCAN_LIMIT = 5000;
const text = (value, max = 100000) => (typeof value === "string" ? value : value == null ? null : String(value).slice(0, max));
/** Actor objects ride as JSON in their own column (SQLite has no Json object column here). */
const jsonText = (value, max = 1000) =>
  value == null ? null : (typeof value === "string" ? value : JSON.stringify(value)).slice(0, max);
/** A stored actor comes back as an object, whichever shape it was written in. */
const readActor = (value) => {
  if (!value) return undefined;
  if (typeof value === "object") return value;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" ? parsed : undefined;
  } catch {
    return undefined;
  }
};

/* ------------------------------------------------------------------- users */

/**
 * Record that identity saw this person. Called once per request at most; the
 * write is best effort and never blocks a response.
 */
export async function touchUser(user) {
  const id = text(user?.id, 200);
  if (!id) return;
  const name = text(user?.name, 80);
  const email = text(user?.email, 254);
  // a token without a name must not wipe one already stored, so absent fields
  // are left out of the update instead of written as null
  const fill = { ...(name ? { name } : {}), ...(email ? { email } : {}) };
  await client().user.upsert({
    where: { id },
    create: { id, name, email, lastSeenAt: new Date() },
    update: { ...fill, lastSeenAt: new Date() },
  });
}

/**
 * The people directory behind the room dialog's search box: everyone identity
 * has seen, matched on display name or email. `q` is expected to be already
 * trimmed and at least two characters; the caller decides that, because an
 * empty query would list the whole company.
 */
export async function searchUsers(q, limit = 10) {
  const needle = text(q, 254);
  if (!needle) return [];
  // SQLite's LIKE folding only covers ASCII, and "%" / "_" are wildcards there,
  // so the containment test runs here on literal text: case is folded per
  // character where its upper form is a single character (so Thai is untouched
  // and A/a match), and the scan is paged and bounded so a search can never
  // walk the whole user table.
  const fold = (value) =>
    String(value)
      .replace(/[a-z]/g, (ch) => ch.toUpperCase())
      .toLowerCase();
  const matches = (value) => typeof value === "string" && fold(value).includes(fold(needle));
  const rows = [];
  const pageSize = Math.max(limit * 4, 200);
  let cursor;
  for (let scanned = 0; scanned < SEARCH_SCAN_LIMIT && rows.length < limit; ) {
    const page = await client().user.findMany({
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      orderBy: [{ lastSeenAt: "desc" }, { id: "asc" }],
      take: pageSize,
    });
    if (!page.length) break;
    scanned += page.length;
    cursor = page[page.length - 1].id;
    for (const row of page) {
      if (rows.length >= limit) break;
      if (matches(row.name) || matches(row.email)) rows.push(row);
    }
    if (page.length < pageSize) break;
  }
  return rows.map((row) => ({ id: row.id, name: row.name || null, email: row.email || null }));
}

/** Names and emails for a room's member list, in one query. */
export async function usersByIds(ids, limit = 500) {
  const wanted = [...new Set((Array.isArray(ids) ? ids : []).map((id) => text(id, 200)).filter(Boolean))].slice(0, limit);
  if (!wanted.length) return [];
  const rows = await client().user.findMany({ where: { id: { in: wanted } }, take: limit });
  return rows.map((row) => ({ id: row.id, name: row.name || null, email: row.email || null }));
}

/* ----------------------------------------------------------------- boards */

const boardRow = (meta) => ({
  title: text(meta?.title, 120),
  subtitle: text(meta?.subtitle, 2000),
  tags: Array.isArray(meta?.tags) ? meta.tags.map(String) : undefined,
  roomId: text(meta?.roomId, 200),
  createdById: text(meta?.createdBy?.id, 200),
  createdByName: text(meta?.createdBy?.name, 80),
  updatedById: text(meta?.updatedBy?.id, 200),
  updatedByName: text(meta?.updatedBy?.name, 80),
  updatedBySoft: Boolean(meta?.updatedBy?.soft),
  // undefined keeps the current/default kind on a patch that does not name one
  type: meta?.type === "drawdb" ? "drawdb" : meta?.type === "excalidraw" ? "excalidraw" : undefined,
});

/** meta.json's shape, rebuilt from the row. The board's tags live in their own table. */
export async function getBoardMeta(id) {
  const db = client();
  const board = await db.board.findUnique({ where: { id } });
  if (!board) return {};
  const meta = {};
  if (board.title) meta.title = board.title;
  if (board.subtitle) meta.subtitle = board.subtitle;
  if (Array.isArray(board.tags) && board.tags.length) meta.tags = board.tags;
  if (board.roomId) meta.roomId = board.roomId;
  // the room and the status are what every board has, not annotations a clear
  // can drop: the meta always names them
  meta.statusId = board.statusId;
  if (board.createdById || board.createdByName) {
    meta.createdBy = { id: board.createdById || null, name: board.createdByName || null };
  }
  if (board.updatedById || board.updatedByName) {
    meta.updatedBy = {
      id: board.updatedById || null,
      name: board.updatedByName || null,
      ...(board.updatedBySoft ? { soft: true } : {}),
    };
  }
  // the column is non-null with an excalidraw default, so every legacy row reads
  // back as an Excalidraw board without a data migration
  meta.type = board.type === "drawdb" ? "drawdb" : "excalidraw";
  return meta;
}

/** The drawDB optimistic-lock counter: only this number lives in the database. */
export async function getDrawdbVersion(id) {
  const board = await client().board.findUnique({ where: { id }, select: { drawdbVersion: true } });
  return board?.drawdbVersion ?? 0;
}

/**
 * The open room every board without one is filed in. A database with no room at
 * all (a store used before the boot created one) gets the open default room on
 * the spot: a board always belongs somewhere.
 */
async function defaultRoomId(db = txStore.getStore() || client()) {
  const open = await db.room.findFirst({ where: { everyone: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true } });
  if (open) return open.id;
  const first = await db.room.findFirst({ orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true } });
  if (first) return first.id;
  const now = new Date();
  const room = { id: `room_${randomBytes(4).toString("hex")}`, name: DEFAULT_ROOM_NAME, color: "violet", everyone: true, createdAt: now, updatedAt: now };
  await db.room.create({ data: roomRow(room) });
  return room.id;
}

export async function setDrawdbVersion(id, version) {
  if (!Number.isInteger(version) || version < 0) throw new Error(`invalid drawDB version: ${version}`);
  await client().board.update({ where: { id }, data: { drawdbVersion: version } });
}

/** Write the metadata sidecar's contents (board status and tags are separate calls). */
export async function putBoardMeta(id, meta) {
  return transaction(async (tx) => {
    const db = tx || client();
    const row = boardRow(meta);
    const before = await db.board.findUnique({ where: { id }, select: { roomId: true, statusId: true } });
    // a board always has a status in its own room, so the status is part of the
    // same write: a brand-new board starts at its room's default, and a board
    // that moved into another room takes the new room's default, because the old
    // room's steps mean nothing there (see defaultStatusFor)
    let statusId = before?.statusId || null;
    const room = text(row.roomId, 200) || "";
    const moved = Boolean(before) && before.roomId !== room;
    if (room && (!before || moved || !statusId)) {
      statusId = await defaultStatusOrSeed(room, db);
    }
    // a board always belongs in a room. A write that names none leaves an
    // existing board where it is; a board that is new to the database joins the
    // open default room, exactly where the legacy import files such a board
    let roomId = room;
    if (!roomId) roomId = (before && before.roomId) || (await defaultRoomId(db)) || "";
    // whichever room the board ended up in has to give it a status
    if (!statusId && roomId) statusId = await defaultStatusOrSeed(roomId, db);
    // a board moved into another room carries nothing the old room defined: its
    // status became the new room's default above, and its tags stay behind
    const tags = moved ? undefined : row.tags;
    await db.board.upsert({
      where: { id },
      create: { id, ...row, roomId, tags, createdAt: new Date(), updatedAt: new Date(), statusId },
      update: { ...row, roomId, tags, updatedAt: new Date(), statusId },
    });
    await pruneBoardTags(id, before?.roomId);
  });
}

/**
 * Blank a board's sidecar but keep the row (and its history annotations). The
 * room and the status are what the board is, not annotations, so they stay.
 */
export async function clearBoardMeta(id) {
  return transaction(async () => {
    const db = client();
    await db.boardTag.deleteMany({ where: { boardId: id } });
    await db.board.updateMany({
      where: { id },
      data: {
        title: null,
        subtitle: null,
        tags: null,
        createdById: null,
        createdByName: null,
        updatedById: null,
        updatedByName: null,
        updatedBySoft: false,
      },
    });
  });
}

/** Remove a board's metadata row and every link that names it; answers its status id. */
export async function deleteBoardMeta(id) {
  return transaction(async () => {
    const db = client();
    const before = await db.board.findUnique({ where: { id }, select: { statusId: true } });
    await db.historyNote.deleteMany({ where: { boardId: id } });
    await db.board.deleteMany({ where: { id } });
    return before ? before.statusId : null;
  });
}

export async function listBoardIdsFromDb() {
  return (await client().board.findMany({ select: { id: true } })).map((row) => row.id);
}

/* -------------------------------------------------------------- statuses */

/**
 * The statuses every new room starts with, in order. Their ids derive from the
 * room id, exactly like the ones the room_status migration seeds, so a room
 * created before or after the migration reads the same.
 */
export const STARTER_STATUSES = [
  { key: "todo", name: "ToDo", color: "slate" },
  { key: "in_progress", name: "InProgress", color: "amber" },
  { key: "done", name: "Done", color: "teal" },
];

const roomSuffix = (roomId) => String(roomId || "").slice(5, 13);

export const starterStatusId = (roomId, key) => `sts_${roomSuffix(roomId)}_${key}`;

/**
 * The room's default status: the seeded InProgress. A room whose InProgress was
 * deleted (or renamed, or never seeded) falls back to its first status by
 * order. This is the one place that decides where a board lands when nothing
 * says otherwise: a new board, an imported one, a board moved into the room,
 * and the boards of a status somebody deletes.
 */
export const DEFAULT_STATUS_NAME = "InProgress";
export const DEFAULT_STATUS_KEY = "in_progress";

export async function defaultStatusFor(roomId, db = txStore.getStore() || client()) {
  const room = text(roomId, 200);
  if (!room) return null;
  // a status is a workflow step of a room that exists; an orphaned board (its
  // room row is gone, which only a hand-edited database can produce) has no
  // step to be in
  if (!(await db.room.findUnique({ where: { id: room }, select: { id: true } }))) return null;
  const byKey = await db.status.findFirst({
    where: { roomId: room, id: starterStatusId(room, DEFAULT_STATUS_KEY) },
    select: { id: true },
  });
  if (byKey) return byKey.id;
  const byName = await db.status.findFirst({
    where: { roomId: room, name: DEFAULT_STATUS_NAME },
    orderBy: [{ order: "asc" }, { id: "asc" }],
    select: { id: true },
  });
  if (byName) return byName.id;
  const first = await db.status.findFirst({
    where: { roomId: room },
    orderBy: [{ order: "asc" }, { id: "asc" }],
    select: { id: true },
  });
  return first ? first.id : null;
}

/** The room's default status, seeded on the spot if the room somehow has none. */
export async function defaultStatusOrSeed(roomId, db = txStore.getStore() || client()) {
  const room = text(roomId, 200);
  if (!room) return null;
  const found = await defaultStatusFor(room, db);
  if (found) return found;
  for (let order = 0; order < STARTER_STATUSES.length; order += 1) {
    const spec = STARTER_STATUSES[order];
    await db.status.upsert({
      where: { id: starterStatusId(room, spec.key) },
      create: { id: starterStatusId(room, spec.key), roomId: room, name: spec.name, color: spec.color, order },
      update: {},
    });
  }
  return defaultStatusFor(room, db);
}

/**
 * A refusal the API turns into a status code: `code` 409 when the request is
 * well-formed but impossible (the last status of a room), else 400.
 */
export class StoreError extends Error {
  // `reason` is the machine-readable half: the UI keys its copy off it, and a
  // bare 409 would make every refusal look like "belongs to another room"
  reason = "";
  constructor(message, code = 400, reason = "") {
    super(message);
    this.code = code;
    this.reason = reason;
  }
}

export const statusView = (row) => ({
  id: row.id,
  roomId: row.roomId,
  name: row.name,
  color: row.color,
  order: row.order,
});

function statusName(value) {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name) throw new Error("status name is required");
  if (name.length > 40) throw new Error("status name is at most 40 characters");
  return name;
}

function statusColor(value) {
  const color = text(value, 20) || "slate";
  if (!/^[a-z]{2,20}$/.test(color)) throw new Error(`invalid status colour: ${color}`);
  return color;
}

/** Two status names clash when they read the same, ignoring case and edges. */
const sameStatusName = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

/** Give a room the three starter statuses; a room that already has any status keeps them. */
export async function seedStarterStatuses(roomId) {
  // inside a transaction the queried client would queue behind the open one and
  // time out, so every query here goes through the transaction's own client
  const db = txStore.getStore() || client();
  const room = text(roomId, 200);
  if (!room) throw new Error("roomId is required");
  if (!(await db.room.findUnique({ where: { id: room }, select: { id: true } }))) return 0;
  const have = await db.status.count({ where: { roomId: room } });
  if (have > 0) return have;
  for (let order = 0; order < STARTER_STATUSES.length; order += 1) {
    const spec = STARTER_STATUSES[order];
    await db.status.upsert({
      where: { id: starterStatusId(room, spec.key) },
      create: { id: starterStatusId(room, spec.key), roomId: room, name: spec.name, color: spec.color, order },
      update: {},
    });
  }
  return STARTER_STATUSES.length;
}

export async function listStatuses(roomId) {
  const rows = await client().status.findMany({
    where: { roomId: text(roomId, 200) || "" },
    orderBy: [{ order: "asc" }, { id: "asc" }],
  });
  return rows.map(statusView);
}

export async function getStatus(roomId, id) {
  const status = text(id, 200);
  if (!status) return null;
  const row = await client().status.findUnique({ where: { id: status } });
  return row && row.roomId === text(roomId, 200) ? statusView(row) : null;
}

function newStatusId(roomId, taken) {
  for (let tries = 0; tries < 20; tries += 1) {
    const id = starterStatusId(roomId, `x${randomBytes(5).toString("hex")}`);
    if (!taken.has(id)) return id;
  }
  throw new Error("could not allocate a status id");
}

/** Append a status to the end of the room's list. */
export async function createStatus(roomId, input = {}) {
  const room = text(roomId, 200) || "";
  if (!room) throw new Error("roomId is required");
  const name = statusName(input.name);
  const color = statusColor(input.color);
  return transaction(async (tx) => {
    const db = tx || client();
    if (!(await db.room.findUnique({ where: { id: room }, select: { id: true } }))) throw new Error(`unknown room ${room}`);
    const rows = await db.status.findMany({ where: { roomId: room }, select: { id: true, name: true, order: true } });
    if (rows.some((row) => sameStatusName(row.name, name))) {
      throw new StoreError("status name already exists in this room", 409, "duplicate-name");
    }
    const taken = new Set(rows.map((row) => row.id));
    const order = rows.reduce((max, row) => Math.max(max, row.order + 1), 0);
    const id = newStatusId(room, taken);
    const row = await db.status.create({ data: { id, roomId: room, name, color, order } });
    return statusView(row);
  });
}

/**
 * Rename, recolour or move a status. An explicit `order` list reorders the
 * room's statuses by position; statuses the list omits keep their relative
 * order after the ones it names.
 */
export async function updateStatus(roomId, id, patch = {}) {
  const room = text(roomId, 200) || "";
  const status = text(id, 200);
  if (!room || !status) throw new Error("roomId and statusId are required");
  const name = Object.hasOwn(patch, "name") ? statusName(patch.name) : null;
  const color = Object.hasOwn(patch, "color") ? statusColor(patch.color) : null;
  let order = null;
  if (Object.hasOwn(patch, "order")) {
    order = Array.isArray(patch.order) ? patch.order.map((value) => text(value, 200)).filter(Boolean) : null;
    if (!order || !order.includes(status)) throw new Error("order must list this status");
  }
  return transaction(async (tx) => {
    const db = tx || client();
    const row = await db.status.findUnique({ where: { id: status } });
    if (!row || row.roomId !== room) throw new Error(`unknown status ${status}`);
    if (name !== null) {
      const siblings = await db.status.findMany({ where: { roomId: room, id: { not: status } }, select: { name: true } });
      if (siblings.some((entry) => sameStatusName(entry.name, name))) {
        throw new StoreError("status name already exists in this room", 409, "duplicate-name");
      }
    }
    if (order) {
      const siblings = await db.status.findMany({ where: { roomId: room }, select: { id: true } });
      const known = siblings.map((entry) => entry.id);
      const ordered = order.filter((entry) => known.includes(entry));
      for (const entry of known.filter((entry) => !ordered.includes(entry)).sort()) ordered.push(entry);
      for (let index = 0; index < ordered.length; index += 1) {
        await db.status.update({ where: { id: ordered[index] }, data: { order: index } });
      }
    }
    if (name === null && color === null) return statusView(await db.status.findUnique({ where: { id: status } }));
    const data = { updatedAt: new Date() };
    if (name !== null) data.name = name;
    if (color !== null) data.color = color;
    return statusView(await db.status.update({ where: { id: status }, data }));
  });
}

/**
 * Remove a status after moving its boards onto `moveTo` (default: the room's
 * default status) in the same transaction, so no board is ever statusless and a
 * failure puts everything back. The room's last status cannot be deleted: its
 * boards would have nowhere to go (StoreError 409).
 */
export async function deleteStatus(roomId, id, moveTo = null) {
  const room = text(roomId, 200) || "";
  const status = text(id, 200);
  if (!room || !status) throw new Error("roomId and statusId are required");
  return transaction(async (tx) => {
    const db = tx || client();
    const row = await db.status.findUnique({ where: { id: status } });
    if (!row || row.roomId !== room) throw new Error(`unknown status ${status}`);
    const others = await db.status.findMany({ where: { roomId: room, id: { not: status } }, select: { id: true } });
    if (!others.length) throw new StoreError("a room keeps at least one status", 409, "last-status");
    const target = moveTo ? text(moveTo, 200) : await defaultStatusFor(room, db);
    if (!target || !others.some((entry) => entry.id === target)) {
      throw new StoreError("the status to move the boards to must be another status in this room");
    }
    const moved = await db.board.updateMany({ where: { statusId: status }, data: { statusId: target } });
    await db.status.delete({ where: { id: status } });
    return { status: statusView(row), moved: moved.count, moveTo: target };
  });
}

/** Set one board's status; the status must be in the board's room. A board always has one. */
export async function setBoardStatus(boardId, statusId) {
  const board = text(boardId, 200);
  if (!board) throw new Error("boardId is required");
  if (statusId === null || statusId === undefined || statusId === "") {
    throw new StoreError("a board must keep a status");
  }
  const next = text(statusId, 200);
  return transaction(async (tx) => {
    const db = tx || client();
    const row = await db.board.findFirst({ where: { id: board, deletedAt: null }, select: { id: true, roomId: true } });
    if (!row) throw new Error(`unknown board ${board}`);
    const status = await db.status.findUnique({ where: { id: next } });
    if (!status) throw new Error(`unknown status ${next}`);
    if (!row.roomId || status.roomId !== row.roomId) throw new Error(`status ${next} belongs to another room`);
    const saved = await db.board.update({ where: { id: board }, data: { statusId: next }, select: { statusId: true } });
    return saved.statusId;
  });
}

/** The boards a status holds, for the delete confirmation. */
export async function boardsOfStatus(roomId, id) {
  const room = text(roomId, 200) || "";
  const status = text(id, 200);
  if (!room || !status) return [];
  const rows = await client().board.findMany({
    where: { statusId: status, deletedAt: null, roomId: room },
    select: { id: true },
    orderBy: { id: "asc" },
  });
  return rows.map((row) => row.id);
}

/** Board id -> status id for the boards that have one. */
export async function statusesForBoards(boardIds = []) {
  const ids = [...new Set(boardIds.map((id) => text(id, 200)).filter(Boolean))];
  if (!ids.length) return {};
  const rows = await client().board.findMany({ where: { id: { in: ids } }, select: { id: true, statusId: true } });
  const result = {};
  for (const row of rows) result[row.id] = row.statusId || null;
  return result;
}

/** How many boards carry each status in a room (delete confirmation). */
export async function countStatusUsage(roomId) {
  const db = client();
  const room = text(roomId, 200) || "";
  const statuses = await db.status.findMany({ where: { roomId: room }, select: { id: true } });
  const usage = {};
  for (const status of statuses) usage[status.id] = 0;
  if (statuses.length) {
    const rows = await db.board.groupBy({
      by: ["statusId"],
      where: { statusId: { in: statuses.map((status) => status.id) }, deletedAt: null },
      _count: { _all: true },
    });
    for (const row of rows) if (row.statusId in usage) usage[row.statusId] = row._count._all;
  }
  return usage;
}

/* --------------------------------------------------------------------- tags */

const tagView = (row) => ({
  id: row.id,
  roomId: row.roomId,
  name: row.name,
  color: row.color,
  order: row.order,
  kanban: Boolean(row.kanban),
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

const TAG_ORDER = [{ order: "asc" }, { createdAt: "asc" }, { id: "asc" }];

const newTagId = () => `tag_${randomBytes(4).toString("hex")}`;
const tagName = (value) => {
  if (typeof value !== "string") return null;
  const name = [...value.trim()].slice(0, 40).join("");
  return name || null;
};
const tagColor = (value) => {
  if (typeof value !== "string") return null;
  const color = value.trim().slice(0, 20);
  return color || null;
};

/** Drop tag links whose tag no longer lives in the board's room. */
async function prunedLinkWhere(db, roomId) {
  if (!roomId) return {};
  const valid = await db.tag.findMany({ where: { roomId }, select: { id: true } });
  return valid.length ? { tagId: { notIn: valid.map((row) => row.id) } } : {};
}

async function pruneBoardTags(boardId, roomId) {
  const db = client();
  const extra = await prunedLinkWhere(db, roomId);
  await db.boardTag.deleteMany({ where: { boardId, ...extra } });
}

const byTagOrder = (a, b) =>
  a.order - b.order ||
  (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) ||
  (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Every tag in a room, in display order. */
export async function listTags(roomId) {
  const room = text(roomId, 200);
  if (!room) return [];
  const rows = await client().tag.findMany({ where: { roomId: room }, orderBy: TAG_ORDER });
  return rows.map(tagView);
}

/** Add a tag at `order` (append when omitted), renumbering the room's list. */
export async function createTag(roomId, input = {}) {
  const room = text(roomId, 200);
  if (!room) throw new Error("roomId is required");
  const name = tagName(input?.name);
  if (!name) throw new Error("tag name is required");
  const color = tagColor(input?.color) || "slate";
  if (input?.kanban !== undefined && typeof input.kanban !== "boolean") {
    throw new Error("tag kanban must be true or false");
  }
  const wantedOrder = input?.order;
  return transaction(async () => {
    const db = client();
    if (!(await db.room.findUnique({ where: { id: room }, select: { id: true } }))) {
      throw new Error(`unknown room ${room}`);
    }
    const siblings = await db.tag.findMany({ where: { roomId: room }, orderBy: TAG_ORDER });
    let position = siblings.length;
    if (wantedOrder !== undefined && wantedOrder !== null) {
      if (!Number.isInteger(wantedOrder) || wantedOrder < 0) throw new Error("tag order must be a whole number");
      position = Math.min(wantedOrder, siblings.length);
    }
    let id;
    do {
      id = newTagId();
    } while (await db.tag.findUnique({ where: { id }, select: { id: true } }));
    await db.tag.create({
      data: { id, roomId: room, name, color, order: position, kanban: input?.kanban === true },
    });
    const ordered = [...siblings, { id }];
    ordered.splice(position, 0, ordered.pop());
    for (let at = 0; at < ordered.length; at += 1) {
      await db.tag.update({ where: { id: ordered[at].id }, data: { order: at } });
    }
    return tagView(await db.tag.findUnique({ where: { id } }));
  });
}

/** Rename, recolour or move one tag; `order` renumbers the room's list. */
export async function updateTag(roomId, id, patch = {}) {
  const room = text(roomId, 200);
  const tagId = text(id, 200);
  if (!room || !tagId) throw new Error("roomId and tag id are required");
  return transaction(async () => {
    const db = client();
    const row = await db.tag.findFirst({ where: { id: tagId, roomId: room } });
    if (!row) throw new Error(`unknown tag ${tagId}`);
    const data = {};
    if (Object.hasOwn(patch, "name")) {
      const name = tagName(patch.name);
      if (!name) throw new Error("tag name is required");
      data.name = name;
    }
    if (Object.hasOwn(patch, "color")) {
      const color = tagColor(patch.color);
      if (!color) throw new Error("tag color is required");
      data.color = color;
    }
    if (Object.hasOwn(patch, "kanban")) {
      if (typeof patch.kanban !== "boolean") throw new Error("tag kanban must be true or false");
      data.kanban = patch.kanban;
    }
    const moving = Object.hasOwn(patch, "order");
    if (moving) {
      if (!Number.isInteger(patch.order) || patch.order < 0) throw new Error("tag order must be a whole number");
      const siblings = (await db.tag.findMany({ where: { roomId: room }, orderBy: TAG_ORDER })).filter(
        (entry) => entry.id !== tagId,
      );
      const position = Math.min(patch.order, siblings.length);
      const ordered = [...siblings];
      ordered.splice(position, 0, row);
      for (let at = 0; at < ordered.length; at += 1) {
        await db.tag.update({
          where: { id: ordered[at].id },
          data: { ...(ordered[at].id === tagId ? data : {}), order: at },
        });
      }
    } else if (Object.keys(data).length) {
      await db.tag.update({ where: { id: tagId }, data });
    }
    return tagView(await db.tag.findUnique({ where: { id: tagId } }));
  });
}

/**
 * Remove a tag. Its board links go with it (ON DELETE CASCADE); counting them
 * first lets the caller tell whether anything was in use.
 */
export async function deleteTag(roomId, id) {
  const room = text(roomId, 200);
  const tagId = text(id, 200);
  if (!room || !tagId) throw new Error("roomId and tag id are required");
  return transaction(async () => {
    const db = client();
    const row = await db.tag.findFirst({ where: { id: tagId, roomId: room } });
    if (!row) throw new Error(`unknown tag ${tagId}`);
    const boardLinks = await db.boardTag.count({ where: { tagId } });
    await db.tag.delete({ where: { id: tagId } });
    const remaining = await db.tag.findMany({ where: { roomId: room }, orderBy: TAG_ORDER });
    for (let at = 0; at < remaining.length; at += 1) {
      await db.tag.update({ where: { id: remaining[at].id }, data: { order: at } });
    }
    return { tag: tagView(row), removedBoardLinks: boardLinks };
  });
}

async function requireBoardTagRoom(db, boardId, tagId) {
  const board = await db.board.findUnique({ where: { id: boardId }, select: { id: true, roomId: true } });
  if (!board) throw new Error(`unknown board ${boardId}`);
  const tag = await db.tag.findUnique({ where: { id: tagId } });
  if (!tag) throw new Error(`unknown tag ${tagId}`);
  if (!board.roomId || tag.roomId !== board.roomId) throw new Error(`tag ${tagId} belongs to another room`);
  return { board, tag };
}

/** Put one of the room's tags on a board; adding twice is a no-op. */
export async function addBoardTag(boardId, tagId) {
  const board = text(boardId, 200);
  const tag = text(tagId, 200);
  if (!board || !tag) throw new Error("boardId and tagId are required");
  return transaction(async () => {
    const db = client();
    const found = await requireBoardTagRoom(db, board, tag);
    await db.boardTag.upsert({
      where: { boardId_tagId: { boardId: board, tagId: tag } },
      create: { boardId: board, tagId: tag },
      update: {},
    });
    return tagView(found.tag);
  });
}

/** Remove one tag from a board's own tags; removing a missing link is a no-op. */
export async function removeBoardTag(boardId, tagId) {
  const board = text(boardId, 200);
  const tag = text(tagId, 200);
  if (!board || !tag) throw new Error("boardId and tagId are required");
  return transaction(async () => {
    const db = client();
    if (!(await db.board.findUnique({ where: { id: board }, select: { id: true } }))) {
      throw new Error(`unknown board ${board}`);
    }
    return (await db.boardTag.deleteMany({ where: { boardId: board, tagId: tag } })).count > 0;
  });
}

/**
 * How many boards in a room carry each tag (delete confirmation).
 */
export async function countTagUsage(roomId) {
  const room = text(roomId, 200);
  if (!room) return {};
  const db = client();
  const tags = await db.tag.findMany({ where: { roomId: room }, select: { id: true } });
  if (!tags.length) return {};
  const ids = tags.map((row) => row.id);
  const boardLinks = await db.boardTag.findMany({ where: { tagId: { in: ids } }, select: { tagId: true } });
  const usage = {};
  for (const id of ids) usage[id] = { boards: 0 };
  for (const link of boardLinks) usage[link.tagId].boards += 1;
  return usage;
}

/**
 * Tags for a batch of boards, each entry carrying `source: "board"`. Tags are
 * only ever set on a board directly; nothing is inherited any more.
 */
export async function effectiveTagsForBoards(boardIds = []) {
  const ids = [...new Set(boardIds.map((id) => text(id, 200)).filter(Boolean))];
  if (!ids.length) return {};
  const db = client();
  const boards = await db.board.findMany({ where: { id: { in: ids } }, select: { id: true, roomId: true } });
  const ownLinks = await db.boardTag.findMany({ where: { boardId: { in: ids } }, include: { tag: true } });
  const result = {};
  for (const board of boards) {
    const roomId = board.roomId;
    const tags = new Map();
    for (const link of ownLinks) {
      if (link.boardId !== board.id) continue;
      if (!roomId || link.tag.roomId !== roomId) continue;
      tags.set(link.tag.id, { ...tagView(link.tag), source: "board", sourceId: board.id });
    }
    result[board.id] = [...tags.values()].sort(byTagOrder);
  }
  return result;
}

/** One board's tags. */
export async function getEffectiveTags(boardId) {
  const id = text(boardId, 200);
  if (!id) return [];
  const all = await effectiveTagsForBoards([id]);
  return all[id] || [];
}

/** Swap one of a board's tags for another tag in one transaction. */
export async function swapBoardTag(boardId, fromTagId, toTagId) {
  const board = text(boardId, 200);
  const from = text(fromTagId, 200);
  const to = text(toTagId, 200);
  if (!board || !from || !to) throw new Error("boardId, fromTagId and toTagId are required");
  if (from === to) throw new Error("fromTagId and toTagId are the same tag");
  return transaction(async () => {
    const db = client();
    await requireBoardTagRoom(db, board, to);
    const own = await db.boardTag.findUnique({ where: { boardId_tagId: { boardId: board, tagId: from } } });
    if (!own) throw new Error(`tag ${from} is not on the board`);
    await db.boardTag.delete({ where: { boardId_tagId: { boardId: board, tagId: from } } });
    await db.boardTag.upsert({
      where: { boardId_tagId: { boardId: board, tagId: to } },
      create: { boardId: board, tagId: to },
      update: {},
    });
    return getEffectiveTags(board);
  });
}

/* ------------------------------------------------------------------- rooms */

const memberView = (row) => ({
  userId: row.userId,
  role: row.role,
  ...(readActor(row.addedBy) ? { addedBy: readActor(row.addedBy) } : {}),
  addedAt: row.addedAt.toISOString(),
});

export async function getRoomStore() {
  const db = client();
  const rows = await db.room.findMany({ orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  const memberships = rows.length
    ? await db.roomMember.findMany({
        where: { roomId: { in: rows.map((row) => row.id) } },
        orderBy: { addedAt: "asc" },
      })
    : [];
  const rooms = rows.map((row) => ({
    id: row.id,
    name: row.name,
    color: row.color,
    members: memberships.filter((member) => member.roomId === row.id).map(memberView),
    everyone: row.everyone,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    ...(readActor(row.createdBy) ? { createdBy: readActor(row.createdBy) } : {}),
    ...(readActor(row.updatedBy) ? { updatedBy: readActor(row.updatedBy) } : {}),
  }));
  const mtimeMs = rooms.reduce((newest, room) => Math.max(newest, Date.parse(room.updatedAt) || 0), 0);
  return { version: 1, rooms, mtimeMs };
}

/** Replace the room set atomically, including each room's member list. */
export async function putRoomStore(rooms) {
  return transaction(async () => {
    const db = client();
    const ids = rooms.map((room) => room.id);
    // which ids already exist decides who gets the starter statuses: a room that
    // is merely being renamed must not get a deliberately deleted status back
    const existing = new Set(
      ids.length
        ? (await db.room.findMany({ where: { id: { in: ids } }, select: { id: true } })).map((room) => room.id)
        : [],
    );
    // a status is a room's workflow step, so it lives and dies with its room.
    // The boards die with it too, and they go first: a board points at its
    // status, so the status cannot be deleted while the board is still there
    const goneRooms = ids.length ? { roomId: { notIn: ids } } : {};
    await db.roomMember.deleteMany({ where: goneRooms });
    await db.boardTag.deleteMany({
      where: ids.length
        ? { OR: [{ board: { roomId: { notIn: ids } } }, { tag: { roomId: { notIn: ids } } }] }
        : {},
    });
    await db.board.deleteMany({ where: goneRooms });
    await db.tag.deleteMany({ where: goneRooms });
    await db.status.deleteMany({ where: goneRooms });
    await db.room.deleteMany(ids.length ? { where: { id: { notIn: ids } } } : {});
    if (!ids.length) return;
    await db.roomMember.deleteMany({ where: { roomId: { in: ids } } });
    for (const room of rooms) {
      const row = {
        name: text(room.name, 40) || "",
        color: text(room.color, 20) || "violet",
        everyone: Boolean(room.everyone),
        createdBy: jsonText(room.createdBy),
        updatedBy: jsonText(room.updatedBy),
      };
      const createdAt = iso(room.createdAt) || new Date();
      const updatedAt = iso(room.updatedAt) || createdAt;
      await db.room.upsert({
        where: { id: room.id },
        create: { id: room.id, ...row, createdAt, updatedAt },
        update: { ...row, updatedAt },
      });
      // a brand-new room gets its starter statuses; one that already existed
      // keeps exactly the statuses it has, including none. Seeding after the
      // room row exists, because a status row points at its room.
      if (!existing.has(room.id)) await seedStarterStatuses(room.id);
      const members = Array.isArray(room.members) ? room.members : [];
      // one row per user: the API never returns a duplicate, so a caller that
      // sends one twice still gets one row (createMany's skipDuplicates is not
      // available on every Prisma provider, so dedupe here)
      const seen = new Set();
      for (const member of members) {
        const userId = text(member.userId, 200);
        if (!userId || seen.has(userId)) continue;
        seen.add(userId);
        await db.roomMember.create({
          data: {
            roomId: room.id,
            userId,
            role: text(member.role, 40) || "member",
            addedBy: jsonText(member.addedBy),
            addedAt: iso(member.addedAt) || new Date(),
          },
        });
      }
    }
  });
}

/* ----------------------------------------------------------------- history */

const noteView = (row) => ({
  by: row.actorId || row.actorName ? { id: row.actorId || null, name: row.actorName || null } : null,
  savedAt: row.savedAt.toISOString(),
});

/** history/index.json's `files` map. */
export async function getHistoryIndex(id) {
  const rows = await client().historyNote.findMany({ where: { boardId: id }, orderBy: { name: "asc" } });
  const files = {};
  for (const row of rows) files[row.name] = noteView(row);
  return files;
}

/** Replace one board's index, dropping names whose .gz is gone. */
export async function putHistoryIndex(id, files) {
  return transaction(async () => {
    const db = client();
    const names = Object.keys(files);
    if (names.length) await db.historyNote.deleteMany({ where: { boardId: id, name: { notIn: names } } });
    else await db.historyNote.deleteMany({ where: { boardId: id } });
    for (const name of names) {
      const entry = files[name] || {};
      const by = entry.by && typeof entry.by === "object" ? entry.by : {};
      const savedAt = iso(entry.savedAt) || new Date();
      await db.historyNote.upsert({
        where: { boardId_name: { boardId: id, name } },
        create: {
          boardId: id,
          name,
          actorId: text(by.id, 200),
          actorName: text(by.name, 80),
          savedAt,
        },
        update: { actorId: text(by.id, 200), actorName: text(by.name, 80), savedAt },
      });
    }
  });
}

export async function deleteHistoryNotes(id) {
  await client().historyNote.deleteMany({ where: { boardId: id } });
}

/* ------------------------------------------------------------------ import */

const readJson = async (file) => {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return null;
  }
};

/** The ids the old file layout called boards: a folder with a scene, or a flat scene. */
async function scanBoardIds(dataDir) {
  let entries = [];
  try {
    entries = await readdir(dataDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const ids = new Set();
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const path = join(dataDir, entry.name);
    if (entry.isDirectory()) {
      if (existsSync(join(path, "scene.excalidraw"))) ids.add(entry.name);
    } else if (entry.name.toLowerCase().endsWith(".excalidraw")) {
      ids.add(entry.name.slice(0, -".excalidraw".length));
    }
  }
  return [...ids].sort();
}

const roomRow = (room) => ({
  id: room.id,
  name: typeof room.name === "string" && room.name ? room.name : "",
  color: typeof room.color === "string" && room.color ? room.color : "violet",
  everyone: Boolean(room.everyone),
  createdAt: iso(room.createdAt) || new Date(),
  updatedAt: iso(room.updatedAt) || new Date(),
  createdBy: jsonText(room.createdBy),
  updatedBy: jsonText(room.updatedBy),
});

/**
 * Import the legacy JSON layout once. Everything — rooms, members, board
 * metadata, history annotations — happens in one transaction, and the marker
 * row is written in it. A second start finds the marker and touches nothing.
 * The old `.groups.json` file is ignored: groups no longer exist.
 * The JSON files themselves are only read.
 *
 * Returns true when this call imported, false when it was already done.
 */
export async function importLegacy(dataDir) {
  open();
  if (await client().importMarker.findUnique({ where: { id: IMPORT_MARKER } })) return false;
  return transaction(async () => {
    const db = client();
    if (await db.importMarker.findUnique({ where: { id: IMPORT_MARKER } })) return false;
    /** Board inserts held back until every board has a room and a status. */
    const deferred = [];

    const roomFile = await readJson(join(dataDir, ".rooms.json"));
    const roomList = Array.isArray(roomFile?.rooms) ? roomFile.rooms.filter((room) => ROOM_ID_RE.test(String(room?.id || ""))) : [];
    // a board may already be here: the sidecars and the scenes of the legacy
    // layout appear as files, and the server's first boot can import before the
    // folder holds one
    const known = new Set((await db.board.findMany({ select: { id: true } })).map((row) => row.id));
    const boardIds = (await scanBoardIds(dataDir)).filter((id) => !known.has(id));

    for (const room of roomList) {
      // An import can meet rows that are already here: the marker is written in
      // the same transaction, so a failure before it commits leaves the rows
      // behind for the next boot. Fixed ids are inserted only once.
      if (!(await db.room.findUnique({ where: { id: room.id }, select: { id: true } }))) {
        await db.room.create({ data: roomRow(room) });
      }
      const members = Array.isArray(room.members) ? room.members : [];
      for (const member of members) {
        if (!member?.userId) continue;
        const userId = text(member.userId, 200);
        if (await db.roomMember.findUnique({ where: { roomId_userId: { roomId: room.id, userId } }, select: { userId: true } })) {
          continue;
        }
        await db.roomMember.create({
          data: {
            roomId: room.id,
            userId,
            role: text(member.role, 40) || "member",
            addedBy: jsonText(member.addedBy),
            addedAt: iso(member.addedAt) || new Date(),
          },
        });
      }
    }

    for (const id of boardIds) {
      const folder = join(dataDir, id);
      const meta =
        (await readJson(join(folder, "meta.json"))) ||
        (await readJson(join(dataDir, `${id}.meta.json`))) ||
        {};
      const diagram = await readJson(join(folder, "drawdb.json"));
      const isDrawdb = existsSync(join(folder, "drawdb.json"));
      const board = {
        id,
        ...boardRow(meta),
        type: isDrawdb ? "drawdb" : "excalidraw",
        drawdbVersion: isDrawdb && Number.isInteger(diagram?.version) && diagram.version > 0 ? diagram.version : 0,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      // a board always carries a status, but the room it belongs in may only be
      // created or settled further down this transaction, so the insert waits
      // until every room has its statuses
      deferred.push(board);
      const index = await readJson(join(folder, "history", "index.json"));
      const files = index?.files && typeof index.files === "object" ? index.files : {};
      for (const [name, entry] of Object.entries(files)) {
        const savedAt = iso(entry?.savedAt);
        if (!savedAt) continue;
        const by = entry?.by && typeof entry.by === "object" ? entry.by : {};
        await db.historyNote.create({
          data: {
            boardId: id,
            name,
            actorId: text(by.id, 200),
            actorName: text(by.name, 80),
            savedAt,
          },
        });
      }
    }

    const rooms = await db.room.findMany({ orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
    if (!rooms.length && !roomFile) {
      // No rooms file at all: the old boot migration created the open default
      // room and filed every board in it. Do the same here.
      const now = new Date();
      const room = {
        id: `room_${Math.random().toString(16).slice(2, 10).padEnd(8, "0").slice(0, 8)}`,
        name: DEFAULT_ROOM_NAME,
        color: "violet",
        everyone: true,
        createdAt: now,
        updatedAt: now,
      };
      await db.room.create({ data: roomRow(room) });
      await db.board.updateMany({ data: { roomId: room.id } });
      for (const board of deferred) if (!board.roomId) board.roomId = room.id;
    } else if (rooms.length) {
      const home = rooms.find((room) => room.everyone) || rooms[0];
      await db.board.updateMany({ where: { OR: [{ roomId: null }, { roomId: "" }] }, data: { roomId: home.id } });
      for (const board of deferred) if (!board.roomId) board.roomId = home.id;
    }
    // every room gets the starter statuses so the catalogue has something to
    // group by. Existing boards keep the status they already carry: only a
    // board created below is given one, at its room's default.
    for (const room of await db.room.findMany({ select: { id: true } })) await seedStarterStatuses(room.id);
    // a board is written once its room has a status to give it; a board whose
    // room row is missing (a hand-edited data folder) has no workflow step to be
    // in, so it is left unimported rather than half-filed
    for (const board of deferred) {
      const statusId = await defaultStatusFor(board.roomId, db);
      if (!statusId) continue;
      await db.board.create({ data: { ...board, statusId } });
    }
    await db.importMarker.create({ data: { id: IMPORT_MARKER } });
    return true;
  });
}

export async function isImported() {
  return Boolean(await client().importMarker.findUnique({ where: { id: IMPORT_MARKER } }));
}

/** Test/debug helper: the raw client. Application code uses the functions above. */
export const raw = () => open();
export { PrismaClient };
