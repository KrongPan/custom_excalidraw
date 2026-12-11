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
    // a database written before tags existed has Board but no Tag
    await prisma.$queryRawUnsafe('SELECT 1 FROM "Tag" LIMIT 1');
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

export async function setDrawdbVersion(id, version) {
  if (!Number.isInteger(version) || version < 0) throw new Error(`invalid drawDB version: ${version}`);
  await client().board.update({ where: { id }, data: { drawdbVersion: version } });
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
    const saved = await db.board.findUnique({ where: { id }, select: { roomId: true } });
    await pruneBoardTags(id, saved?.roomId);
  });
}

/** Blank a board's sidecar but keep the row (and its history annotations). */
export async function clearBoardMeta(id) {
  return transaction(async () => {
    const db = client();
    await db.boardCategory.deleteMany({ where: { boardId: id } });
    await db.boardTag.deleteMany({ where: { boardId: id } });
    await db.board.updateMany({
      where: { id },
      data: {
        title: null,
        subtitle: null,
        tags: null,
        roomId: null,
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
      await pruneGroupTags(group.id, row.roomId);
    }
  });
}

/* --------------------------------------------------------------------- tags */

/* The three tags every room starts with. They are ordinary rows: rename,
 * recolour, reorder or delete them like any later tag. */
const DEFAULT_TAGS = [
  { key: "todo", name: "ToDo", color: "slate", kanban: true },
  { key: "in_progress", name: "InProgress", color: "amber", kanban: true },
  { key: "done", name: "Done", color: "teal", kanban: true },
];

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

/** Deterministic ids let the migration and the import seed the same rows. */
function defaultTagId(roomId, key) {
  const match = /^room_([0-9a-f]{8})$/.exec(roomId);
  const suffix = match ? match[1] : randomBytes(4).toString("hex");
  return `tag_${suffix}_${key}`;
}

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

/**
 * Create any missing default tags for one room. Called when a room is created
 * (store write or legacy import); calling it twice keeps the rows it already
 * finds, so a rename or a deleted default is never resurrected.
 */
async function seedDefaultTags(roomId) {
  const room = text(roomId, 200);
  if (!room) return;
  const db = client();
  for (let order = 0; order < DEFAULT_TAGS.length; order += 1) {
    const spec = DEFAULT_TAGS[order];
    const id = defaultTagId(room, spec.key);
    if (await db.tag.findUnique({ where: { id }, select: { id: true } })) continue;
    await db.tag.create({
      data: { id, roomId: room, name: spec.name, color: spec.color, order, kanban: spec.kanban === true },
    });
  }
}

/** Drop tag links that no longer belong to the board/group's room. */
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

async function pruneGroupTags(groupId, roomId) {
  const db = client();
  const extra = await prunedLinkWhere(db, roomId);
  await db.groupTag.deleteMany({ where: { groupId, ...extra } });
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
 * Remove a tag. Its board and group links go with it (ON DELETE CASCADE);
 * counting them first lets the caller tell whether anything was in use.
 */
export async function deleteTag(roomId, id) {
  const room = text(roomId, 200);
  const tagId = text(id, 200);
  if (!room || !tagId) throw new Error("roomId and tag id are required");
  return transaction(async () => {
    const db = client();
    const row = await db.tag.findFirst({ where: { id: tagId, roomId: room } });
    if (!row) throw new Error(`unknown tag ${tagId}`);
    const [boardLinks, groupLinks] = await Promise.all([
      db.boardTag.count({ where: { tagId } }),
      db.groupTag.count({ where: { tagId } }),
    ]);
    await db.tag.delete({ where: { id: tagId } });
    const remaining = await db.tag.findMany({ where: { roomId: room }, orderBy: TAG_ORDER });
    for (let at = 0; at < remaining.length; at += 1) {
      await db.tag.update({ where: { id: remaining[at].id }, data: { order: at } });
    }
    return { tag: tagView(row), removedBoardLinks: boardLinks, removedGroupLinks: groupLinks };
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

/** Put one of the room's tags on a group; a tag may only join its own room. */
export async function addGroupTag(groupId, tagId) {
  const group = text(groupId, 200);
  const tag = text(tagId, 200);
  if (!group || !tag) throw new Error("groupId and tagId are required");
  return transaction(async () => {
    const db = client();
    const category = await db.category.findUnique({ where: { id: group }, select: { id: true, roomId: true } });
    if (!category) throw new Error(`unknown group ${group}`);
    const found = await db.tag.findUnique({ where: { id: tag } });
    if (!found) throw new Error(`unknown tag ${tag}`);
    if (!category.roomId || found.roomId !== category.roomId) throw new Error(`tag ${tag} belongs to another room`);
    await db.groupTag.upsert({
      where: { groupId_tagId: { groupId: group, tagId: tag } },
      create: { groupId: group, tagId: tag },
      update: {},
    });
    return tagView(found);
  });
}

/** Remove one tag from a group; removing a missing link is a no-op. */
export async function removeGroupTag(groupId, tagId) {
  const group = text(groupId, 200);
  const tag = text(tagId, 200);
  if (!group || !tag) throw new Error("groupId and tagId are required");
  return transaction(async () => {
    const db = client();
    if (!(await db.category.findUnique({ where: { id: group }, select: { id: true } }))) {
      throw new Error(`unknown group ${group}`);
    }
    return (await db.groupTag.deleteMany({ where: { groupId: group, tagId: tag } })).count > 0;
  });
}

/**
 * The tags a batch of groups carries themselves, as a map id -> tag list.
 * Each entry is marked `source: "group"` so a board's inherited chip and a
 * group header's own chip share one shape.
 */
export async function groupTagsForGroups(groupIds = []) {
  const ids = [...new Set(groupIds.map((id) => text(id, 200)).filter(Boolean))];
  if (!ids.length) return {};
  const db = client();
  const links = await db.groupTag.findMany({ where: { groupId: { in: ids } }, include: { tag: true } });
  const result = {};
  for (const groupId of ids) result[groupId] = [];
  for (const link of links) {
    if (!result[link.groupId]) continue;
    result[link.groupId].push({ ...tagView(link.tag), source: "group", sourceId: link.groupId });
  }
  for (const groupId of ids) result[groupId].sort(byTagOrder);
  return result;
}

/** How many boards and groups in a room carry each tag (delete confirmation). */
export async function countTagUsage(roomId) {
  const room = text(roomId, 200);
  if (!room) return {};
  const db = client();
  const tags = await db.tag.findMany({ where: { roomId: room }, select: { id: true } });
  if (!tags.length) return {};
  const ids = tags.map((row) => row.id);
  const [boardLinks, groupLinks] = await Promise.all([
    db.boardTag.findMany({ where: { tagId: { in: ids } }, select: { tagId: true } }),
    db.groupTag.findMany({ where: { tagId: { in: ids } }, select: { tagId: true } }),
  ]);
  const usage = {};
  for (const id of ids) usage[id] = { boards: 0, groups: 0 };
  for (const link of boardLinks) usage[link.tagId].boards += 1;
  for (const link of groupLinks) usage[link.tagId].groups += 1;
  return usage;
}

/**
 * Effective tags for a batch of boards: own tags first, then tags inherited
 * from the board's group(s), each entry carrying `source` and `sourceId`.
 * A tag already owned by the board is not repeated as inherited.
 */
export async function effectiveTagsForBoards(boardIds = []) {
  const ids = [...new Set(boardIds.map((id) => text(id, 200)).filter(Boolean))];
  if (!ids.length) return {};
  const db = client();
  const boards = await db.board.findMany({ where: { id: { in: ids } }, select: { id: true, roomId: true } });
  const ownLinks = await db.boardTag.findMany({ where: { boardId: { in: ids } }, include: { tag: true } });
  const groupLinks = await db.boardCategory.findMany({
    where: { boardId: { in: ids } },
    select: { boardId: true, categoryId: true },
  });
  const groupIds = [...new Set(groupLinks.map((link) => link.categoryId))];
  const groupTags = groupIds.length
    ? await db.groupTag.findMany({ where: { groupId: { in: groupIds } }, include: { tag: true } })
    : [];
  const groupTagsByGroup = new Map();
  for (const link of groupTags) {
    if (!groupTagsByGroup.has(link.groupId)) groupTagsByGroup.set(link.groupId, []);
    groupTagsByGroup.get(link.groupId).push(link.tag);
  }
  const groupsByBoard = new Map();
  for (const link of groupLinks) {
    if (!groupsByBoard.has(link.boardId)) groupsByBoard.set(link.boardId, []);
    groupsByBoard.get(link.boardId).push(link.categoryId);
  }

  const result = {};
  for (const board of boards) {
    const roomId = board.roomId;
    const tags = new Map();
    for (const link of ownLinks) {
      if (link.boardId !== board.id) continue;
      if (!roomId || link.tag.roomId !== roomId) continue;
      tags.set(link.tag.id, { ...tagView(link.tag), source: "board", sourceId: board.id });
    }
    for (const groupId of groupsByBoard.get(board.id) || []) {
      for (const tag of groupTagsByGroup.get(groupId) || []) {
        if (!roomId || tag.roomId !== roomId || tags.has(tag.id)) continue;
        tags.set(tag.id, { ...tagView(tag), source: "group", sourceId: groupId });
      }
    }
    result[board.id] = [...tags.values()].sort(byTagOrder);
  }
  return result;
}

/** The board's own tags plus the tags inherited from its group(s). */
export async function getEffectiveTags(boardId) {
  const id = text(boardId, 200);
  if (!id) return [];
  const all = await effectiveTagsForBoards([id]);
  return all[id] || [];
}

/**
 * Swap one of a board's own tags for another tag in one transaction. An
 * inherited tag is deliberately not swappable: changing the board would lie
 * about the group, so the caller is told to edit the group instead.
 */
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
    if (!own) {
      const inherited = (await getEffectiveTags(board)).find((tag) => tag.id === from && tag.source === "group");
      if (inherited) throw new Error(`cannot swap inherited tag ${from}: it belongs to group ${inherited.sourceId}`);
      throw new Error(`tag ${from} is not on the board`);
    }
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
    // which ids already exist decides who gets starter tags: a room that is
    // merely being renamed must not get a deliberately deleted tag back
    const existing = new Set(
      ids.length
        ? (await db.room.findMany({ where: { id: { in: ids } }, select: { id: true } })).map((room) => room.id)
        : [],
    );
    if (ids.length) {
      await db.roomMember.deleteMany({ where: { roomId: { notIn: ids } } });
      await db.room.deleteMany({ where: { id: { notIn: ids } } });
      await db.tag.deleteMany({ where: { roomId: { notIn: ids } } });
    } else {
      await db.roomMember.deleteMany({});
      await db.room.deleteMany({});
      await db.tag.deleteMany({});
    }
    for (const id of ids) if (!existing.has(id)) await seedDefaultTags(id);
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
      const diagram = await readJson(join(folder, "drawdb.json"));
      const isDrawdb = existsSync(join(folder, "drawdb.json"));
      await db.board.create({
        data: {
          id,
          ...boardRow({ ...meta, groupId: undefined }),
          type: isDrawdb ? "drawdb" : "excalidraw",
          drawdbVersion: isDrawdb && Number.isInteger(diagram?.version) && diagram.version > 0 ? diagram.version : 0,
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
      await db.board.updateMany({ data: { roomId: room.id } });
      await db.category.updateMany({ data: { roomId: room.id } });
    } else if (rooms.length) {
      const home = rooms.find((room) => room.everyone) || rooms[0];
      await db.board.updateMany({ where: { OR: [{ roomId: null }, { roomId: "" }] }, data: { roomId: home.id } });
    }
    await scopeCategories();
    // existing boards get no tags on import; the rooms still get their starters
    for (const room of await db.room.findMany({ select: { id: true } })) await seedDefaultTags(room.id);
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
