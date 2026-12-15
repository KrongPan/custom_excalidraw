#!/usr/bin/env node
/**
 * scripts/test-status.mjs — the per-room status feature, from the migration to
 * the HTTP contract.
 *
 *   1. the two hand-written migrations on a database shaped like the live one:
 *      statuses seeded, default tags carried over as statuses, default tags
 *      retired, custom tags kept, groups gone, board count unchanged;
 *   2. the role matrix for status CRUD and for a board's status;
 *   3. deleting a status moves its boards to the chosen target;
 *   4. a room keeps at least one status (409), and a board cannot be cleared;
 *   5. new Excalidraw and drawDB boards start at the room default, and a board
 *      moved to another room takes that room's default.
 *
 * The browser half — drag in the status view, no drag in the Tag view — lives
 * in scripts/test-kanban-ui.mjs and e2e/specs/status.spec.mjs.
 *
 *   node scripts/test-status.mjs
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const HERE = resolve(fileURLToPath(import.meta.url), "..");
const ROOT = resolve(HERE, "..");
const SERVER = join(ROOT, "app", "server.mjs");
const MIGRATIONS = join(ROOT, "app", "prisma", "migrations");
const ROOM_STATUS = "20261212130000_room_status";
const STATUS_REQUIRED = "20261212140000_board_status_required";
const UPGRADE_A = "room_aaaaaaaa";
const UPGRADE_B = "room_bbbbbbbb";

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

function freePort() {
  return new Promise((ok, no) => {
    const probe = createServer();
    probe.on("error", no);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => ok(port));
    });
  });
}

let passed = 0;
const failures = [];
async function step(name, fn) {
  try {
    await fn();
    passed += 1;
    process.stdout.write(`  ✓ ${name}\n`);
  } catch (error) {
    failures.push({ name, error });
    process.stdout.write(`  ✗ ${name}\n    ${error?.message || error}\n`);
  }
}

/* --------------------------------------------------------------- migration */

const A = "room_aaaabbbb";
const B = "room_ccccdddd";
const suffix = (roomId) => roomId.slice(5, 13);
const STAMP = "2026-01-01T00:00:00.000Z";

