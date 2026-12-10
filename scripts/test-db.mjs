#!/usr/bin/env node
/**
 * scripts/test-db.mjs — the database is the metadata store.
 *
 * The server writes rooms, categories, board metadata and history annotations
 * to DATA_DIR/boards.db and never to JSON again. This suite pins the module
 * contract directly, without HTTP:
 *
 *   - init() creates the schema in a fresh DATA_DIR and is safe to call twice;
 *   - the legacy import runs exactly once, keeps the JSON bytes untouched, and
 *     survives a second boot without duplicating a row;
 *   - a board's metadata round-trips (title, tags, room, category, actors) and
 *     clearing it keeps the row for history;
 *   - a transaction commits or rolls back as a unit, and nested calls join it;
 *   - concurrent writers on WAL do not lose an update.
 *
 *   node scripts/test-db.mjs
 */

import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as store from "../app/db.mjs";
import { readBoardMeta, readGroups, readRooms } from "./lib/metadata.mjs";

const dirs = [];

async function freshDir() {
  const dir = await mkdtemp(join(tmpdir(), "boards-db-test-"));
  dirs.push(dir);
  return dir;
}

async function boot(dir) {
  await store.close();
  process.env.DATA_DIR = dir;
  delete process.env.DATABASE_URL;
  await store.init();
}

