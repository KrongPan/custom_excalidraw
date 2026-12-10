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
  // a drawDB board written before the database: the placeholder scene makes it
  // visible, its old file version is carried into the new column
  await mkdir(join(dir, "board-db"), { recursive: true });
  await writeFile(join(dir, "board-db", "scene.excalidraw"), scene("ว่าง"));
  await writeFile(
    join(dir, "board-db", "drawdb.json"),
    JSON.stringify({ version: 4, updatedAt: now, updatedBy: null, diagram: { tables: [], references: [] } }),
  );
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
  assert.equal((await store.getBoardMeta("board-a")).type, "excalidraw", "old boards default to Excalidraw");
  assert.equal((await store.getBoardMeta("board-db")).type, "drawdb");
  assert.equal(await store.getDrawdbVersion("board-db"), 4);
  const history = await store.getHistoryIndex("board-a");
  assert.deepEqual(Object.keys(history), ["2026-01-01T00-00-00-000Z.json.gz"]);

  // a second boot, and the rows do not double
  await boot(dir);
  assert.equal(await store.importLegacy(dir), false);
  assert.equal((await store.listBoardIdsFromDb()).length, 3);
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
    type: "drawdb",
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
  assert.equal(meta.type, "drawdb");
  await store.setDrawdbVersion("board-x", 7);
  assert.equal(await store.getDrawdbVersion("board-x"), 7);

  // an empty patch shape still owns the row
  await store.putBoardMeta("board-x", { title: "ใหม่" });
  const after = await store.getBoardMeta("board-x");
  assert.equal(after.title, "ใหม่");
  assert.equal(after.groupId, undefined, "a write without a group clears the link");
  assert.equal(after.subtitle, undefined);

  await store.clearBoardMeta("board-x");
  // clearing annotation fields must not turn a drawDB board back into Excalidraw
  assert.deepEqual(
    await store.getBoardMeta("board-x"),
    { type: "drawdb" },
    "the row stays, annotations are blank, the kind and version survive",
  );
  assert.equal(await store.getDrawdbVersion("board-x"), 7);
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

const tagNames = (tags) => tags.map((tag) => tag.name);
const tagNamed = (tags, name) => tags.find((tag) => tag.name === name);

test("importing an empty DATA_DIR seeds the default room's tags", async () => {
  const dir = await freshDir();
  await boot(dir);
  await store.importLegacy(dir);
  const { rooms } = await store.getRoomStore();
  const [room] = rooms;
  assert.match(room.id, /^room_[0-9a-f]{8}$/);
  assert.deepEqual(tagNames(await store.listTags(room.id)), ["ToDo", "InProgress", "Done"]);
  await store.close();
});

test("every room starts with ToDo, InProgress and Done", async () => {
  const dir = await freshDir();
  await legacyFixture(dir);
  await boot(dir);
  await store.importLegacy(dir);

  let tags = await store.listTags("room_aaaaaaaa");
  assert.deepEqual(tagNames(tags), ["ToDo", "InProgress", "Done"]);
  assert.deepEqual(tags.map((tag) => tag.color), ["slate", "amber", "teal"]);
  assert.deepEqual(tags.map((tag) => tag.order), [0, 1, 2]);
  // the import leaves old boards tagless
  assert.deepEqual(await store.getEffectiveTags("board-a"), []);

  // creating a room through the store seeds it too, and deleting a room takes
  // its tags (and any links) with it
  await store.putRoomStore([
    { id: "room_bbbbbbbb", name: "ใหม่", color: "blue", everyone: false, members: [] },
  ]);
  assert.deepEqual(tagNames(await store.listTags("room_bbbbbbbb")), ["ToDo", "InProgress", "Done"]);
  assert.deepEqual(await store.listTags("room_aaaaaaaa"), []);
  await store.close();
});

test("a deleted starter tag stays deleted when the room is renamed", async () => {
  const dir = await freshDir();
  await boot(dir);
  await store.putRoomStore([{ id: "room_abababab", name: "เก่า", members: [] }]);
  const [todo] = await store.listTags("room_abababab");
  await store.deleteTag("room_abababab", todo.id);
  await store.putRoomStore([{ id: "room_abababab", name: "ใหม่", members: [] }]);
  assert.deepEqual(tagNames(await store.listTags("room_abababab")), ["InProgress", "Done"]);
  await store.close();
});

