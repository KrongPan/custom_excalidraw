/**
 * scripts/lib/metadata.mjs — read the metadata database from a test.
 *
 * The suites used to inspect `.groups.json`, `.rooms.json`, `meta.json` and
 * `history/index.json` directly. Those are import-only legacy files now, so the
 * assertions go to the one place the server writes: `DATA_DIR/boards.db`.
 * Node's built-in sqlite keeps this dependency-free and read-only.
 */

import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";

function open(dataDir) {
  return new DatabaseSync(join(dataDir, "boards.db"));
}

const parseTags = (value) => {
  if (value === null || value === undefined) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const actor = (id, name) => (id || name ? { id: id ?? null, name: name ?? null } : undefined);

const iso = (value) => {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "number") return new Date(value).toISOString();
  return value ?? null;
};

/** The shape GET /api/boards/:id/meta answers, straight from the row. */
export function readBoardMeta(dataDir, id) {
  const db = open(dataDir);
  try {
    const row = db.prepare('SELECT * FROM "Board" WHERE id = ?').get(id);
    if (!row) return null;
    const link = db
      .prepare('SELECT categoryId FROM "BoardCategory" WHERE boardId = ? ORDER BY createdAt ASC LIMIT 1')
      .get(id);
    // sparse, like the sidecar was: only what was actually stored
    const meta = {};
    if (row.title !== null) meta.title = row.title;
    if (row.subtitle !== null) meta.subtitle = row.subtitle;
    if (row.tags !== null) meta.tags = parseTags(row.tags);
    if (link) meta.groupId = link.categoryId;
    if (row.roomId !== null) meta.roomId = row.roomId;
    const createdBy = actor(row.createdById, row.createdByName);
    const updatedBy = actor(row.updatedById, row.updatedByName);
    if (createdBy) meta.createdBy = createdBy;
    if (updatedBy) meta.updatedBy = row.updatedBySoft ? { ...updatedBy, soft: true } : updatedBy;
    // the sidecar only carried updatedAt when an identity stamped the change;
    // the row's own updatedAt is bookkeeping for the database
    if (updatedBy && row.updatedAt) meta.updatedAt = iso(row.updatedAt);
    return meta;
  } finally {
    db.close();
  }
}

/** The shape `.groups.json` had: `{ version: 1, groups: [...] }`. */
export function readGroups(dataDir) {
  const db = open(dataDir);
  try {
    const rows = db.prepare('SELECT * FROM "Category" ORDER BY createdAt ASC, id ASC').all();
    return {
      version: 1,
      groups: rows.map((row) => {
        const group = { id: row.id, name: row.name, color: row.color, roomId: row.roomId };
        const createdBy = actor(row.createdById, row.createdByName);
        const updatedBy = actor(row.updatedById, row.updatedByName);
        if (createdBy) group.createdBy = createdBy;
        if (updatedBy) group.updatedBy = updatedBy;
        group.createdAt = iso(row.createdAt);
        group.updatedAt = iso(row.updatedAt);
        return group;
      }),
    };
  } finally {
    db.close();
  }
}

/** The shape `.rooms.json` had, members included. */
export function readRooms(dataDir) {
  const db = open(dataDir);
  try {
    const rooms = db.prepare('SELECT * FROM "Room" ORDER BY createdAt ASC, id ASC').all();
    const members = db.prepare('SELECT * FROM "RoomMember" ORDER BY addedAt ASC').all();
    return {
      version: 1,
      rooms: rooms.map((row) => ({
        id: row.id,
        name: row.name,
        color: row.color,
        everyone: Boolean(row.everyone),
        members: members
          .filter((member) => member.roomId === row.id)
          .map((member) => ({
            userId: member.userId,
            role: member.role,
            ...(member.addedBy ? { addedBy: JSON.parse(member.addedBy) } : {}),
            addedAt: iso(member.addedAt),
          })),
        createdAt: iso(row.createdAt),
        updatedAt: iso(row.updatedAt),
        ...(row.createdBy ? { createdBy: JSON.parse(row.createdBy) } : {}),
        ...(row.updatedBy ? { updatedBy: JSON.parse(row.updatedBy) } : {}),
      })),
    };
  } finally {
    db.close();
  }
}

/** `{ "<file>.excalidraw.gz": { by, savedAt } }`, the old index.json shape. */
export function readHistoryIndex(dataDir, id) {
  const db = open(dataDir);
  try {
    const rows = db.prepare('SELECT * FROM "HistoryNote" WHERE boardId = ?').all(id);
    const index = {};
    for (const row of rows) {
      index[row.name] = {
        ...(row.actorId || row.actorName ? { by: { id: row.actorId ?? null, name: row.actorName ?? null } } : {}),
        savedAt: iso(row.savedAt),
      };
    }
    return index;
  } finally {
    db.close();
  }
}

/** Raw query for a suite that wants to check a row really is gone. */
export function queryOne(dataDir, sql, ...params) {
  const db = open(dataDir);
  try {
    return db.prepare(sql).get(...params) ?? null;
  } finally {
    db.close();
  }
}