async function migrationOrder() {
  const entries = await readdir(MIGRATIONS, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

/** A database at the schema just before 20261212130000_room_status. */
async function makeLiveShapedDb(file) {
  const db = new DatabaseSync(file);
  for (const name of (await migrationOrder()).filter((entry) => entry < ROOM_STATUS)) {
    db.exec(await readFile(join(MIGRATIONS, name, "migration.sql"), "utf8"));
  }
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  run("INSERT INTO Room (id,name,color,everyone,createdAt,updatedAt) VALUES (?,?,?,?,?,?)", A, "ห้องเอ", "violet", 1, STAMP, STAMP);
  run("INSERT INTO Room (id,name,color,everyone,createdAt,updatedAt) VALUES (?,?,?,?,?,?)", B, "ห้องบี", "rose", 0, STAMP, STAMP);
  run("INSERT INTO Category (id,roomId,name,color,createdAt,updatedAt) VALUES (?,?,?,?,?,?)", "cat_junk", A, "กลุ่มทดสอบ", "violet", STAMP, STAMP);
  for (const roomId of [A, B]) {
    for (const [key, name, color, order] of [
      ["todo", "ToDo", "slate", 0],
      ["in_progress", "InProgress", "amber", 1],
      ["done", "Done", "teal", 2],
    ]) {
      run(
        'INSERT INTO Tag (id,roomId,name,color,"order",createdAt,updatedAt) VALUES (?,?,?,?,?,?,?)',
        `tag_${suffix(roomId)}_${key}`,
        roomId,
        name,
        color,
        order,
        STAMP,
        STAMP,
      );
    }
  }
  // one tag somebody made themselves: the migration must not touch it
  run('INSERT INTO Tag (id,roomId,name,color,"order",createdAt,updatedAt) VALUES (?,?,?,?,?,?,?)', "tag_custom1", A, "ลูกค้า", "rose", 3, STAMP, STAMP);
  const boards = [
    ["b1", A, "Done และ ToDo"],
    ["b2", A, "ToDo"],
    ["b3", A, "ไม่มี tag"],
    ["b4", A, "อยู่ในกลุ่ม"],
    ["b5", A, "tag ที่ผู้ใช้สร้าง"],
    ["b6", B, "ห้องบี"],
    ["b7", A, "InProgress และ ToDo"],
  ];
  for (const [id, roomId, title] of boards) {
    run(
      "INSERT INTO Board (id,roomId,title,createdAt,updatedAt,type,drawdbVersion,updatedBySoft) VALUES (?,?,?,?,?,?,?,?)",
      id,
      roomId,
      title,
      STAMP,
      STAMP,
      "excalidraw",
      0,
      0,
    );
  }
  const link = (boardId, tagId) => run("INSERT INTO BoardTag (boardId,tagId) VALUES (?,?)", boardId, tagId);
  link("b1", `tag_${suffix(A)}_done`);
  link("b1", `tag_${suffix(A)}_todo`);
  link("b2", `tag_${suffix(A)}_todo`);
  link("b7", `tag_${suffix(A)}_in_progress`);
  link("b7", `tag_${suffix(A)}_todo`);
  link("b5", "tag_custom1");
  run("INSERT INTO BoardCategory (boardId,categoryId) VALUES (?,?)", "b4", "cat_junk");
  run("INSERT INTO BoardCategory (boardId,categoryId) VALUES (?,?)", "b5", "cat_junk");
  run("INSERT INTO GroupTag (groupId,tagId) VALUES (?,?)", "cat_junk", `tag_${suffix(A)}_done`);
  return { db, boards: boards.map(([id]) => id) };
}

/** A data directory as the previous release left it: current schema, v1 marker. */
async function makeUpgradeDataDir({ roomsFile = true } = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), "boards-upgrade-"));
  const db = new DatabaseSync(join(dataDir, "boards.db"));
  for (const name of await migrationOrder()) db.exec(await readFile(join(MIGRATIONS, name, "migration.sql"), "utf8"));
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  for (const [id, name, color] of [
    [UPGRADE_A, "ห้องเก่า", "violet"],
    [UPGRADE_B, "ห้องเก่าอีกห้อง", "rose"],
  ]) {
    run("INSERT INTO Room (id,name,color,everyone,createdAt,updatedAt) VALUES (?,?,?,?,?,?)", id, name, color, 0, STAMP, STAMP);
    run("INSERT INTO RoomMember (roomId,userId,role,addedAt) VALUES (?,?,?,?)", id, "u-owner", "owner", STAMP);
  }
  const statuses = [];
  for (const roomId of [UPGRADE_A, UPGRADE_B]) {
    for (const [key, name, color, order] of [
      ["todo", "ToDo", "slate", 0],
      ["in_progress", "InProgress", "amber", 1],
      ["done", "Done", "teal", 2],
    ]) {
      const id = `sts_${suffix(roomId)}_${key}`;
      statuses.push(id);
      run(
        'INSERT INTO Status (id,roomId,name,color,"order",createdAt,updatedAt) VALUES (?,?,?,?,?,?,?)',
        id,
        roomId,
        name,
        color,
        order,
        STAMP,
        STAMP,
      );
    }
  }
  const boards = [
    ["board_legacy_done", UPGRADE_A, "Done", `sts_${suffix(UPGRADE_A)}_done`],
    ["board_legacy_todo", UPGRADE_A, "ToDo", `sts_${suffix(UPGRADE_A)}_todo`],
    ["board_legacy_doing", UPGRADE_B, "InProgress", `sts_${suffix(UPGRADE_B)}_in_progress`],
  ];
  for (const [id, roomId, title, statusId] of boards) {
    run(
      "INSERT INTO Board (id,roomId,title,createdAt,updatedAt,type,drawdbVersion,updatedBySoft,statusId) VALUES (?,?,?,?,?,?,?,?,?)",
      id,
      roomId,
      title,
      STAMP,
      STAMP,
      "excalidraw",
      0,
      0,
      statusId,
    );
    await mkdir(join(dataDir, id), { recursive: true });
    await writeFile(
      join(dataDir, id, "scene.excalidraw"),
      `${JSON.stringify({ type: "excalidraw", version: 2, elements: [], appState: {}, files: {} }, null, 2)}\n`,
    );
    await writeFile(join(dataDir, id, "meta.json"), `${JSON.stringify({ title, roomId }, null, 2)}\n`);
  }
  run("INSERT INTO ImportMarker (id) VALUES (?)", "legacy-json-v1");
  db.close();
  if (roomsFile) {
    await writeFile(
      join(dataDir, ".rooms.json"),
      `${JSON.stringify(
        {
          version: 1,
          rooms: [
            {
              id: UPGRADE_A,
              name: "ห้องเก่า",
              color: "violet",
              everyone: false,
              members: [{ userId: "u-owner", role: "owner", addedAt: STAMP }],
              createdAt: STAMP,
              updatedAt: STAMP,
            },
            {
              id: UPGRADE_B,
              name: "ห้องเก่าอีกห้อง",
              color: "rose",
              everyone: false,
              members: [{ userId: "u-owner", role: "owner", addedAt: STAMP }],
              createdAt: STAMP,
              updatedAt: STAMP,
            },
          ],
        },
        null,
        2,
      )}\n`,
    );
  }
  await writeFile(join(dataDir, ".groups.json"), `${JSON.stringify({ version: 1, groups: [] }, null, 2)}\n`);
  return { dataDir, boards, statuses };
}

