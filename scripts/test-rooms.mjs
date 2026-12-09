#!/usr/bin/env node
/**
 * scripts/test-rooms.mjs — rooms (workspaces) end to end.
 *
 * Covers the whole phase-A contract:
 *   - the first boot files every existing board and group in the default room
 *     "ทั่วไป" and the second boot touches nothing;
 *   - with no identity the API answers exactly as it did before rooms;
 *   - a room's boards are invisible — 404, list row, thumbnail, download and
 *     websocket — to somebody outside it, while an admin sees everything;
 *   - groups are filed per room and a board can only use its own room's groups;
 *   - moving a board between rooms clears its groups and needs both rooms;
 *   - room management is owner-only, keeps at least one owner, and a room with
 *     anything in it cannot be deleted;
 *   - the catalogue (the whole library in one page) is refused to a signed-in
 *     user who cannot see every room.
 *
 *   node scripts/test-rooms.mjs
 *
 * Needs the ws package at app/node_modules (the server needs it anyway).
 */

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "../app/node_modules/ws/index.js";

const HERE = resolve(fileURLToPath(import.meta.url), "..");
const ROOT = resolve(HERE, "..");
const SERVER = join(ROOT, "app", "server.mjs");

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

/* ------------------------------------------------------------------ the box */

const cleanups = [];

/**
 * Boot one server. `dataDir` is reused as given (so a test can boot the same
 * folder twice), `seed` writes the pre-rooms layout into it first.
 */