test("tags can be created, reordered, renamed and deleted", async () => {
  const dir = await freshDir();
  await boot(dir);
  await store.putRoomStore([{ id: "room_cccccccc", name: "งาน", members: [] }]);
  await store.putGroupStore([]);

  const review = await store.createTag("room_cccccccc", { name: "  Review  ", color: "rose", order: 1 });
  assert.equal(review.name, "Review");
  assert.equal(review.color, "rose");
  let tags = await store.listTags("room_cccccccc");
  assert.deepEqual(tagNames(tags), ["ToDo", "Review", "InProgress", "Done"]);
  assert.deepEqual(tags.map((tag) => tag.order), [0, 1, 2, 3]);

  const moved = await store.updateTag("room_cccccccc", review.id, { name: "Reviewed", order: 3 });
  assert.equal(moved.name, "Reviewed");
  assert.equal(moved.order, 3);
  tags = await store.listTags("room_cccccccc");
  assert.deepEqual(tagNames(tags), ["ToDo", "InProgress", "Done", "Reviewed"]);
  assert.deepEqual(tags.map((tag) => tag.order), [0, 1, 2, 3]);

  const removed = await store.deleteTag("room_cccccccc", moved.id);
  assert.equal(removed.tag.name, "Reviewed");
  tags = await store.listTags("room_cccccccc");
  assert.deepEqual(tagNames(tags), ["ToDo", "InProgress", "Done"]);
  assert.deepEqual(tags.map((tag) => tag.order), [0, 1, 2]);

  await assert.rejects(() => store.createTag("room_cccccccc", { name: "  " }), /name is required/);
  await assert.rejects(() => store.updateTag("room_cccccccc", "tag_missing", { name: "x" }), /unknown tag/);
  await store.close();
});

test("board tags and group tags combine, and moves retract inheritance", async () => {
  const dir = await freshDir();
  await boot(dir);
  await store.putRoomStore([{ id: "room_dddddddd", name: "ห้อง", members: [] }]);
  await store.putRoomStore([{ id: "room_dddddddd", name: "ห้อง", members: [] }, { id: "room_eeeeeeee", name: "อื่น", members: [] }]);
  await store.putGroupStore([
    { id: "grp_aaaaaaaa", roomId: "room_dddddddd", name: "กลุ่มหนึ่ง", color: "blue" },
    { id: "grp_bbbbbbbb", roomId: "room_dddddddd", name: "กลุ่มสอง", color: "green" },
  ]);

  const roomTags = await store.listTags("room_dddddddd");
  const todo = tagNamed(roomTags, "ToDo");
  const inProgress = tagNamed(roomTags, "InProgress");
  const done = tagNamed(roomTags, "Done");
  // a board can carry many tags at once
  await store.putBoardMeta("board-tags", { roomId: "room_dddddddd", groupId: "grp_aaaaaaaa" });
  await store.addBoardTag("board-tags", todo.id);
  await store.addBoardTag("board-tags", done.id);
  await store.addGroupTag("grp_aaaaaaaa", inProgress.id);

  let effective = await store.getEffectiveTags("board-tags");
  assert.deepEqual(effective.map((tag) => tag.name), ["ToDo", "InProgress", "Done"]);
  assert.equal(effective.find((tag) => tag.name === "ToDo").source, "board");
  assert.equal(effective.find((tag) => tag.name === "InProgress").source, "group");
  assert.equal(effective.find((tag) => tag.name === "InProgress").sourceId, "grp_aaaaaaaa");

  // an own tag wins over the same tag inherited from the group
  await store.addBoardTag("board-tags", inProgress.id);
  effective = await store.getEffectiveTags("board-tags");
  assert.equal(effective.filter((tag) => tag.id === inProgress.id).length, 1);
  assert.equal(effective.find((tag) => tag.id === inProgress.id).source, "board");
  await store.removeBoardTag("board-tags", inProgress.id);

  // moving to a group without tags retracts the inherited one, own tags stay
  await store.putBoardMeta("board-tags", { roomId: "room_dddddddd", groupId: "grp_bbbbbbbb" });
  effective = await store.getEffectiveTags("board-tags");
  assert.deepEqual(effective.map((tag) => tag.name), ["ToDo", "Done"]);
  assert.ok(effective.every((tag) => tag.source === "board"));

  // moving to another room retracts own tags that no longer belong there
  await store.putBoardMeta("board-tags", { roomId: "room_eeeeeeee" });
  assert.deepEqual(await store.getEffectiveTags("board-tags"), []);
  await store.close();
});