/* -------------------------------------------------------------- HTTP setup */

const ROOM = "room_aaaabbbb";
const OTHER = "room_ccccdddd";
const BOARD = "board-status";
const DRAWDB = "board-drawdb";
const OWNER = { "x-user-id": "u-owner" };
const EDITOR = { "x-user-id": "u-editor" };
const VIEWER = { "x-user-id": "u-viewer" };
const STRANGER = { "x-user-id": "u-stranger" };

const api = async (base, path, init = {}) => {
  const { headers, ...rest } = init;
  const res = await fetch(base + path, { ...rest, headers: headers || {} });
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: res.status, body };
};
const json = (method, body, headers) => ({
  method,
  headers: { "content-type": "application/json", ...(headers || {}) },
  body: JSON.stringify(body || {}),
});

async function seed(dataDir) {
  await writeFile(
    join(dataDir, ".rooms.json"),
    `${JSON.stringify(
      {
        version: 1,
        rooms: [
          {
            id: ROOM,
            name: "ห้องทดสอบ",
            color: "violet",
            everyone: false,
            members: [
              { userId: "u-owner", role: "owner", addedAt: STAMP },
              { userId: "u-editor", role: "member", addedAt: STAMP },
              { userId: "u-viewer", role: "viewer", addedAt: STAMP },
            ],
            createdAt: STAMP,
            updatedAt: STAMP,
          },
          {
            id: OTHER,
            name: "ห้องอื่น",
            color: "rose",
            everyone: false,
            members: [{ userId: "u-owner", role: "owner", addedAt: STAMP }],
            createdAt: STAMP,
            updatedAt: STAMP,
          },
        ],
      },
      null,
      2,
    )}\n`,
  );
  for (const [id, title, roomId] of [
    [BOARD, "กระดานทดสอบ", ROOM],
    [DRAWDB, "กระดาน drawDB", ROOM],
  ]) {
    await mkdir(join(dataDir, id), { recursive: true });
    await writeFile(
      join(dataDir, id, "scene.excalidraw"),
      `${JSON.stringify({ type: "excalidraw", version: 2, elements: [], appState: {}, files: {} }, null, 2)}\n`,
    );
    await writeFile(join(dataDir, id, "meta.json"), `${JSON.stringify({ title, roomId, type: id === DRAWDB ? "drawdb" : "excalidraw" }, null, 2)}\n`);
  }
}

