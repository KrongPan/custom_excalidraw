/**
 * db.mjs — the one module that talks to the database.
 *
 * Boards used to keep their metadata in JSON sidecars under DATA_DIR:
 * `.rooms.json`, `.groups.json`, each board's `meta.json`, each board's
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
const GROUP_ID_RE = /^grp_[0-9a-f]{8}$/;

/* The three statuses every room starts with. `kind` is what code can rely on
 * after a rename; `isDefault` marks a seeded row for the UI, not a lock. */
const DEFAULT_STATUSES = [
  { key: "todo", name: "ToDo", color: "slate", kind: "todo" },
  { key: "in_progress", name: "InProgress", color: "amber", kind: "in_progress" },
  { key: "done", name: "Done", color: "teal", kind: "done" },
];
const STATUS_KINDS = new Set(DEFAULT_STATUSES.map((status) => status.kind));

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
    // a database written before statuses existed has Board but no Status
    await prisma.$queryRawUnsafe('SELECT 1 FROM "Status" LIMIT 1');
    return;
  } catch {
    /* fresh or older database: fall through to the migration runner */
  }
  const here = dirname(fileURLToPath(import.meta.url));
  const cli = join(here, "node_modules", "prisma", "build", "index.js");
  if (!existsSync(cli)) throw new Error(`prisma CLI not found at ${cli}; run "prisma migrate deploy" first`);
  execFileSync(process.execPath, [cli, "migrate", "deploy"], {
    cwd: here,
    env: { ...process.env, DATABASE_URL: databaseUrl, PRISMA_HIDE_UPDATE_MESSAGE: "1" },
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
  });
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
  await client().user.upsert({
    where: { id },
    create: { id, name, lastSeenAt: new Date() },
    update: { name, lastSeenAt: new Date() },
  });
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
});

/** meta.json's shape, rebuilt from the row and its one category link. */
export async function getBoardMeta(id) {
  const db = client();
  const [board, link] = await Promise.all([
    db.board.findUnique({ where: { id } }),
    db.boardCategory.findFirst({ where: { boardId: id }, orderBy: { createdAt: "asc" } }),
  ]);
  if (!board) return {};
  const meta = {};
  if (board.title) meta.title = board.title;
  if (board.subtitle) meta.subtitle = board.subtitle;
  if (Array.isArray(board.tags) && board.tags.length) meta.tags = board.tags;
  if (board.roomId) meta.roomId = board.roomId;
  if (board.statusId) meta.statusId = board.statusId;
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
  if (link) meta.groupId = link.categoryId;
  return meta;
}

/**
 * Write the metadata sidecar's contents. The category link is kept in the join
 * table; an id whose category does not exist is dropped rather than refusing
 * the save (the file sidecar behaved the same: a dangling group simply read as
 * "no category").
 */
export async function putBoardMeta(id, meta) {
  return transaction(async () => {
    const db = client();
    const row = boardRow(meta);
    await db.board.upsert({
      where: { id },
      create: { id, ...row, createdAt: new Date(), updatedAt: new Date() },
      update: { ...row, updatedAt: new Date() },
    });
    const groupId = text(meta?.groupId, 200);
    await db.boardCategory.deleteMany({ where: { boardId: id } });
    if (groupId && GROUP_ID_RE.test(groupId)) {
      const category = await db.category.findUnique({ where: { id: groupId } });
      if (category) await db.boardCategory.create({ data: { boardId: id, categoryId: groupId } });
    }
    // A board always has a status when it has a room: keep the current one if
    // it still belongs there, otherwise (new board or a room move) use ToDo.
    const saved = await db.board.findUnique({ where: { id }, select: { roomId: true, statusId: true } });
    if (!saved) return;
    let nextStatus = null;
    if (saved.roomId) {
      if (saved.statusId) {
        const current = await db.status.findUnique({ where: { id: saved.statusId }, select: { roomId: true } });
        if (current && current.roomId === saved.roomId) nextStatus = saved.statusId;
      }
      if (!nextStatus) nextStatus = (await todoStatus(saved.roomId))?.id || null;
    }
    if (nextStatus !== saved.statusId) await db.board.update({ where: { id }, data: { statusId: nextStatus } });
  });
}

/** Blank a board's sidecar but keep the row (and its history annotations). */
export async function clearBoardMeta(id) {
  return transaction(async () => {
    const db = client();
    await db.boardCategory.deleteMany({ where: { boardId: id } });
    await db.board.updateMany({
      where: { id },
      data: {
        title: null,
        subtitle: null,
        tags: null,
        roomId: null,
        statusId: null,
        createdById: null,
        createdByName: null,
        updatedById: null,
        updatedByName: null,
        updatedBySoft: false,
      },
    });
  });
}

