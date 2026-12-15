#!/usr/bin/env node
/**
 * scripts/test-db.mjs — the database is the metadata store.
 *
 * The server writes rooms, statuses, tags, board metadata and history annotations
 * to DATA_DIR/boards.db and never to JSON again. This suite pins the module
 * contract directly, without HTTP:
 *
 *   - init() creates the schema in a fresh DATA_DIR and is safe to call twice;
 *   - the legacy import runs exactly once, keeps the JSON bytes untouched, and
 *     survives a second boot without duplicating a row;
 *   - a board's metadata round-trips (title, tags, room, status, actors) and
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
import { readBoardMeta, readRooms, readStatuses } from "./lib/metadata.mjs";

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
  await mkdir(join(dir, "board-a"), { recursive: true });
  await writeFile(join(dir, "board-a", "scene.excalidraw"), scene("ห้องเอ"));
  await writeFile(
    join(dir, "board-a", "meta.json"),
    JSON.stringify({
      title: "ห้องเอ",
      subtitle: "คำอธิบาย",
      tags: ["a", "b"],
      roomId: "room_aaaaaaaa",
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
  const roomsBefore = await readFile(join(dir, ".rooms.json"), "utf8");

  await boot(dir);
  assert.equal(await store.importLegacy(dir), true);
  assert.deepEqual(readRooms(dir).rooms.map((room) => room.name), ["ทั่วไป"]);
  // starts in the room default: an imported board is never without one
  assert.deepEqual(readStatuses(dir, "room_aaaaaaaa").map((status) => status.name), ["ToDo", "InProgress", "Done"]);
  const meta = readBoardMeta(dir, "board-a");
  assert.equal(meta.title, "ห้องเอ");
  assert.equal(meta.subtitle, "คำอธิบาย");
  assert.deepEqual(meta.tags, ["a", "b"]);
  assert.equal(meta.roomId, "room_aaaaaaaa");
  assert.equal(meta.statusId, "sts_aaaaaaaa_in_progress");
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
  assert.equal(await readFile(join(dir, ".rooms.json"), "utf8"), roomsBefore);
});

test("board metadata round-trips and clearing keeps the row", async () => {
  const dir = await freshDir();
  await boot(dir);
  await store.putRoomStore([
    { id: "room_aaaaaaaa", name: "ทั่วไป", color: "violet", everyone: true, members: [], createdAt: new Date(), updatedAt: new Date() },
  ]);
  await store.putBoardMeta("board-x", {
    title: "ชื่อ",
    type: "drawdb",
    subtitle: "คำอธิบาย",
    tags: ["t1", "t2"],
    roomId: "room_aaaaaaaa",
    createdBy: { id: "u-1", name: null },
    updatedBy: { id: "u-2", name: "สอง" },
  });
  const meta = await store.getBoardMeta("board-x");
  assert.equal(meta.title, "ชื่อ");
  assert.deepEqual(meta.tags, ["t1", "t2"]);
  assert.equal(meta.statusId, "sts_aaaaaaaa_in_progress");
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
  assert.equal(after.statusId, "sts_aaaaaaaa_in_progress", "a write without a status keeps the board's");
  assert.equal(after.subtitle, undefined);

  await store.clearBoardMeta("board-x");
  // clearing annotation fields must not turn a drawDB board back into Excalidraw;
  // the room and the status are what the board is, not annotations, so they stay
  assert.deepEqual(
    await store.getBoardMeta("board-x"),
    { roomId: "room_aaaaaaaa", statusId: "sts_aaaaaaaa_in_progress", type: "drawdb" },
    "the row stays, annotations are blank, the room, status, kind and version survive",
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
const statusNames = (statuses) => statuses.map((status) => status.name);
const tagNamed = (tags, name) => tags.find((tag) => tag.name === name);

test("importing an empty DATA_DIR seeds the default room's statuses", async () => {
  const dir = await freshDir();
  await boot(dir);
  await store.importLegacy(dir);
  const { rooms } = await store.getRoomStore();
  const [room] = rooms;
  assert.match(room.id, /^room_[0-9a-f]{8}$/);
  assert.deepEqual(statusNames(await store.listStatuses(room.id)), ["ToDo", "InProgress", "Done"]);
  assert.deepEqual(await store.listTags(room.id), [], "tags are a room's own vocabulary and start empty");
  await store.close();
});

test("every room starts with ToDo, InProgress and Done", async () => {
  const dir = await freshDir();
  await legacyFixture(dir);
  await boot(dir);
  await store.importLegacy(dir);

  let statuses = await store.listStatuses("room_aaaaaaaa");
  assert.deepEqual(statusNames(statuses), ["ToDo", "InProgress", "Done"]);
  assert.deepEqual(statuses.map((status) => status.color), ["slate", "amber", "teal"]);
  assert.deepEqual(statuses.map((status) => status.order), [0, 1, 2]);
  // the import leaves old boards tagless, and files them at the room's default
  assert.deepEqual(await store.getEffectiveTags("board-a"), []);
  assert.equal((await store.statusesForBoards(["board-a"]))["board-a"], "sts_aaaaaaaa_in_progress");

  // creating a room through the store seeds it too, and deleting a room takes
  // its tags (and any links) with it
  await store.putRoomStore([
    { id: "room_bbbbbbbb", name: "ใหม่", color: "blue", everyone: false, members: [] },
  ]);
  assert.deepEqual(statusNames(await store.listStatuses("room_bbbbbbbb")), ["ToDo", "InProgress", "Done"]);
  assert.deepEqual(await store.listStatuses("room_aaaaaaaa"), [], "and deleting a room takes its statuses");
  await store.close();
});

test("a deleted starter status stays deleted when the room is renamed", async () => {
  const dir = await freshDir();
  await boot(dir);
  await store.putRoomStore([{ id: "room_abababab", name: "เก่า", members: [] }]);
  const [todo] = await store.listStatuses("room_abababab");
  await store.deleteStatus("room_abababab", todo.id);
  await store.putRoomStore([{ id: "room_abababab", name: "ใหม่", members: [] }]);
  assert.deepEqual(statusNames(await store.listStatuses("room_abababab")), ["InProgress", "Done"]);
  await store.close();
});

test("tags can be created, reordered, renamed and deleted", async () => {
  const dir = await freshDir();
  await boot(dir);
  await store.putRoomStore([{ id: "room_cccccccc", name: "งาน", members: [] }]);
  const review = await store.createTag("room_cccccccc", { name: "  Review  ", color: "rose", order: 1 });
  assert.equal(review.name, "Review");
  assert.equal(review.color, "rose");
  let tags = await store.listTags("room_cccccccc");
  // an empty list has nowhere to insert at 1, so the first tag lands at 0
  assert.deepEqual(tagNames(tags), ["Review"]);
  assert.deepEqual(tags.map((tag) => tag.order), [0]);

  const moved = await store.updateTag("room_cccccccc", review.id, { name: "Reviewed", order: 3 });
  assert.equal(moved.name, "Reviewed");
  // updateTag clamps to the end of the list, and a one-tag list ends at 0
  assert.equal(moved.order, 0);
  tags = await store.listTags("room_cccccccc");
  assert.deepEqual(tagNames(tags), ["Reviewed"]);
  assert.deepEqual(tags.map((tag) => tag.order), [0]);

  const removed = await store.deleteTag("room_cccccccc", moved.id);
  assert.equal(removed.tag.name, "Reviewed");
  assert.deepEqual(await store.listTags("room_cccccccc"), []);

  await assert.rejects(() => store.createTag("room_cccccccc", { name: "  " }), /name is required/);
  await assert.rejects(() => store.updateTag("room_cccccccc", "tag_missing", { name: "x" }), /unknown tag/);
  await store.close();
});

test("board tags, statuses and moves", async () => {
  const dir = await freshDir();
  await boot(dir);
  await store.putRoomStore([{ id: "room_dddddddd", name: "ห้อง", members: [] }]);
  await store.putRoomStore([{ id: "room_dddddddd", name: "ห้อง", members: [] }, { id: "room_eeeeeeee", name: "อื่น", members: [] }]);

  // a room starts with statuses and no tags: a tag is something a person made
  assert.deepEqual(await store.listTags("room_dddddddd"), []);
  assert.deepEqual((await store.listStatuses("room_dddddddd")).map((status) => status.name), ["ToDo", "InProgress", "Done"]);
  const [todo, inProgress] = await store.listStatuses("room_dddddddd");

  // a board can carry many tags at once, and at most one status
  const first = await store.createTag("room_dddddddd", { name: "งาน" });
  const second = await store.createTag("room_dddddddd", { name: "ด่วน", color: "rose" });
  await store.putBoardMeta("board-tags", { roomId: "room_dddddddd" });
  await store.addBoardTag("board-tags", first.id);
  await store.addBoardTag("board-tags", second.id);
  assert.deepEqual((await store.getEffectiveTags("board-tags")).map((tag) => tag.name), ["งาน", "ด่วน"]);

  await store.setBoardStatus("board-tags", todo.id);
  assert.equal((await store.statusesForBoards(["board-tags"]))["board-tags"], todo.id);
  await store.setBoardStatus("board-tags", inProgress.id);
  assert.equal((await store.statusesForBoards(["board-tags"]))["board-tags"], inProgress.id, "one status replaces the other");
  await assert.rejects(() => store.setBoardStatus("board-tags", "sts_missing_todo"), /unknown status/);
  // a board never goes back to having no status
  await assert.rejects(() => store.setBoardStatus("board-tags", null), /must keep a status/);
  assert.equal((await store.statusesForBoards(["board-tags"]))["board-tags"], inProgress.id);

  // a status of another room is not this board's to use
  await store.setBoardStatus("board-tags", inProgress.id);
  const otherRoomTodo = (await store.listStatuses("room_eeeeeeee"))[0];
  await assert.rejects(() => store.setBoardStatus("board-tags", otherRoomTodo.id), /another room/);

  // moving re-files the board: its status belonged to the old room, so the
  // move starts it at the new room's default, and its tags no longer belong
  // here either
  await store.putBoardMeta("board-tags", { roomId: "room_eeeeeeee" });
  assert.equal((await store.statusesForBoards(["board-tags"]))["board-tags"], "sts_eeeeeeee_in_progress");
  assert.deepEqual(await store.getEffectiveTags("board-tags"), []);
  await store.close();
});

test("swapBoardTag replaces an own tag in one transaction", async () => {
  const dir = await freshDir();
  await boot(dir);
  await store.putRoomStore([{ id: "room_ffffffff", name: "ห้อง", members: [] }]);
  const first = await store.createTag("room_ffffffff", { name: "งาน" });
  const second = await store.createTag("room_ffffffff", { name: "ด่วน", color: "rose" });
  const status = (await store.listStatuses("room_ffffffff"))[0];
  await store.putBoardMeta("board-swap", { roomId: "room_ffffffff" });
  await store.addBoardTag("board-swap", first.id);
  await store.setBoardStatus("board-swap", status.id);

  const swapped = await store.swapBoardTag("board-swap", first.id, second.id);
  assert.deepEqual(swapped.map((tag) => tag.name), ["ด่วน"]);
  assert.equal((await store.statusesForBoards(["board-swap"]))["board-swap"], status.id, "a tag swap leaves the status alone");

  await assert.rejects(() => store.swapBoardTag("board-swap", first.id, second.id), /not on the board/);
  await assert.rejects(() => store.swapBoardTag("board-swap", second.id, second.id), /the same tag/);
  await store.close();
});

test("a tag or status from another room never attaches to a board", async () => {
  const dir = await freshDir();
  await boot(dir);
  await store.putRoomStore([
    { id: "room_11111111", name: "หนึ่ง", members: [] },
    { id: "room_22222222", name: "สอง", members: [] },
  ]);
  await store.putBoardMeta("board-room", { roomId: "room_11111111" });
  const other = (await store.createTag("room_22222222", { name: "อื่น" })).id;
  await assert.rejects(() => store.addBoardTag("board-room", other), /another room/);
  const otherStatus = (await store.listStatuses("room_22222222"))[0];
  await assert.rejects(() => store.setBoardStatus("board-room", otherStatus.id), /another room/);
  await assert.rejects(() => store.createTag("room_11111111", { name: "x", order: -1 }), /whole number/);
  await store.close();
});

test("deleting a tag, status, board or room cascades its links", async () => {
  const dir = await freshDir();
  await boot(dir);
  await store.putRoomStore([{ id: "room_33333333", name: "ห้อง", members: [] }]);
  const todo = await store.createTag("room_33333333", { name: "งาน" });
  const done = await store.createTag("room_33333333", { name: "เสร็จ", color: "teal" });
  const [status] = await store.listStatuses("room_33333333");
  const db = store.raw();

  await store.putBoardMeta("board-cascade", { roomId: "room_33333333" });
  await store.addBoardTag("board-cascade", todo.id);
  await store.setBoardStatus("board-cascade", status.id);
  assert.equal(await db.boardTag.count({ where: { boardId: "board-cascade" } }), 1);

  await store.deleteTag("room_33333333", todo.id);
  assert.equal(await db.boardTag.count({ where: { tagId: todo.id } }), 0);

  // a retired status takes no board with it: the board moves to the default
  await store.deleteStatus("room_33333333", status.id);
  assert.equal(
    (await store.statusesForBoards(["board-cascade"]))["board-cascade"],
    "sts_33333333_in_progress",
    "deleting a status moves its boards to the room's default",
  );

  await store.addBoardTag("board-cascade", done.id);
  await store.deleteBoardMeta("board-cascade");
  assert.equal(await db.boardTag.count({ where: { boardId: "board-cascade" } }), 0);

  await store.putBoardMeta("board-roomy", { roomId: "room_33333333" });
  await store.addBoardTag("board-roomy", done.id);
  await store.putRoomStore([]);
  assert.equal(await db.boardTag.count({ where: { boardId: "board-roomy" } }), 0);
  assert.equal(await db.tag.count({ where: { roomId: "room_33333333" } }), 0);
  assert.equal(await db.status.count({ where: { roomId: "room_33333333" } }), 0);
  await store.close();
});