test("swapBoardTag replaces an own tag and refuses inherited swaps", async () => {
  const dir = await freshDir();
  await boot(dir);
  await store.putRoomStore([{ id: "room_ffffffff", name: "ห้อง", members: [] }]);
  await store.putGroupStore([{ id: "grp_cccccccc", roomId: "room_ffffffff", name: "กลุ่ม", color: "blue" }]);
  const tags = await store.listTags("room_ffffffff");
  const todo = tagNamed(tags, "ToDo");
  const inProgress = tagNamed(tags, "InProgress");
  const done = tagNamed(tags, "Done");
  await store.putBoardMeta("board-swap", { roomId: "room_ffffffff", groupId: "grp_cccccccc" });
  await store.addBoardTag("board-swap", todo.id);
  await store.addGroupTag("grp_cccccccc", inProgress.id);

  const swapped = await store.swapBoardTag("board-swap", todo.id, done.id);
  assert.deepEqual(swapped.map((tag) => tag.name), ["InProgress", "Done"]);
  assert.equal(swapped.find((tag) => tag.name === "Done").source, "board");

  await assert.rejects(
    () => store.swapBoardTag("board-swap", inProgress.id, todo.id),
    /inherited tag.*grp_cccccccc/,
  );
  await store.close();
});

test("a tag from another room never attaches to a board or group", async () => {
  const dir = await freshDir();
  await boot(dir);
  await store.putRoomStore([
    { id: "room_11111111", name: "หนึ่ง", members: [] },
    { id: "room_22222222", name: "สอง", members: [] },
  ]);
  await store.putGroupStore([{ id: "grp_dddddddd", roomId: "room_11111111", name: "กลุ่ม", color: "blue" }]);
  await store.putBoardMeta("board-room", { roomId: "room_11111111" });
  const other = tagNamed(await store.listTags("room_22222222"), "ToDo");
  await assert.rejects(() => store.addBoardTag("board-room", other.id), /another room/);
  await assert.rejects(() => store.addGroupTag("grp_dddddddd", other.id), /another room/);
  await assert.rejects(() => store.createTag("room_11111111", { name: "x", order: -1 }), /whole number/);
  await store.close();
});

test("deleting a tag, group, board or room cascades its tag links", async () => {
  const dir = await freshDir();
  await boot(dir);
  await store.putRoomStore([{ id: "room_33333333", name: "ห้อง", members: [] }]);
  await store.putGroupStore([{ id: "grp_eeeeeeee", roomId: "room_33333333", name: "กลุ่ม", color: "blue" }]);
  const tags = await store.listTags("room_33333333");
  const todo = tagNamed(tags, "ToDo");
  const done = tagNamed(tags, "Done");
  const db = store.raw();

  await store.putBoardMeta("board-cascade", { roomId: "room_33333333", groupId: "grp_eeeeeeee" });
  await store.addBoardTag("board-cascade", todo.id);
  await store.addGroupTag("grp_eeeeeeee", done.id);
  assert.equal(await db.boardTag.count({ where: { boardId: "board-cascade" } }), 1);
  assert.equal(await db.groupTag.count({ where: { groupId: "grp_eeeeeeee" } }), 1);

  await store.deleteTag("room_33333333", todo.id);
  assert.equal(await db.boardTag.count({ where: { tagId: todo.id } }), 0);

  await store.putGroupStore([]);
  assert.equal(await db.groupTag.count({ where: { groupId: "grp_eeeeeeee" } }), 0);

  await store.deleteBoardMeta("board-cascade");
  assert.equal(await db.boardTag.count({ where: { boardId: "board-cascade" } }), 0);

  await store.putBoardMeta("board-roomy", { roomId: "room_33333333" });
  await store.addBoardTag("board-roomy", done.id);
  await store.putRoomStore([]);
  assert.equal(await db.boardTag.count({ where: { boardId: "board-roomy" } }), 0);
  assert.equal(await db.tag.count({ where: { roomId: "room_33333333" } }), 0);
  await store.close();
});