async function startServer({ dataDir, env = {} } = {}) {
  const dir = dataDir || (await mkdtemp(join(tmpdir(), "boards-rooms-test-")));
  const appDir = join(dir, "app");
  const galleryDir = join(dir, "gallery");
  const port = await freePort();
  const logs = [];
  const env0 = { ...process.env };
  for (const key of [
    "AUTH_MODE",
    "AUTH_REQUIRED",
    "AUTH_TRUSTED_PROXIES",
    "AUTH_HEADER_ID",
    "AUTH_HEADER_NAME",
    "AUTH_HEADER_EMAIL",
    "AUTH_HEADER_ROLES",
    "ROOM_ADMIN_ROLE",
  ]) {
    delete env0[key];
  }
  const child = spawn(process.execPath, [SERVER], {
    cwd: ROOT,
    env: {
      ...env0,
      HISTORY_EVERY: "1000",
      HISTORY_MIGRATE: "0",
      GALLERY_BUILD: "", // no rebuild: this test hand-writes the catalogue
      PORT: String(port),
      DATA_DIR: dir,
      APP_DIR: appDir,
      GALLERY_DIR: galleryDir,
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (chunk) => logs.push(chunk.toString()));
  child.stderr.on("data", (chunk) => logs.push(chunk.toString()));
  const stop = async () => {
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      await Promise.race([new Promise((ok) => child.once("exit", ok)), sleep(2000)]);
      if (child.exitCode === null) child.kill("SIGKILL");
    }
  };
  cleanups.push(async () => {
    await stop();
    await rm(dir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 80; i += 1) {
    try {
      if ((await fetch(`${base}/api/health`)).ok) break;
    } catch {
      /* not listening yet */
    }
    await sleep(100);
  }
  return { base, port, dataDir: dir, logs, stop, text: () => logs.join("") };
}

/** The layout a server from before rooms left behind, plus a catalogue on disk. */
async function seedBeforeRooms(dataDir) {
  const scene = (title) => ({
    type: "excalidraw",
    version: 2,
    source: "rooms-test",
    elements: [],
    appState: { name: title },
    files: {},
  });
  for (const [id, title] of [
    ["board-a", "ห้องเอ"],
    ["board-b", "ห้องบี"],
  ]) {
    await mkdir(join(dataDir, id), { recursive: true });
    await writeFile(join(dataDir, id, "scene.excalidraw"), `${JSON.stringify(scene(title), null, 2)}\n`);
    await writeFile(join(dataDir, id, "meta.json"), `${JSON.stringify({ title }, null, 2)}\n`);
  }
  await writeFile(
    join(dataDir, ".groups.json"),
    `${JSON.stringify(
      { version: 1, groups: [{ id: "grp_11112222", name: "งาน", color: "blue", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }] },
      null,
      2,
    )}\n`,
  );
  // the catalogue on disk is a real build: since phase B the page is rendered
  // per request from the manifest, so a hand-written stub would prove nothing
  const gallery = join(dataDir, "gallery");
  await mkdir(join(gallery, "thumbs"), { recursive: true });
  const built = spawnSync(process.execPath, [join(ROOT, "gallery", "build.mjs"), "--no-render"], {
    env: { ...process.env, SCENES_DIR: dataDir, SITE_DIR: gallery },
    encoding: "utf8",
  });
  assert.equal(built.status, 0, `gallery build failed: ${built.stderr || built.stdout}`);
  for (const id of ["board-a", "board-b"]) {
    await writeFile(join(gallery, "thumbs", `${id}.png`), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  }
  const app = join(dataDir, "app");
  await mkdir(app, { recursive: true });
  await writeFile(join(app, "index.html"), "<!doctype html><title>shell</title>shell\n");
}

/* ----------------------------------------------------------------- identities */

const headersFor = (id, role) => ({
  "x-user-id": id,
  ...(role ? { "x-user-roles": role } : {}),
});
const ADMIN = headersFor("u-admin", "boards-admin");
const ALICE = headersFor("u-alice");
const BOB = headersFor("u-bob");
const MALLORY = headersFor("u-mallory");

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
  return { status: res.status, body, text };
};

const json = (method, value, headers = {}) => ({
  method,
  headers: { "content-type": "application/json", ...headers },
  body: typeof value === "string" ? value : JSON.stringify(value),
});

const roomsOf = async (base, headers) => (await api(base, "/api/rooms", { headers })).body.rooms;
const boardIds = async (base, headers, query = "") =>
  (await api(base, `/api/boards${query}`, { headers })).body.boards.map((board) => board.id);
const groupIds = async (base, headers, query = "") =>
  (await api(base, `/api/groups${query}`, { headers })).body.groups.map((group) => group.id);
const patchMeta = (base, id, value, headers) => api(base, `/api/boards/${encodeURIComponent(id)}/meta`, json("PATCH", value, headers));
const members = async (base, roomId, headers) =>
  (await api(base, `/api/rooms/${roomId}/members`, { headers })).body.members;

const readJson = async (file) => JSON.parse(await readFile(file, "utf8"));
const exists = (file) =>
  stat(file).then(
    () => true,
    () => false,
  );

/** Status of a websocket upgrade: 101 when accepted, else the HTTP status. */
function upgradeStatus(port, id, headers = {}) {
  return new Promise((ok) => {
    const url = `ws://127.0.0.1:${port}/ws/board/${encodeURIComponent(id)}?name=x&sid=abcdefgh`;
    let ws = null;
    const done = (value) => {
      clearTimeout(timer);
      try {
        ws?.terminate();
      } catch {
        /* already gone */
      }
      ok(value);
    };
    const timer = setTimeout(() => done(0), 5000);
    try {
      ws = new WebSocket(url, { headers });
    } catch {
      return done(0);
    }
    ws.on("unexpected-response", (_req, res) => done(res.statusCode));
    ws.on("open", () => done(101));
    ws.on("error", () => {});
  });
}

/* --------------------------------------------------------------------- main */

try {
  /* ------------------------------------------- migration, then a quiet reboot */

  const dataDir = await mkdtemp(join(tmpdir(), "boards-rooms-seeded-"));
  await seedBeforeRooms(dataDir);

  const first = await startServer({ dataDir, env: { AUTH_MODE: "header" } });
  process.stdout.write(`rooms tests — migration, DATA_DIR=${dataDir}\n`);

  let defaultRoom = "";

  await step("first boot creates the default room and files every board and group", async () => {
    const store = await readJson(join(dataDir, ".rooms.json"));
    assert.equal(store.version, 1);
    assert.equal(store.rooms.length, 1);
    defaultRoom = store.rooms[0].id;
    assert.match(defaultRoom, /^room_[0-9a-f]{8}$/);
    assert.equal(store.rooms[0].name, "ทั่วไป");
    assert.equal(store.rooms[0].everyone, true);
    assert.deepEqual(store.rooms[0].members, []);
    assert.match(first.text(), new RegExp(`rooms: default room ${defaultRoom} "ทั่วไป" — 2 board\\(s\\), 1 group\\(s\\)`));
    // every board and group now names the room it lives in
    for (const id of ["board-a", "board-b"]) {
      assert.equal((await readJson(join(dataDir, id, "meta.json"))).roomId, defaultRoom);
    }
    const groups = await readJson(join(dataDir, ".groups.json"));
    assert.equal(groups.groups[0].roomId, defaultRoom);
  });

  await step("a second boot with a room file changes nothing", async () => {
    const before = await stat(join(dataDir, ".rooms.json"));
    await first.stop();
    const second = await startServer({ dataDir, env: { AUTH_MODE: "header" } });
    try {
      assert.equal(await exists(join(dataDir, ".rooms.json")), true);
      const store = await readJson(join(dataDir, ".rooms.json"));
      assert.equal(store.rooms.length, 1);
      assert.equal(store.rooms[0].id, defaultRoom);
      const after = await stat(join(dataDir, ".rooms.json"));
      assert.equal(after.mtimeMs, before.mtimeMs, "the room file must not be rewritten");
      assert.ok(!/rooms: default room/.test(second.text()), "no second default room log line");
      // the boards kept their titles: the migration only added the room
      assert.equal((await readJson(join(dataDir, "board-a", "meta.json"))).title, "ห้องเอ");
    } finally {
      await second.stop();
    }
  });

  /* --------------------------------------------- a signed-in prologue: rooms */

  const box = await startServer({ dataDir, env: { AUTH_MODE: "header" } });
  const { base, port } = box;
  process.stdout.write(`rooms tests — header mode, DATA_DIR=${dataDir}\n`);

  let designRoom = "";
  let opsRoom = "";
  let opsBoard = "";
  let emptyRoom = "";
  let posterId = "";
  let looseId = "";

  await step("an admin sees the default room and every board in it", async () => {
    const rooms = await roomsOf(base, ADMIN);
    assert.equal(rooms.length, 1);
    assert.equal(rooms[0].id, defaultRoom);
    assert.equal(rooms[0].role, "owner", "an admin manages any room");
    assert.equal(rooms[0].boardCount, 2);
    assert.deepEqual((await boardIds(base, ADMIN)).sort(), ["board-a", "board-b"]);
    const page = await api(base, "/");
    assert.equal(page.status, 200);
    assert.match(page.text, /id="boards"/);
  });

  await step("POST /api/rooms — the creator owns it, nobody else starts inside", async () => {
    const res = await api(base, "/api/rooms", json("POST", { name: "  ทีมออกแบบ  ", color: "blue" }, ADMIN));
    assert.equal(res.status, 201);
    const room = res.body.room;
    designRoom = room.id;
    assert.match(designRoom, /^room_[0-9a-f]{8}$/);
    assert.equal(room.name, "ทีมออกแบบ", "the name is trimmed");
    assert.equal(room.color, "blue");
    assert.equal(room.everyone, false);
    assert.equal(room.role, "owner");
    assert.equal(room.memberCount, 1, "the creator is on the member list");
    assert.equal(room.boardCount, 0);

    assert.equal((await api(base, "/api/rooms", json("POST", { name: "ทีมออกแบบ" }, ADMIN))).status, 409);
    assert.equal((await api(base, "/api/rooms", json("POST", { name: "x", color: "pink" }, ADMIN))).status, 400);
    assert.equal((await api(base, "/api/rooms", json("POST", { name: "" }, ADMIN))).status, 400);
    assert.equal((await api(base, "/api/rooms", json("POST", { name: "x".repeat(41) }, ADMIN))).status, 400);
    assert.equal((await api(base, "/api/rooms", json("POST", {}, ADMIN))).status, 400);
    // no identity: a room anybody may walk into is the pre-rooms behaviour
    const open = await api(base, "/api/rooms", json("POST", { name: "เปิด" }));
    assert.equal(open.status, 201);
    assert.equal(open.body.room.everyone, true);
    assert.equal(open.body.room.memberCount, 0);
    assert.equal((await api(base, `/api/rooms/${open.body.room.id}`, { method: "DELETE", headers: ADMIN })).status, 200);
    const saved = await readJson(join(dataDir, ".rooms.json"));
    assert.equal(saved.rooms.length, 2);
    assert.equal(saved.rooms[1].createdBy.id, "u-admin");
    assert.deepEqual(saved.rooms[1].members.map((member) => [member.userId, member.role]), [["u-admin", "owner"]]);
  });

  await step("members API — owner-only, additive, and honest about duplicates", async () => {
    // somebody outside the room cannot even learn that it exists
    assert.equal((await api(base, `/api/rooms/${designRoom}/members`, { headers: MALLORY })).status, 404);
    assert.equal((await api(base, `/api/rooms/${designRoom}/members`, json("POST", { userId: "u-mallory" }, MALLORY))).status, 404);
    const added = await api(base, `/api/rooms/${designRoom}/members`, json("POST", { userId: "u-alice" }, ADMIN));
    assert.equal(added.status, 201);
    assert.equal(added.body.member.userId, "u-alice");
    assert.equal(added.body.member.role, "member");
    assert.equal(added.body.member.addedBy.id, "u-admin");
    // once inside, a plain member still cannot manage the room's people
    assert.equal((await api(base, `/api/rooms/${designRoom}/members`, json("POST", { userId: "u-bob" }, ALICE))).status, 403);
    assert.equal((await api(base, `/api/rooms/${designRoom}/members`, json("POST", { userId: "u-alice" }, ADMIN))).status, 409);
    assert.equal((await api(base, `/api/rooms/${designRoom}/members`, json("POST", { userId: "u-bob", role: "king" }, ADMIN))).status, 400);
    assert.equal((await api(base, `/api/rooms/${designRoom}/members`, json("POST", { userId: 42 }, ADMIN))).status, 400);
    assert.equal((await api(base, `/api/rooms/${designRoom}/members`, json("POST", { userId: "u-bob" }, ADMIN))).status, 201);
    assert.deepEqual((await members(base, designRoom, ADMIN)).map((m) => [m.userId, m.role]), [
      ["u-admin", "owner"],
      ["u-alice", "member"],
      ["u-bob", "member"],
    ]);
  });

  await step("a private room's board is a stranger's 404, everywhere", async () => {
    const ops = await api(base, "/api/rooms", json("POST", { name: "ปฏิบัติการ", color: "rose" }, ADMIN));
    assert.equal(ops.status, 201);
    opsRoom = ops.body.room.id;
    const created = await api(base, "/api/boards", json("POST", { name: "แผนลับ", roomId: opsRoom }, ADMIN));
    assert.equal(created.status, 201);
    opsBoard = created.body.id;
    assert.equal((await readJson(join(dataDir, opsBoard, "meta.json"))).roomId, opsRoom);

    // the everyone room keeps the library it always had …
    assert.deepEqual((await roomsOf(base, ALICE)).map((room) => [room.id, room.role]), [
      [defaultRoom, "member"],
      [designRoom, "member"],
    ]);
    assert.deepEqual((await boardIds(base, ALICE)).sort(), ["board-a", "board-b"]);
    // … and a room nobody was invited to is nowhere in her answers
    const a = `/api/boards/${opsBoard}`;
    assert.equal((await api(base, a, { headers: ALICE })).status, 404);
    assert.equal((await api(base, `${a}/meta`, { headers: ALICE })).status, 404);
    assert.equal((await api(base, a, json("PUT", { type: "excalidraw", elements: [] }, ALICE))).status, 404);
    assert.equal((await api(base, a, { method: "DELETE", headers: ALICE })).status, 404);
    assert.equal((await api(base, `${a}/history`, { headers: ALICE })).status, 404);
    assert.equal((await api(base, `/scenes/${opsBoard}.excalidraw`, { headers: ALICE })).status, 404);
    assert.equal((await api(base, `/gallery/thumbs/${opsBoard}.png`, { headers: ALICE })).status, 404);
    assert.equal(await upgradeStatus(port, opsBoard, ALICE), 404, "no socket into a private room");
    // the shell answers 404 too: its status is an answer about the board
    assert.equal((await api(base, `/b/${opsBoard}`, { headers: ALICE })).status, 404);
    // phase B: the catalogue is one room per page instead of being refused —
    // the answer carries her rooms, and not one byte of the room she is not in
    const page = await api(base, "/", { headers: ALICE });
    assert.equal(page.status, 200);
    // the page carries exactly the boards her default room's API lists
    const ownIds = await boardIds(base, ALICE, `?room=${defaultRoom}`);
    assert.ok(ownIds.length > 0, "she has a board of her own to look at");
    for (const id of ownIds) assert.match(page.text, new RegExp(`data-slug="${id}"`), "her own boards are there");
    assert.equal(page.text.includes("แผนลับ"), false, "no title from a room she cannot see");

    assert.equal(page.text.includes(opsRoom), false, "nor the room the switcher cannot offer");
    for (const path of ["/gallery/", "/gallery/index.html"]) {
      const res = await api(base, path, { headers: ALICE });
      assert.equal(res.status, 200);
      assert.equal(res.text.includes("แผนลับ"), false, `${path} is her room too`);
    }
    const manifest = await api(base, "/gallery/manifest.json", { headers: ALICE });
    assert.equal(manifest.status, 200);
    // the api mints a short id from the title ("board"), so a substring test on
    // the id would match the word "boards" in the JSON; the title is the marker
    assert.equal(manifest.text.includes("แผนลับ"), false, "the manifest lists her room only");
    assert.equal((await api(base, `/gallery/manifest.json?room=${opsRoom}`, { headers: ALICE })).body.roomId, defaultRoom);
    // ?room= names a room the caller cannot see: 404, not an empty list
    assert.equal((await api(base, `/api/boards?room=${opsRoom}`, { headers: ALICE })).status, 404);
    assert.equal((await api(base, `/api/groups?room=${opsRoom}`, { headers: ALICE })).status, 404);
    assert.equal((await api(base, "/api/boards?room=nope", { headers: ALICE })).status, 400);
    // the room she is in is a normal filter
    assert.deepEqual((await boardIds(base, ALICE, `?room=${defaultRoom}`)).sort(), ["board-a", "board-b"]);
    assert.deepEqual(await boardIds(base, ALICE, `?room=${designRoom}`), []);
  });

  await step("a board is filed in a room the creator is in, never in one they cannot see", async () => {
    const created = await api(base, "/api/boards", json("POST", { name: "โปสเตอร์", roomId: designRoom }, ALICE));
    assert.equal(created.status, 201);
    posterId = created.body.id;
    assert.equal(created.body.roomId, designRoom);
    assert.equal((await readJson(join(dataDir, posterId, "meta.json"))).roomId, designRoom);
    // no room named: the everyone room, because she is in it
    const loose = await api(base, "/api/boards", json("POST", { name: "ไม่มีห้อง" }, ALICE));
    assert.equal(loose.status, 201);
    looseId = loose.body.id;
    assert.equal(loose.body.roomId, defaultRoom);
    // a room she cannot see, a room that does not exist, a malformed id
    assert.equal((await api(base, "/api/boards", json("POST", { name: "x", roomId: opsRoom }, ALICE))).status, 403);
    assert.equal((await api(base, "/api/boards", json("POST", { name: "x", roomId: "room_00000000" }, ALICE))).status, 403);
    assert.equal((await api(base, "/api/boards", json("POST", { name: "x", roomId: "nope" }, ALICE))).status, 400);
    assert.deepEqual((await boardIds(base, ALICE, `?room=${designRoom}`)), [posterId]);
    assert.deepEqual((await boardIds(base, ALICE, `?room=${defaultRoom}`)).sort(), ["board-a", "board-b", looseId].sort());
    assert.equal((await roomsOf(base, ADMIN)).find((room) => room.id === designRoom).boardCount, 1);
    assert.equal((await roomsOf(base, ADMIN)).find((room) => room.id === defaultRoom).boardCount, 3);
  });

  await step("groups live in one room and a board may only use its own room's", async () => {
    const made = await api(base, "/api/groups", json("POST", { name: "โพสต์", roomId: designRoom }, ALICE));
    assert.equal(made.status, 201);
    assert.equal(made.body.group.roomId, designRoom);
    // no room named: the everyone room again, and the name is free there
    const loose = await api(base, "/api/groups", json("POST", { name: "โพสต์" }, ALICE));
    assert.equal(loose.status, 201);
    assert.equal(loose.body.group.roomId, defaultRoom);
    // the same name inside one room is still one name
    assert.equal((await api(base, "/api/groups", json("POST", { name: "โพสต์", roomId: designRoom }, ALICE))).status, 409);
    assert.equal((await api(base, "/api/groups", json("POST", { name: "โพสต์" }, ALICE))).status, 409);
    // a room she cannot see is not a place to file a group
    assert.equal((await api(base, "/api/groups", json("POST", { name: "ลับ", roomId: opsRoom }, ALICE))).status, 403);
    assert.equal((await api(base, "/api/groups", json("POST", { name: "ลับ", roomId: "nope" }, ALICE))).status, 400);

    // the list is the union of the rooms she is in, each group with its room
    const listed = (await api(base, "/api/groups", { headers: ALICE })).body.groups;
    assert.deepEqual(listed.map((group) => [group.id, group.roomId]).sort(), [
      ["grp_11112222", defaultRoom],
      [loose.body.group.id, defaultRoom],
      [made.body.group.id, designRoom],
    ].sort());
    assert.deepEqual((await api(base, `/api/groups?room=${designRoom}`, { headers: ALICE })).body.groups.map((group) => group.id), [made.body.group.id]);

    // a group in a private room is not hers to touch
    const hidden = await api(base, "/api/groups", json("POST", { name: "แผน", roomId: opsRoom }, ADMIN));
    assert.equal(hidden.status, 201);
    assert.equal((await api(base, `/api/groups/${hidden.body.group.id}`, json("PATCH", { name: "x" }, ALICE))).status, 404);
    assert.equal((await api(base, `/api/groups/${hidden.body.group.id}`, { method: "DELETE", headers: ALICE })).status, 404);
    // and her board cannot be filed in it
    assert.equal((await patchMeta(base, posterId, { groupId: hidden.body.group.id }, ALICE)).status, 404);
    assert.equal((await patchMeta(base, posterId, { groupIds: ["grp_11112222"] }, ALICE)).status, 404, "a default-room group on a design-room board");
    assert.equal((await patchMeta(base, posterId, { groupId: made.body.group.id }, ALICE)).status, 200);
    assert.equal((await readJson(join(dataDir, posterId, "meta.json"))).groupId, made.body.group.id);
    // the group in the room it belongs to keeps working
    assert.equal((await patchMeta(base, looseId, { groupId: "grp_11112222" }, ALICE)).status, 200);
    assert.equal((await api(base, "/api/groups", { headers: ADMIN })).body.groups.find((g) => g.id === "grp_11112222").count, 1);
  });

  await step("moving a board needs both rooms and clears the groups", async () => {
    // bob joins both rooms: he is the one allowed to move board-a around
    assert.equal((await api(base, `/api/rooms/${defaultRoom}/members`, json("POST", { userId: "u-bob" }, BOB))).status, 403, "bob is not in the default room yet");
    assert.equal((await api(base, `/api/rooms/${defaultRoom}/members`, json("POST", { userId: "u-bob" }, ADMIN))).status, 201);
    assert.equal((await patchMeta(base, "board-a", { groupId: "grp_11112222" }, ADMIN)).status, 200);
    assert.equal((await readJson(join(dataDir, "board-a", "meta.json"))).groupId, "grp_11112222");

    // both fields at once is ambiguous, so it is refused
    assert.equal((await patchMeta(base, "board-a", { roomId: designRoom, groupIds: [] }, BOB)).status, 400);
    // a room that does not exist, and one the mover cannot see
    assert.equal((await patchMeta(base, "board-a", { roomId: "room_00000000" }, BOB)).status, 404);
    assert.equal((await patchMeta(base, "board-a", { roomId: opsRoom }, BOB)).status, 404);
    assert.equal((await patchMeta(base, "board-a", { roomId: "nope" }, BOB)).status, 400);
    // mallory is in neither room, so to her the board does not exist at all
    assert.equal((await patchMeta(base, "board-a", { roomId: designRoom }, MALLORY)).status, 404);

    const moved = await patchMeta(base, "board-a", { roomId: designRoom }, BOB);
    assert.equal(moved.status, 200);
    assert.equal(moved.body.roomId, designRoom);
    assert.deepEqual(moved.body.groupIds, [], "a move clears the groups");
    const saved = await readJson(join(dataDir, "board-a", "meta.json"));
    assert.equal(saved.roomId, designRoom);
    // one group per board, so a move leaves a null groupId (no array to keep)
    assert.equal(saved.groupId, null);
    assert.ok(!("groupIds" in saved), "the sidecar carries a single groupId");
    assert.equal(saved.title, "ห้องเอ", "the move keeps the rest of the sidecar");
    // board-a answers in its new room and is gone from the old one
    assert.equal((await api(base, "/api/boards/board-a", { headers: ALICE })).status, 200);
    assert.equal((await boardIds(base, ADMIN, `?room=${defaultRoom}`)).includes("board-a"), false);
    assert.ok((await boardIds(base, ADMIN, `?room=${designRoom}`)).includes("board-a"));
    assert.ok((await boardIds(base, ALICE, `?room=${designRoom}`)).includes("board-a"));
    // and the group it left behind still exists, holding only what stayed
    const groups = (await api(base, "/api/groups", { headers: ADMIN })).body.groups;
    assert.equal(groups.find((group) => group.id === "grp_11112222").count, 1);
  });

  await step("only an owner manages a room, and a room keeps one owner", async () => {
    // alice is a plain member
    assert.equal((await api(base, `/api/rooms/${designRoom}`, json("PATCH", { name: "ใหม่" }, ALICE))).status, 403);
    assert.equal((await api(base, `/api/rooms/${designRoom}`, { method: "DELETE", headers: ALICE })).status, 403);
    // the only owner cannot demote or remove themselves
    assert.equal((await api(base, `/api/rooms/${designRoom}/members/u-admin`, json("PATCH", { role: "member" }, ADMIN))).status, 409);
    assert.equal((await api(base, `/api/rooms/${designRoom}/members/u-admin`, { method: "DELETE", headers: ADMIN })).status, 409);
    // promote alice, then the admin may step back
    assert.equal((await api(base, `/api/rooms/${designRoom}/members/u-alice`, json("PATCH", { role: "owner" }, ADMIN))).status, 200);
    assert.equal((await api(base, `/api/rooms/${designRoom}/members/u-admin`, json("PATCH", { role: "member" }, ADMIN))).status, 200);
    assert.equal((await members(base, designRoom, ALICE)).find((m) => m.userId === "u-admin").role, "member");
    // alice, now an owner, can rename; a member can leave on their own
    assert.equal((await api(base, `/api/rooms/${designRoom}`, json("PATCH", { name: "ทีมดีไซน์" }, ALICE))).status, 200);
    assert.equal((await api(base, `/api/rooms/${designRoom}/members/u-bob`, { method: "DELETE", headers: BOB })).status, 200);
    assert.deepEqual((await roomsOf(base, BOB)).map((room) => room.id), [defaultRoom]);
    assert.equal((await api(base, `/api/rooms/${designRoom}/members/u-bob`, { method: "DELETE", headers: BOB })).status, 404);
  });

  await step("DELETE /api/rooms/:id — only an empty room goes", async () => {
    const busy = await api(base, `/api/rooms/${designRoom}`, { method: "DELETE", headers: ALICE });
    assert.equal(busy.status, 409);
    assert.match(busy.text, /not empty/);

    const made = await api(base, "/api/rooms", json("POST", { name: "ชั่วคราว" }, ADMIN));
    assert.equal(made.status, 201);
    emptyRoom = made.body.room.id;
    assert.equal((await api(base, `/api/rooms/${emptyRoom}`, { method: "DELETE", headers: ADMIN })).status, 200);
    assert.equal((await api(base, `/api/rooms/${emptyRoom}`, { method: "DELETE", headers: ADMIN })).status, 404);
    assert.equal((await roomsOf(base, ADMIN)).some((room) => room.id === emptyRoom), false);
    // and the board inside the busy room is untouched by the refusal
    assert.ok((await boardIds(base, ALICE)).length >= 1);
  });

  await step("the catalogue is one room per page, for the admin and for no identity too", async () => {
    // alice and mallory each miss a room: neither page can carry it
    assert.equal((await api(base, "/", { headers: ALICE })).status, 200);
    assert.equal((await api(base, "/", { headers: MALLORY })).status, 200);
    // the admin's landing page is the everyone room; ?room= reaches the rest
    const admin = await api(base, "/", { headers: ADMIN });
    assert.equal(admin.status, 200);
    for (const id of await boardIds(base, ADMIN, `?room=${defaultRoom}`)) {
      assert.match(admin.text, new RegExp(`data-slug="${id}"`), "the default room's boards are there");
    }
    assert.equal(admin.text.includes("แผนลับ"), false, "one room per page, even for the admin");
    assert.match(
      (await api(base, `/?room=${opsRoom}`, { headers: ADMIN })).text,
      new RegExp(`data-slug="${opsBoard}"`),
      "?room= shows that room",
    );
    const anonymous = await api(base, "/");
    assert.equal(anonymous.status, 200, "no identity still gets a catalogue");
    assert.match(anonymous.text, /id="boards"/);
    // identity is on, so no identity is not "everyone": the anonymous visitor
    // sees the rooms marked `everyone` — the same set the room switcher offers
    const openRooms = (await api(base, "/api/rooms")).body.rooms.map((room) => room.id);
    assert.ok(openRooms.length > 0, "there is an everyone room to land in");
    const openIds = [];
    for (const id of openRooms) openIds.push(...(await boardIds(base, {}, `?room=${id}`)));
    assert.deepEqual((await boardIds(base, {})).sort(), openIds.sort(), "the list is the open rooms' boards");
    assert.equal((await boardIds(base, {})).includes(opsBoard), false, "not a board of a members-only room");
    assert.equal(anonymous.text.includes("แผนลับ"), false, "nor is that room's title on the page");
    assert.equal((await api(base, "/gallery/manifest.json")).status, 200);
    // a thumbnail follows its board
    assert.equal((await api(base, "/gallery/thumbs/board-a.png", { headers: ALICE })).status, 200);
    assert.equal((await api(base, "/gallery/thumbs/board-b.png", { headers: ALICE })).status, 200);
    assert.equal((await api(base, `/gallery/thumbs/${opsBoard}.png`, { headers: ALICE })).status, 404);
  });

  await step("room names are unique, and PATCH refuses an empty change", async () => {
    assert.equal((await api(base, `/api/rooms/${defaultRoom}`, json("PATCH", { name: "ทีมดีไซน์" }, ADMIN))).status, 409);
    assert.equal((await api(base, `/api/rooms/${defaultRoom}`, json("PATCH", {}, ADMIN))).status, 400);
    assert.equal((await api(base, `/api/rooms/${defaultRoom}`, json("PATCH", { color: "slate" }, ADMIN))).status, 200);
    assert.equal((await api(base, `/api/rooms/nope`, { headers: ADMIN })).status, 400);
    assert.equal((await api(base, "/api/rooms", { method: "DELETE", headers: ADMIN })).status, 405);
  });

  await step("an everyone room can be closed, and nobody is filed into a room they cannot see", async () => {
    assert.equal((await api(base, `/api/rooms/${defaultRoom}`, json("PATCH", { everyone: false }, ADMIN))).status, 200);
    // alice was never on this room's member list, so it is gone for her now
    assert.equal((await roomsOf(base, ALICE)).some((room) => room.id === defaultRoom), false);
    assert.equal((await api(base, "/api/boards/board-b", { headers: ALICE })).status, 404);
    // and "no room named" can no longer silently mean a room she cannot see
    const refused = await api(base, "/api/boards", json("POST", { name: "ไม่มีห้อง" }, ALICE));
    assert.equal(refused.status, 400);
    assert.match(refused.text, /roomId/);
    assert.equal((await api(base, "/api/groups", json("POST", { name: "ไม่มีห้อง" }, ALICE))).status, 400);
    // creating a room needs no membership: everybody can start their own
    const own = await api(base, "/api/rooms", json("POST", { name: "ห้องของมัลลอรี" }, MALLORY));
    assert.equal(own.status, 201);
    assert.equal(own.body.room.role, "owner");
    // the catalogue is hers now: her own room's page, with nothing of the room
    // that closed on her — no refusal, because there is nothing left to hide
    const malloryPage = await api(base, "/", { headers: MALLORY });
    assert.equal(malloryPage.status, 200);
    assert.match(malloryPage.text, /ห้องของมัลลอรี/, "her room is the one it shows");
    assert.equal(malloryPage.text.includes("board-a"), false, "the closed room's boards are not on it");
  });

  await step("a board whose room no longer exists stays an admin's problem", async () => {
    // written by hand: the room it names was deleted (or restored from an old backup);
    // every `everyone` room has been closed by now, so a missing room means nobody
    const orphan = "board-orphan";
    await mkdir(join(dataDir, orphan), { recursive: true });
    await writeFile(
      join(dataDir, orphan, "scene.excalidraw"),
      `${JSON.stringify({ type: "excalidraw", version: 2, elements: [], appState: {}, files: {} }, null, 2)}\n`,
    );
    await writeFile(join(dataDir, orphan, "meta.json"), `${JSON.stringify({ title: "กำพร้า", roomId: "room_deadbeef" }, null, 2)}\n`);
    // an admin still sees it (otherwise nobody could repair it), a member does not
    assert.equal((await api(base, `/api/boards/${orphan}`, { headers: ADMIN })).status, 200);
    assert.ok((await boardIds(base, ADMIN)).includes(orphan));
    assert.equal((await api(base, `/api/boards/${orphan}`, { headers: ALICE })).status, 404);
    assert.equal((await boardIds(base, ALICE)).includes(orphan), false);
  });

  await box.stop();
} catch (error) {
  failures.push({ name: "harness", error });
  process.stdout.write(`  ✗ harness\n    ${error?.message || error}\n`);
} finally {
  for (const cleanup of cleanups) await cleanup().catch(() => {});
}

process.stdout.write(`\n${passed} passed, ${failures.length} failed\n`);
if (failures.length) {
  for (const { name, error } of failures) process.stdout.write(`\nFAILED: ${name}\n${error?.stack || error}\n`);
  process.exit(1);
}