test.after(async () => {
  await store.close();
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

const scene = (name) => `${JSON.stringify({ type: "excalidraw", version: 2, elements: [], appState: { name }, files: {} })}\n`;

async function legacyFixture(dir) {
  const now = "2026-01-01T00:00:00.000Z";
  await writeFile(
    join(dir, ".rooms.json"),
    JSON.stringify({
      version: 1,
      rooms: [{ id: "room_aaaaaaaa", name: "ทั่วไป", color: "violet", everyone: true, members: [], createdAt: now, updatedAt: now }],
    }),
  );
  await writeFile(
    join(dir, ".groups.json"),
    JSON.stringify({ version: 1, groups: [{ id: "grp_11112222", name: "งาน", color: "blue", roomId: "room_aaaaaaaa", createdAt: now, updatedAt: now }] }),
  );
  await mkdir(join(dir, "board-a"), { recursive: true });
  await writeFile(join(dir, "board-a", "scene.excalidraw"), scene("ห้องเอ"));
  await writeFile(
    join(dir, "board-a", "meta.json"),
    JSON.stringify({
      title: "ห้องเอ",
      subtitle: "คำอธิบาย",
      tags: ["a", "b"],
      roomId: "room_aaaaaaaa",
      groupIds: ["grp_11112222"],
      createdBy: { id: "u-1", name: "หนึ่ง" },
      createdAt: now,
    }),
  );
  await mkdir(join(dir, "board-a", "history"), { recursive: true });
  await writeFile(
    join(dir, "board-a", "history", "index.json"),
    JSON.stringify({ files: { "2026-01-01T00-00-00-000Z.json.gz": { by: { id: "u-1" }, savedAt: now } } }),
  );
  await mkdir(join(dir, "board-b"), { recursive: true });
  await writeFile(join(dir, "board-b", "scene.excalidraw"), scene("ห้องบี"));
}

test("a fresh DATA_DIR gets the schema, WAL and a marker", async () => {
  const dir = await freshDir();
  await boot(dir);
  assert.equal((await store.listBoardIdsFromDb()).length, 0);
  assert.equal(await stat(join(dir, "boards.db")).then(() => true, () => false), true);
  assert.equal(await store.importLegacy(dir), true, "the first import writes the marker");
  assert.equal(await store.importLegacy(dir), false, "the marker makes the second call a no-op");
  await store.close();
  // init is safe to repeat on an existing database
  await boot(dir);
  assert.equal((await store.listBoardIdsFromDb()).length, 0);
});

test("the legacy import runs once and leaves the JSON untouched", async () => {
  const dir = await freshDir();
  await legacyFixture(dir);
  const metaBefore = await readFile(join(dir, "board-a", "meta.json"), "utf8");
  const groupsBefore = await readFile(join(dir, ".groups.json"), "utf8");
  const roomsBefore = await readFile(join(dir, ".rooms.json"), "utf8");

  await boot(dir);
  assert.equal(await store.importLegacy(dir), true);
  assert.deepEqual(readRooms(dir).rooms.map((room) => room.name), ["ทั่วไป"]);
  assert.deepEqual(readGroups(dir).groups.map((group) => group.name), ["งาน"]);
  const meta = readBoardMeta(dir, "board-a");
  assert.equal(meta.title, "ห้องเอ");
  assert.equal(meta.subtitle, "คำอธิบาย");
  assert.deepEqual(meta.tags, ["a", "b"]);
  assert.equal(meta.roomId, "room_aaaaaaaa");
  assert.equal(meta.groupId, "grp_11112222");
  assert.deepEqual(meta.createdBy, { id: "u-1", name: "หนึ่ง" });
  const history = await store.getHistoryIndex("board-a");
  assert.deepEqual(Object.keys(history), ["2026-01-01T00-00-00-000Z.json.gz"]);

  // a second boot, and the rows do not double
  await boot(dir);
  assert.equal(await store.importLegacy(dir), false);
  assert.equal((await store.listBoardIdsFromDb()).length, 2);
  await store.close();

  assert.equal(await readFile(join(dir, "board-a", "meta.json"), "utf8"), metaBefore);
  assert.equal(await readFile(join(dir, ".groups.json"), "utf8"), groupsBefore);
  assert.equal(await readFile(join(dir, ".rooms.json"), "utf8"), roomsBefore);
});

test("board metadata round-trips and clearing keeps the row", async () => {
  const dir = await freshDir();
  await boot(dir);
  await store.putRoomStore([
    { id: "room_aaaaaaaa", name: "ทั่วไป", color: "violet", everyone: true, members: [], createdAt: new Date(), updatedAt: new Date() },
  ]);
  await store.putGroupStore([
    { id: "grp_11112222", name: "งาน", color: "blue", roomId: "room_aaaaaaaa", createdAt: new Date(), updatedAt: new Date() },
  ]);
  await store.putBoardMeta("board-x", {
    title: "ชื่อ",
    subtitle: "คำอธิบาย",
    tags: ["t1", "t2"],
    roomId: "room_aaaaaaaa",
    groupId: "grp_11112222",
    createdBy: { id: "u-1", name: null },
    updatedBy: { id: "u-2", name: "สอง" },
  });
  const meta = await store.getBoardMeta("board-x");
  assert.equal(meta.title, "ชื่อ");
  assert.deepEqual(meta.tags, ["t1", "t2"]);
  assert.equal(meta.groupId, "grp_11112222");
  assert.equal(meta.roomId, "room_aaaaaaaa");
  assert.deepEqual(meta.createdBy, { id: "u-1", name: null });
  assert.deepEqual(meta.updatedBy, { id: "u-2", name: "สอง" });

  // an empty patch shape still owns the row
  await store.putBoardMeta("board-x", { title: "ใหม่" });
  const after = await store.getBoardMeta("board-x");
  assert.equal(after.title, "ใหม่");
  assert.equal(after.groupId, undefined, "a write without a group clears the link");
  assert.equal(after.subtitle, undefined);

  await store.clearBoardMeta("board-x");
  assert.deepEqual(await store.getBoardMeta("board-x"), {}, "the row stays, the metadata is blank");
  assert.deepEqual(await store.listBoardIdsFromDb(), ["board-x"]);

  await store.deleteBoardMeta("board-x");
  assert.deepEqual(await store.listBoardIdsFromDb(), []);
  assert.deepEqual(await store.getBoardMeta("board-x"), {});
});

test("a transaction commits or rolls back as a unit, and nesting joins it", async () => {
  const dir = await freshDir();
  await boot(dir);
  await store.transaction(async () => {
    await store.putBoardMeta("board-tx", { title: "a" });
    await store.transaction(async () => {
      await store.putBoardMeta("board-tx", { title: "b" });
    });
  });
  assert.equal((await store.getBoardMeta("board-tx")).title, "b");

  await assert.rejects(
    store.transaction(async () => {
      await store.putBoardMeta("board-tx", { title: "c" });
      throw new Error("rollback");
    }),
    /rollback/,
  );
  assert.equal((await store.getBoardMeta("board-tx")).title, "b", "the failed transaction left no trace");
});

test("concurrent writers keep every row", async () => {
  const dir = await freshDir();
  await boot(dir);
  await Promise.all(
    Array.from({ length: 12 }, (_, i) => store.putBoardMeta(`board-${i}`, { title: `title ${i}` })),
  );
  const ids = (await store.listBoardIdsFromDb()).sort();
  assert.deepEqual(ids, Array.from({ length: 12 }, (_, i) => `board-${i}`).sort());
  for (const i of [0, 5, 11]) assert.equal((await store.getBoardMeta(`board-${i}`)).title, `title ${i}`);
});

test("DATABASE_URL wins over DATA_DIR", async () => {
  const dir = await freshDir();
  await store.close();
  process.env.DATA_DIR = dir;
  process.env.DATABASE_URL = `file:${join(dir, "elsewhere.db")}`;
  assert.equal(store.databaseUrlFor(dir), `file:${join(dir, "elsewhere.db")}`);
  await store.init();
  assert.equal(await stat(join(dir, "elsewhere.db")).then(() => true, () => false), true);
  await store.close();
  delete process.env.DATABASE_URL;
});