/** Remove a board's metadata row and every link that names it. */
export async function deleteBoardMeta(id) {
  return transaction(async () => {
    const db = client();
    await db.boardCategory.deleteMany({ where: { boardId: id } });
    await db.historyNote.deleteMany({ where: { boardId: id } });
    await db.board.deleteMany({ where: { id } });
  });
}

export async function listBoardIdsFromDb() {
  return (await client().board.findMany({ select: { id: true } })).map((row) => row.id);
}

/* -------------------------------------------------------------- categories */

const categoryView = (row) => ({
  id: row.id,
  name: row.name,
  color: row.color,
  roomId: row.roomId,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
  ...(readActor(row.createdBy) ? { createdBy: readActor(row.createdBy) } : {}),
  ...(readActor(row.updatedBy) ? { updatedBy: readActor(row.updatedBy) } : {}),
});

export async function getGroupStore() {
  const rows = await client().category.findMany({ orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  return { version: 1, groups: rows.map(categoryView) };
}

/** Replace the category set atomically: upsert what is listed, drop the rest. */
export async function putGroupStore(groups) {
  return transaction(async () => {
    const db = client();
    const ids = groups.map((group) => group.id);
    const removed = ids.length
      ? await db.category.findMany({ where: { id: { notIn: ids } }, select: { id: true } })
      : await db.category.findMany({ select: { id: true } });
    if (removed.length) {
      const gone = removed.map((row) => row.id);
      await db.boardCategory.deleteMany({ where: { categoryId: { in: gone } } });
      await db.category.deleteMany({ where: { id: { in: gone } } });
    }
    for (const group of groups) {
      const row = {
        roomId: text(group.roomId, 200) || "",
        name: text(group.name, 40) || "",
        color: text(group.color, 20) || "violet",
        createdBy: jsonText(group.createdBy),
        updatedBy: jsonText(group.updatedBy),
      };
      const createdAt = iso(group.createdAt) || new Date();
      const updatedAt = iso(group.updatedAt) || createdAt;
      await db.category.upsert({
        where: { id: group.id },
        create: { id: group.id, ...row, createdAt, updatedAt },
        // a write that did not touch this category must not move its timestamp
        update: { ...row, updatedAt },
      });
    }
  });
}

/* ----------------------------------------------------------------- statuses */

const statusView = (row) => ({
  id: row.id,
  roomId: row.roomId,
  name: row.name,
  color: row.color,
  order: row.order,
  kind: row.kind || null,
  isDefault: row.isDefault,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

const STATUS_ORDER = [{ order: "asc" }, { createdAt: "asc" }, { id: "asc" }];

/** Deterministic ids let the migration and the import seed the same rows. */
function defaultStatusId(roomId, key) {
  const match = /^room_([0-9a-f]{8})$/.exec(roomId);
  const suffix = match ? match[1] : randomBytes(4).toString("hex");
  return `status_${suffix}_${key}`;
}

const newStatusId = () => `status_${randomBytes(4).toString("hex")}`;
const statusName = (value) => {
  if (typeof value !== "string") return null;
  const name = [...value.trim()].slice(0, 40).join("");
  return name || null;
};
const statusColor = (value) => {
  if (typeof value !== "string") return null;
  const color = value.trim().slice(0, 20);
  return color || null;
};
const statusKind = (value) => {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string" || !STATUS_KINDS.has(value)) {
    throw new Error(`status kind must be one of ${[...STATUS_KINDS].join(", ")}`);
  }
  return value;
};

/**
 * Create any missing default statuses for one room. Called when a room is
 * created (store write or legacy import); calling it twice keeps the rows it
 * already finds, so a rename or a deleted default is never resurrected.
 */
async function seedDefaultStatuses(roomId) {
  const room = text(roomId, 200);
  if (!room) return;
  const db = client();
  for (let order = 0; order < DEFAULT_STATUSES.length; order += 1) {
    const spec = DEFAULT_STATUSES[order];
    const id = defaultStatusId(room, spec.key);
    if (await db.status.findUnique({ where: { id }, select: { id: true } })) continue;
    await db.status.create({
      data: { id, roomId: room, name: spec.name, color: spec.color, order, kind: spec.kind, isDefault: true },
    });
  }
}

/** The room's ToDo after a rename, else its first remaining status. */
async function todoStatus(roomId) {
  const rows = await client().status.findMany({ where: { roomId }, orderBy: STATUS_ORDER });
  return rows.find((row) => row.kind === "todo") || rows.find((row) => row.name.trim().toLowerCase() === "todo") || rows[0] || null;
}

/** Every status in a room, in display order. */
export async function listStatuses(roomId) {
  const room = text(roomId, 200);
  if (!room) return [];
  const rows = await client().status.findMany({ where: { roomId: room }, orderBy: STATUS_ORDER });
  return rows.map(statusView);
}

/** Add a status at `order` (append when omitted), renumbering the list. */
export async function createStatus(roomId, input = {}) {
  const room = text(roomId, 200);
  if (!room) throw new Error("roomId is required");
  const name = statusName(input?.name);
  if (!name) throw new Error("status name is required");
  const color = statusColor(input?.color) || "slate";
  const kind = statusKind(input?.kind);
  const wantedOrder = input?.order;
  return transaction(async () => {
    const db = client();
    if (!(await db.room.findUnique({ where: { id: room }, select: { id: true } }))) {
      throw new Error(`unknown room ${room}`);
    }
    const siblings = await db.status.findMany({ where: { roomId: room }, orderBy: STATUS_ORDER });
    let position = siblings.length;
    if (wantedOrder !== undefined && wantedOrder !== null) {
      if (!Number.isInteger(wantedOrder) || wantedOrder < 0) throw new Error("status order must be a whole number");
      position = Math.min(wantedOrder, siblings.length);
    }
    let id;
    do {
      id = newStatusId();
    } while (await db.status.findUnique({ where: { id }, select: { id: true } }));
    await db.status.create({
      data: { id, roomId: room, name, color, order: position, kind, isDefault: false },
    });
    const ordered = [...siblings, { id }];
    ordered.splice(position, 0, ordered.pop());
    for (let at = 0; at < ordered.length; at += 1) {
      await db.status.update({ where: { id: ordered[at].id }, data: { order: at } });
    }
    return statusView(await db.status.findUnique({ where: { id } }));
  });
}

/** Rename, recolour, retag or move one status; `order` renumbers the list. */
export async function updateStatus(roomId, id, patch = {}) {
  const room = text(roomId, 200);
  const statusId = text(id, 200);
  if (!room || !statusId) throw new Error("roomId and status id are required");
  return transaction(async () => {
    const db = client();
    const row = await db.status.findFirst({ where: { id: statusId, roomId: room } });
    if (!row) throw new Error(`unknown status ${statusId}`);
    const data = {};
    if (Object.hasOwn(patch, "name")) {
      const name = statusName(patch.name);
      if (!name) throw new Error("status name is required");
      data.name = name;
    }
    if (Object.hasOwn(patch, "color")) {
      const color = statusColor(patch.color);
      if (!color) throw new Error("status color is required");
      data.color = color;
    }
    if (Object.hasOwn(patch, "kind")) data.kind = statusKind(patch.kind);
    const moving = Object.hasOwn(patch, "order");
    if (moving) {
      if (!Number.isInteger(patch.order) || patch.order < 0) throw new Error("status order must be a whole number");
      const siblings = (await db.status.findMany({ where: { roomId: room }, orderBy: STATUS_ORDER })).filter(
        (entry) => entry.id !== statusId,
      );
      const position = Math.min(patch.order, siblings.length);
      const ordered = [...siblings];
      ordered.splice(position, 0, row);
      for (let at = 0; at < ordered.length; at += 1) {
        await db.status.update({
          where: { id: ordered[at].id },
          data: { ...(ordered[at].id === statusId ? data : {}), order: at },
        });
      }
    } else if (Object.keys(data).length) {
      await db.status.update({ where: { id: statusId }, data });
    }
    return statusView(await db.status.findUnique({ where: { id: statusId } }));
  });
}

/**
 * Remove a status. Every board in it moves to the room's ToDo in the same
 * transaction; when the ToDo itself is removed, the first remaining status is
 * the fallback (and a room with no status left leaves its boards unset).
 */
export async function deleteStatus(roomId, id) {
  const room = text(roomId, 200);
  const statusId = text(id, 200);
  if (!room || !statusId) throw new Error("roomId and status id are required");
  return transaction(async () => {
    const db = client();
    const row = await db.status.findFirst({ where: { id: statusId, roomId: room } });
    if (!row) throw new Error(`unknown status ${statusId}`);
    const remaining = await db.status.findMany({
      where: { roomId: room, id: { not: statusId } },
      orderBy: STATUS_ORDER,
    });
    const fallback =
      remaining.find((entry) => entry.kind === "todo") ||
      remaining.find((entry) => entry.name.trim().toLowerCase() === "todo") ||
      remaining[0] ||
      null;
    const moved = await db.board.updateMany({
      where: { statusId },
      data: { statusId: fallback?.id ?? null },
    });
    await db.status.delete({ where: { id: statusId } });
    for (let at = 0; at < remaining.length; at += 1) {
      await db.status.update({ where: { id: remaining[at].id }, data: { order: at } });
    }
    return { status: statusView(row), fallbackStatusId: fallback?.id ?? null, movedBoards: moved.count };
  });
}

/** Put one board in a status (null clears it). The status must be in its room. */
export async function setBoardStatus(boardId, statusId) {
  const id = text(boardId, 200);
  if (!id) throw new Error("board id is required");
  return transaction(async () => {
    const db = client();
    const board = await db.board.findUnique({ where: { id } });
    if (!board) throw new Error(`unknown board ${id}`);
    if (statusId === null || statusId === undefined || statusId === "") {
      await db.board.update({ where: { id }, data: { statusId: null } });
      return null;
    }
    const wanted = text(statusId, 200);
    const status = await db.status.findUnique({ where: { id: wanted } });
    if (!status) throw new Error(`unknown status ${wanted}`);
    if (!board.roomId || status.roomId !== board.roomId) throw new Error("status belongs to another room");
    await db.board.update({ where: { id }, data: { statusId: wanted } });
    return statusView(status);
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
    const existing = new Set((await db.room.findMany({ select: { id: true } })).map((row) => row.id));
    if (ids.length) {
      await db.roomMember.deleteMany({ where: { roomId: { notIn: ids } } });
      await db.room.deleteMany({ where: { id: { notIn: ids } } });
    } else {
      await db.roomMember.deleteMany({});
      await db.room.deleteMany({});
    }
    // statuses belong to a room; a removed room leaves no column behind, and a
    // board that named it loses the status with the room
    await db.status.deleteMany({ where: ids.length ? { roomId: { notIn: ids } } : {} });
    await db.board.updateMany({
      where: ids.length ? { roomId: { notIn: ids } } : {},
      data: { statusId: null },
    });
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
      if (!existing.has(room.id)) await seedDefaultStatuses(room.id);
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

const categoryRow = (group) => ({
  id: group.id,
  roomId: text(group.roomId, 200) || "",
  name: typeof group.name === "string" ? group.name : "",
  color: typeof group.color === "string" ? group.color : "violet",
  createdAt: iso(group.createdAt) || new Date(),
  updatedAt: iso(group.updatedAt) || new Date(),
  createdBy: jsonText(group.createdBy),
  updatedBy: jsonText(group.updatedBy),
});

const sameName = (a, b) => String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();

/**
 * File each global category in the room whose boards use it, copying it into
 * every other such room. This is the logic the old boot migration ran; doing it
 * inside the import transaction means the database is already in the shape the
 * sidebar branch produces before the first request.
 */
async function scopeCategories() {
  const db = client();
  const rooms = await db.room.findMany({ orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  if (!rooms.length) return;
  const roomIds = new Set(rooms.map((room) => room.id));
  const groups = await db.category.findMany({ orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  if (!groups.length) return;
  const pending = groups.filter((group) => !roomIds.has(group.roomId));
  if (!pending.length) return;

  const defaultRoom = rooms.find((room) => room.everyone) || rooms[0];
  const order = new Map(rooms.map((room, at) => [room.id, at]));
  const byOrder = (a, b) => (order.get(a) ?? 1e9) - (order.get(b) ?? 1e9);
  const boards = await db.board.findMany();
  const links = await db.boardCategory.findMany();
  const linkOf = new Map(links.map((link) => [link.boardId, link.categoryId]));
  const pendingIds = new Set(pending.map((group) => group.id));

  const used = new Map();
  for (const board of boards) {
    const categoryId = linkOf.get(board.id);
    if (!categoryId || !pendingIds.has(categoryId)) continue;
    const room = roomIds.has(board.roomId) ? rooms.find((entry) => entry.id === board.roomId) : defaultRoom;
    if (!room) continue;
    const list = used.get(categoryId) || [];
    list.push({ id: board.id, roomId: room.id });
    used.set(categoryId, list);
  }

  const now = new Date();
  const all = groups.map((group) => ({ ...group }));
  const copies = [];
  const moves = [];
  for (const group of pending) {
    const linksFor = used.get(group.id) || [];
    const inUse = [...new Set(linksFor.map((link) => link.roomId))].sort(byOrder);
    const homeId = inUse.includes(defaultRoom.id) ? defaultRoom.id : inUse[0] || defaultRoom.id;
    for (const roomId of inUse) {
      if (roomId === homeId) continue;
      let target = all.find((entry) => entry.roomId === roomId && sameName(entry.name, group.name));
      if (!target) {
        let id;
        do {
          id = `grp_${Math.random().toString(16).slice(2, 10).padEnd(8, "0").slice(0, 8)}`;
        } while (all.some((entry) => entry.id === id));
        target = {
          ...group,
          id: GROUP_ID_RE.test(id) ? id : `grp_${Date.now().toString(16).slice(-8)}`,
          roomId,
          createdAt: now,
          updatedAt: now,
        };
        all.push(target);
        copies.push(target);
      }
      for (const link of linksFor.filter((entry) => entry.roomId === roomId)) {
        moves.push({ boardId: link.id, from: group.id, to: target.id });
      }
    }
    group.roomId = homeId;
  }

  for (const copy of copies) {
    await db.category.create({ data: categoryRow(copy) });
  }
  for (const group of pending) {
    await db.category.update({ where: { id: group.id }, data: { roomId: group.roomId, updatedAt: new Date() } });
  }
  for (const move of moves) {
    await db.boardCategory.deleteMany({ where: { boardId: move.boardId, categoryId: move.from } });
    await db.boardCategory.create({ data: { boardId: move.boardId, categoryId: move.to } });
  }
}

/**
 * Import the legacy JSON layout once. Everything — rooms, members, categories,
 * board metadata, category links, history annotations, then the old room and
 * category migration logic — happens in one transaction, and the marker row is
 * written in it. A second start finds the marker and touches nothing.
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

    const roomFile = await readJson(join(dataDir, ".rooms.json"));
    const roomList = Array.isArray(roomFile?.rooms) ? roomFile.rooms.filter((room) => ROOM_ID_RE.test(String(room?.id || ""))) : [];
    const groupFile = await readJson(join(dataDir, ".groups.json"));
    const groupList = Array.isArray(groupFile?.groups) ? groupFile.groups.filter((group) => GROUP_ID_RE.test(String(group?.id || ""))) : [];
    const boardIds = await scanBoardIds(dataDir);

    for (const room of roomList) {
      await db.room.create({ data: roomRow(room) });
      await seedDefaultStatuses(room.id);
      const members = Array.isArray(room.members) ? room.members : [];
      for (const member of members) {
        if (!member?.userId) continue;
        await db.roomMember.create({
          data: {
            roomId: room.id,
            userId: text(member.userId, 200),
            role: text(member.role, 40) || "member",
            addedBy: jsonText(member.addedBy),
            addedAt: iso(member.addedAt) || new Date(),
          },
        });
      }
    }

    const liveGroups = new Set(groupList.map((group) => group.id));
    for (const group of groupList) await db.category.create({ data: categoryRow(group) });

    for (const id of boardIds) {
      const folder = join(dataDir, id);
      const meta =
        (await readJson(join(folder, "meta.json"))) ||
        (await readJson(join(dataDir, `${id}.meta.json`))) ||
        {};
      const legacyIds = Array.isArray(meta.groupIds) ? meta.groupIds.filter((value) => liveGroups.has(value)) : [];
      const single = liveGroups.has(meta.groupId) ? meta.groupId : null;
      const groupId = legacyIds[0] || single;
      await db.board.create({
        data: {
          id,
          ...boardRow({ ...meta, groupId: undefined }),
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
      if (groupId) await db.boardCategory.create({ data: { boardId: id, categoryId: groupId } });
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
      // room and filed every board and category in it. Do the same here.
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
      await seedDefaultStatuses(room.id);
      await db.board.updateMany({ data: { roomId: room.id } });
      await db.category.updateMany({ data: { roomId: room.id } });
    } else if (rooms.length) {
      const home = rooms.find((room) => room.everyone) || rooms[0];
      await db.board.updateMany({ where: { OR: [{ roomId: null }, { roomId: "" }] }, data: { roomId: home.id } });
    }
    await scopeCategories();
    const importedRooms = await db.room.findMany({ select: { id: true } });
    for (const room of importedRooms) await seedDefaultStatuses(room.id);
    const todos = new Map();
    for (const status of await db.status.findMany({ where: { kind: "todo" }, orderBy: STATUS_ORDER })) {
      if (!todos.has(status.roomId)) todos.set(status.roomId, status.id);
    }
    for (const board of await db.board.findMany({ where: { statusId: null }, select: { id: true, roomId: true } })) {
      const statusId = board.roomId ? todos.get(board.roomId) : null;
      if (statusId) await db.board.update({ where: { id: board.id }, data: { statusId } });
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