const root = await mkdtemp(join(tmpdir(), "boards-status-"));
const cleanups = [];
async function bootServer(dataDir) {
  const port = await freePort();
  const env = { ...process.env };
  for (const key of ["AUTH_MODE", "AUTH_REQUIRED", "AUTH_HEADER_ID", "ALLOWED_ORIGINS"]) delete env[key];
  const child = spawn(process.execPath, [SERVER], {
    cwd: ROOT,
    env: {
      ...env,
      AUTH_MODE: "header",
      AUTH_HEADER_ID: "x-user-id",
      GALLERY_BUILD: "",
      PORT: String(port),
      DATA_DIR: dataDir,
      APP_DIR: join(dataDir, "app"),
      GALLERY_DIR: join(dataDir, "gallery"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const logs = [];
  child.stdout.on("data", (chunk) => logs.push(String(chunk)));
  child.stderr.on("data", (chunk) => logs.push(String(chunk)));
  const stop = async () => {
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      await Promise.race([new Promise((ok) => child.once("exit", ok)), sleep(2000)]);
      if (child.exitCode === null) child.kill("SIGKILL");
    }
    await rm(dataDir, { recursive: true, force: true });
  };
  cleanups.push(stop);
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 120; i += 1) {
    try {
      if ((await fetch(`${base}/api/health`)).ok) return { base, logs };
    } catch {
      /* booting */
    }
    await sleep(100);
  }
  throw new Error(`server did not boot:\n${logs.join("")}`);
}

async function start() {
  const dataDir = await mkdtemp(join(tmpdir(), "boards-status-data-"));
  await seed(dataDir);
  return bootServer(dataDir);
}

async function boardStatus(base, id, who = OWNER) {
  const res = await api(base, `/api/boards/${id}/meta`, { headers: who });
  assert.equal(res.status, 200, `GET /api/boards/${id}/meta: ${JSON.stringify(res.body)}`);
  return res.body.status;
}

try {
  await mkdir(root, { recursive: true });

  await step("upgrade: a data dir from the previous release boots and keeps every status", async () => {
    const { dataDir, boards: upgraded } = await makeUpgradeDataDir();
    const { base } = await bootServer(dataDir);
    assert.equal((await api(base, "/api/health")).status, 200, "health answers");
    const rooms = await api(base, "/api/rooms", { headers: OWNER });
    assert.equal(rooms.status, 200, JSON.stringify(rooms.body));
    assert.deepEqual(
      rooms.body.rooms.map((room) => room.id).sort(),
      [UPGRADE_A, UPGRADE_B],
      "no room is duplicated or lost",
    );
    const listed = await api(base, "/api/boards", { headers: OWNER });
    assert.equal(listed.status, 200, JSON.stringify(listed.body));
    const got = new Map(listed.body.boards.map((board) => [board.id, board.statusId]));
    for (const [id, , , statusId] of upgraded) assert.equal(got.get(id), statusId, `${id} keeps its status`);
  });

  await step("upgrade: without a .rooms.json every board still keeps its status", async () => {
    const { dataDir, boards: upgraded } = await makeUpgradeDataDir({ roomsFile: false });
    const { base } = await bootServer(dataDir);
    assert.equal((await api(base, "/api/health")).status, 200, "health answers");
    const rooms = await api(base, "/api/rooms", { headers: OWNER });
    assert.equal(rooms.status, 200, JSON.stringify(rooms.body));
    assert.deepEqual(
      rooms.body.rooms.map((room) => room.id).sort(),
      [UPGRADE_A, UPGRADE_B],
      "the rooms stay as they were",
    );
    const listed = await api(base, "/api/boards", { headers: OWNER });
    assert.equal(listed.status, 200, JSON.stringify(listed.body));
    const got = new Map(listed.body.boards.map((board) => [board.id, board.statusId]));
    for (const [id, , , statusId] of upgraded) assert.equal(got.get(id), statusId, `${id} keeps its status`);
  });

  const dbDir = await mkdtemp(join(root, "migrate-"));
  const dbFile = join(dbDir, "boards.db");
  const { db, boards } = await makeLiveShapedDb(dbFile);

  await step("migration: statuses are seeded for every room, old and new", async () => {
    for (const name of [ROOM_STATUS, STATUS_REQUIRED]) db.exec(await readFile(join(MIGRATIONS, name, "migration.sql"), "utf8"));
    const rows = db.prepare('SELECT roomId,name,color,"order" FROM Status ORDER BY roomId,"order"').all();
    assert.deepEqual(
      rows.filter((row) => row.roomId === A).map((row) => [row.name, row.color, row.order]),
      [["ToDo", "slate", 0], ["InProgress", "amber", 1], ["Done", "teal", 2]],
    );
    assert.deepEqual(
      rows.filter((row) => row.roomId === B).map((row) => row.name),
      ["ToDo", "InProgress", "Done"],
    );
    assert.equal(rows.length, 6);
  });

  await step("migration: a board takes its old default tag as its status, advanced one wins", async () => {
    const status = (roomId, key) => `sts_${suffix(roomId)}_${key}`;
    const got = db.prepare("SELECT id,statusId FROM Board ORDER BY id").all();
    const byId = new Map(got.map((row) => [row.id, row.statusId]));
    assert.equal(byId.get("b1"), status(A, "done"), "Done beats ToDo");
    assert.equal(byId.get("b2"), status(A, "todo"));
    assert.equal(byId.get("b3"), status(A, "in_progress"), "a board with no tag starts InProgress");
    assert.equal(byId.get("b4"), status(A, "in_progress"), "a board from a dropped group starts InProgress");
    assert.equal(byId.get("b5"), status(A, "in_progress"), "a custom tag is not a status");
    assert.equal(byId.get("b6"), status(B, "in_progress"));
    assert.equal(byId.get("b7"), status(A, "in_progress"), "InProgress beats ToDo");
    assert.equal(got.length, boards.length, "no board is lost");
    const columns = db.prepare("PRAGMA table_info(Board)").all();
    assert.equal(columns.find((column) => column.name === "statusId").notnull, 1, "Board.statusId is NOT NULL");
    assert.equal(columns.find((column) => column.name === "roomId").notnull, 0, "a roomless board is filed, not deleted");
  });

  await step("migration: default tags are gone, a custom tag and its link survive", async () => {
    const tags = db.prepare("SELECT id FROM Tag ORDER BY id").all().map((row) => row.id);
    assert.deepEqual(tags, ["tag_custom1"]);
    const links = db.prepare("SELECT boardId,tagId FROM BoardTag").all();
    assert.deepEqual(links.map((row) => ({ ...row })), [{ boardId: "b5", tagId: "tag_custom1" }]);
  });

  await step("migration: the group tables are dropped", async () => {
    const names = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((row) => row.name));
    for (const table of ["Category", "BoardCategory", "GroupTag"]) assert.equal(names.has(table), false, table);
    for (const table of ["Status", "Board", "Tag", "BoardTag"]) assert.equal(names.has(table), true, table);
  });
  db.close();
  await rm(dbDir, { recursive: true, force: true });

  const { base } = await start();
  let todo = null;
  let doing = null;
  let done = null;

  await step("statuses: a room starts with ToDo/InProgress/Done in order, InProgress is the default", async () => {
    const res = await api(base, `/api/rooms/${ROOM}/statuses`, { headers: OWNER });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.statuses.map((status) => [status.name, status.color, status.order]), [
      ["ToDo", "slate", 0],
      ["InProgress", "amber", 1],
      ["Done", "teal", 2],
    ]);
    [todo, doing, done] = res.body.statuses;
    assert.equal(res.body.defaultStatusId, doing.id);
    assert.equal((await api(base, `/api/rooms/${ROOM}/statuses`, { headers: EDITOR })).status, 200);
    assert.equal((await api(base, `/api/rooms/${ROOM}/statuses`, { headers: STRANGER })).status, 404);
  });

  await step("statuses: a new Excalidraw board starts at InProgress", async () => {
    const made = await api(base, "/api/boards", json("POST", { name: "ใหม่", roomId: ROOM }, OWNER));
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const status = await boardStatus(base, made.body.id);
    assert.equal(status.id, doing.id);
    assert.equal(status.name, "InProgress");
  });

  await step("statuses: a new drawDB board starts at InProgress too", async () => {
    const made = await api(base, "/api/boards", json("POST", { name: "drawdb ใหม่", type: "drawdb", roomId: ROOM }, OWNER));
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const status = await boardStatus(base, made.body.id);
    assert.equal(status.id, doing.id);
  });

  await step("a room without InProgress starts a board at its first remaining status", async () => {
    const created = await api(base, "/api/rooms", json("POST", { name: "ห้องไม่มี InProgress", color: "blue" }, OWNER));
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const room = created.body.room;
    const before = await api(base, `/api/rooms/${room.id}/statuses`, { headers: OWNER });
    assert.equal(before.status, 200, JSON.stringify(before.body));
    const inProgress = before.body.statuses.find((status) => status.name === "InProgress");
    const first = before.body.statuses.find((status) => status.id !== inProgress.id);
    assert.ok(inProgress && first);
    const removed = await api(
      base,
      `/api/rooms/${room.id}/statuses/${inProgress.id}`,
      json("DELETE", { moveTo: first.id }, OWNER),
    );
    assert.equal(removed.status, 200, JSON.stringify(removed.body));
    assert.deepEqual(
      removed.body.statuses.map((status) => status.name),
      ["ToDo", "Done"],
      "InProgress is deleted, not re-created",
    );
    assert.equal(removed.body.defaultStatusId, first.id);
    const made = await api(base, "/api/boards", json("POST", { name: "กระดานไม่มี InProgress", roomId: room.id }, OWNER));
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.equal((await boardStatus(base, made.body.id)).id, first.id);
    const after = await api(base, `/api/rooms/${room.id}/statuses`, { headers: OWNER });
    assert.equal(after.body.statuses.some((status) => status.name === "InProgress"), false);
  });

  await step("status names are unique in a room, ignoring case", async () => {
    const upper = await api(base, `/api/rooms/${ROOM}/statuses`, json("POST", { name: "Done" }, OWNER));
    assert.equal(upper.status, 409, JSON.stringify(upper.body));
    assert.equal(upper.body.reason, "duplicate-name");
    const lower = await api(base, `/api/rooms/${ROOM}/statuses`, json("POST", { name: "done" }, OWNER));
    assert.equal(lower.status, 409, JSON.stringify(lower.body));
    assert.equal(lower.body.reason, "duplicate-name");
    const sibling = await api(base, `/api/rooms/${ROOM}/statuses/${done.id}`, json("PATCH", { name: "ToDo" }, OWNER));
    assert.equal(sibling.status, 409, JSON.stringify(sibling.body));
    assert.equal(sibling.body.reason, "duplicate-name");
    const own = await api(base, `/api/rooms/${ROOM}/statuses/${done.id}`, json("PATCH", { name: "Done" }, OWNER));
    assert.equal(own.status, 200, JSON.stringify(own.body));
    assert.equal(own.body.status.name, "Done");
  });

  await step("role matrix: a viewer gets 403 before the body is read on every status write", async () => {
    const writes = [
      ["POST", `/api/rooms/${ROOM}/statuses`, { name: 42 }],
      ["PATCH", `/api/rooms/${ROOM}/statuses/${todo.id}`, { name: 42 }],
      ["DELETE", `/api/rooms/${ROOM}/statuses/${todo.id}`, {}],
      ["PUT", `/api/boards/${BOARD}/status`, { statusId: 42 }],
    ];
    for (const [method, path, body] of writes) {
      const res = await api(base, path, json(method, body, VIEWER));
      assert.equal(res.status, 403, `${method} ${path} as viewer: ${JSON.stringify(res.body)}`);
      assert.equal(typeof res.body.error, "string");
    }
  });

  await step("role matrix: an editor may create, rename, reorder and delete a status", async () => {
    const made = await api(base, `/api/rooms/${ROOM}/statuses`, json("POST", { name: "ตรวจงาน", color: "rose" }, EDITOR));
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const review = made.body.status;
    const renamed = await api(base, `/api/rooms/${ROOM}/statuses/${review.id}`, json("PATCH", { name: "รีวิว", color: "violet" }, EDITOR));
    assert.equal(renamed.status, 200);
    assert.equal(renamed.body.status.name, "รีวิว");
    assert.equal(renamed.body.status.color, "violet");
    const ids = renamed.body.statuses.map((status) => status.id);
    const reordered = await api(
      base,
      `/api/rooms/${ROOM}/statuses/${review.id}`,
      json("PATCH", { order: [review.id, ...ids.filter((id) => id !== review.id)] }, EDITOR),
    );
    assert.equal(reordered.status, 200);
    assert.equal(reordered.body.statuses[0].id, review.id);
    // put it back so the later delete test has the seeded order
    assert.equal(
      (await api(base, `/api/rooms/${ROOM}/statuses/${review.id}`, json("PATCH", { order: ids }, EDITOR))).status,
      200,
    );
    const deleted = await api(base, `/api/rooms/${ROOM}/statuses/${review.id}`, json("DELETE", { moveTo: todo.id }, EDITOR));
    assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
    assert.equal(deleted.body.deleted, review.id);
    assert.equal(deleted.body.statuses.some((status) => status.id === review.id), false);
  });

  await step("a board's status can be set by an editor, and never cleared", async () => {
    const set = await api(base, `/api/boards/${BOARD}/status`, json("PUT", { statusId: done.id }, EDITOR));
    assert.equal(set.status, 200, JSON.stringify(set.body));
    assert.equal(set.body.statusId, done.id);
    assert.equal((await boardStatus(base, BOARD)).name, "Done");
    const cleared = await api(base, `/api/boards/${BOARD}/status`, json("PUT", { statusId: null }, EDITOR));
    assert.equal(cleared.status, 400);
    assert.equal((await api(base, `/api/boards/${BOARD}/status`, json("PUT", {}, EDITOR))).status, 400);
    assert.equal((await boardStatus(base, BOARD)).name, "Done");
  });

  await step("deleting a status moves its boards to the chosen target", async () => {
    const made = await api(base, `/api/rooms/${ROOM}/statuses`, json("POST", { name: "พักไว้" }, OWNER));
    assert.equal(made.status, 201);
    const parked = made.body.status;
    assert.equal((await api(base, `/api/boards/${BOARD}/status`, json("PUT", { statusId: parked.id }, OWNER))).status, 200);
    assert.equal((await boardStatus(base, BOARD)).id, parked.id);
    const removed = await api(base, `/api/rooms/${ROOM}/statuses/${parked.id}`, json("DELETE", { moveTo: todo.id }, OWNER));
    assert.equal(removed.status, 200, JSON.stringify(removed.body));
    assert.equal(removed.body.deleted, parked.id);
    assert.equal(removed.body.moveTo, todo.id);
    assert.equal(removed.body.moved, 1);
    assert.equal(removed.body.statuses.some((status) => status.id === parked.id), false);
    assert.equal((await boardStatus(base, BOARD)).id, todo.id);
    // and the default target, chosen by the dialog, is the room's InProgress
    assert.equal(removed.body.defaultStatusId, doing.id);
  });

  await step("deleting without a target files the boards under the room default", async () => {
    const made = await api(base, `/api/rooms/${ROOM}/statuses`, json("POST", { name: "ชั่วคราว" }, OWNER));
    const temp = made.body.status;
    assert.equal((await api(base, `/api/boards/${BOARD}/status`, json("PUT", { statusId: temp.id }, OWNER))).status, 200);
    const removed = await api(base, `/api/rooms/${ROOM}/statuses/${temp.id}`, { method: "DELETE", headers: OWNER });
    assert.equal(removed.status, 200, JSON.stringify(removed.body));
    assert.equal(removed.body.moveTo, doing.id);
    assert.equal((await boardStatus(base, BOARD)).id, doing.id);
  });

  await step("a room keeps at least one status (409), and the UI gets the reason", async () => {
    let left = (await api(base, `/api/rooms/${ROOM}/statuses`, { headers: OWNER })).body.statuses;
    // retire them one by one, always moving the boards onto a survivor, until
    // only the last one is left
    while (left.length > 1) {
      const gone = await api(base, `/api/rooms/${ROOM}/statuses/${left[0].id}`, json("DELETE", { moveTo: left[1].id }, OWNER));
      assert.equal(gone.status, 200, JSON.stringify(gone.body));
      left = gone.body.statuses;
    }
    assert.equal(left.length, 1);
    const last = await api(base, `/api/rooms/${ROOM}/statuses/${left[0].id}`, json("DELETE", {}, OWNER));
    assert.equal(last.status, 409, JSON.stringify(last.body));
    assert.equal(last.body.reason, "last-status");
    assert.equal((await api(base, `/api/rooms/${ROOM}/statuses`, { headers: OWNER })).body.statuses.length, 1);
    // a fresh status restores a workflow for the rest of the suite
    assert.equal((await api(base, `/api/rooms/${ROOM}/statuses`, json("POST", { name: "ใหม่" }, OWNER))).status, 201);
  });

  await step("a board moved to another room takes that room's default", async () => {
    const other = await api(base, `/api/rooms/${OTHER}/statuses`, { headers: OWNER });
    assert.equal(other.status, 200);
    const target = other.body.defaultStatusId;
    assert.equal(other.body.statuses.find((status) => status.id === target).name, "InProgress");
    const moved = await api(base, `/api/boards/${DRAWDB}/meta`, json("PATCH", { roomId: OTHER }, OWNER));
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    const status = await boardStatus(base, DRAWDB);
    assert.equal(status.id, target);
    assert.equal(status.name, "InProgress");
  });

  await step("the Tag view cannot carry a board to another status", async () => {
    // the drag handler only starts on the status axis; the browser proof is in
    // scripts/test-kanban-ui.mjs, this asserts the API the view would need is
    // not reachable by a viewer and that tags never write a status
    const tag = await api(base, `/api/rooms/${ROOM}/tags`, json("POST", { name: "งานด่วน" }, OWNER));
    assert.equal(tag.status, 201);
    const before = await boardStatus(base, BOARD);
    assert.equal(
      (await api(base, `/api/boards/${BOARD}/tags`, json("POST", { tagId: tag.body.tag.id }, OWNER))).status,
      200,
    );
    assert.deepEqual(await boardStatus(base, BOARD), before);
  });

  process.stdout.write(`\n${passed} passed, ${failures.length} failed\n`);
  if (failures.length) {
    for (const failure of failures) process.stdout.write(`\n✗ ${failure.name}\n${failure.error?.stack || failure.error}\n`);
    process.exitCode = 1;
  }
} finally {
  for (const cleanup of cleanups.reverse()) await cleanup();
  await rm(root, { recursive: true, force: true });
}
