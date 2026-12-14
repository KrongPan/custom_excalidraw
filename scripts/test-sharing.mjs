#!/usr/bin/env node
/**
 * scripts/test-sharing.mjs — the people directory and the viewer role.
 *
 * Covers the sharing contract added after rooms:
 *   - every signed-in user is recorded with name and e-mail, and only a
 *     signed-in caller can search that directory (two characters minimum,
 *     ten results maximum, name or e-mail, case-insensitive);
 *   - AUTH_MODE=none has no directory at all;
 *   - a viewer may read a board, its scene, its diagram and its websocket, but
 *     every HTTP write and every websocket frame is refused with 403/read-only;
 *   - promoting the viewer to editor makes the same calls succeed.
 *
 * The full write-route × role matrix (including the owner-only routes, the
 * live role change and the drawDB editability flag) lives in
 * scripts/test-sharing-matrix.mjs.
 *
 *   node scripts/test-sharing.mjs
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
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

const cleanups = [];
async function startServer({ dataDir, env = {} } = {}) {
  const dir = dataDir || (await mkdtemp(join(tmpdir(), "boards-sharing-test-")));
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
  ]) delete env0[key];
  const child = spawn(process.execPath, [SERVER], {
    cwd: ROOT,
    env: {
      ...env0,
      HISTORY_EVERY: "1000",
      HISTORY_MIGRATE: "0",
      GALLERY_BUILD: "",
      PORT: String(port),
      DATA_DIR: dir,
      APP_DIR: join(dir, "app"),
      GALLERY_DIR: join(dir, "gallery"),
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

const person = (id, name, email, roles = "") => ({
  "x-user-id": id,
  "x-user-name": encodeURIComponent(name),
  "x-user-email": encodeURIComponent(email),
  ...(roles ? { "x-user-roles": roles } : {}),
});
const ADMIN = person("u-admin", "ผู้ดูแลระบบ", "admin@example.com", "boards-admin");
const ALICE = person("u-alice", "Alice สมชาย", "alice@example.com");
const BOB = person("u-bob", "Bob ยินดี", "bob@example.com");
const VIEWER = person("u-view", "วีรชัย Viewer", "viewer@example.com");
const STRANGER = person("u-stranger", "คนนอก", "stranger@example.com");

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
const scene = (elements = []) => ({
  type: "excalidraw",
  version: 2,
  source: "sharing-test",
  elements,
  appState: { theme: "light" },
  files: {},
});
const el = (id, version) => ({
  id,
  type: "rectangle",
  x: 0,
  y: 0,
  width: 100,
  height: 60,
  version,
  versionNonce: version,
  isDeleted: false,
});
const users = async (base, q, headers) => api(base, `/api/users?q=${encodeURIComponent(q)}`, { headers });

/**
 * A header-mode server that lost its identity configuration answers every
 * caller as anonymous, and an anonymous caller is treated almost like an owner
 * under AUTH_MODE=none — which would make half of this suite pass for the wrong
 * reason. Every server this suite talks to must identify its users first.
 */
async function assertRealIdentity(base, headers, label = "owner") {
  const me = await api(base, "/api/me", { headers });
  assert.equal(me.status, 200, `GET /api/me (${label}) answered ${me.status}`);
  assert.equal(me.body?.anonymous, undefined, `GET /api/me (${label}) reports an anonymous caller: ${me.text}`);
  assert.equal(typeof me.body?.id, "string", `GET /api/me (${label}) has no id: ${me.text}`);
  assert.ok(me.body.id.length > 0, `GET /api/me (${label}) has an empty id`);
  return me.body;
}

/** The same for a server with no user system: the caller must NOT be anonymous. */
async function assertNoUserMode(base) {
  const me = await api(base, "/api/me");
  assert.equal(me.status, 200);
  assert.equal(me.body?.id, undefined, `AUTH_MODE=none should have no identity, got ${me.text}`);
}

function connect(base, id, headers) {
  const ws = new WebSocket(`${base.replace(/^http/, "ws")}/ws/board/${id}?name=probe`, { headers });
  const messages = [];
  ws.on("message", (raw) => {
    try {
      messages.push(JSON.parse(raw.toString()));
    } catch {
      /* ignore */
    }
  });
  const open = new Promise((ok, no) => {
    ws.once("open", ok);
    ws.once("error", no);
    setTimeout(() => no(new Error("websocket open timeout")), 5000);
  });
  return { ws, messages, open };
}
async function waitMessage(tab, type, timeout = 5000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const found = tab.messages.find((message) => message.type === type);
    if (found) return found;
    await sleep(50);
  }
  throw new Error(`no ${type} message; saw ${tab.messages.map((m) => m.type).join(",")}`);
}

try {
  /* ------------------------------------------------ people directory + room */
  const box = await startServer({ env: { AUTH_MODE: "header" } });
  const base = box.base;
  process.stdout.write(`sharing tests — AUTH_MODE=header, DATA_DIR=${box.dataDir}\n`);

  // a misconfigured server must fail here, loudly, instead of passing later
  const me = await assertRealIdentity(base, ALICE, "Alice");
  assert.equal(me.id, "u-alice");
  assert.equal(me.name, "Alice สมชาย");
  assert.equal(me.email, "alice@example.com");
  for (const headers of [ADMIN, BOB, VIEWER]) await assertRealIdentity(base, headers);
  // enough people to prove the result cap without relying on ordering
  for (let i = 1; i <= 12; i += 1) {
    const h = person(`u-many-${i}`, `Person ${String(i).padStart(2, "0")}`, `person${i}@example.com`);
    assert.equal((await api(base, "/api/me", { headers: h })).status, 200);
  }

  let roomId = "";
  let boardId = "";
  let drawdbId = "";

  await step("GET /api/users — signed-in only, two-character minimum, capped at ten", async () => {
    assert.equal((await users(base, "ali")).status, 401, "anonymous search is 401");
    const empty = await users(base, "", ADMIN);
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.body.users, [], "an empty query lists nobody");
    assert.deepEqual((await users(base, "a", ADMIN)).body.users, [], "one character lists nobody");
    const found = await users(base, "ALI", ADMIN);
    assert.equal(found.status, 200);
    assert.deepEqual(found.body.users.map((user) => user.id), ["u-alice"]);
    assert.equal(found.body.users[0].name, "Alice สมชาย");
    assert.equal(found.body.users[0].email, "alice@example.com");
    const byEmail = await users(base, "bob@example", ADMIN);
    assert.deepEqual(byEmail.body.users.map((user) => user.id), ["u-bob"]);
    const capped = await users(base, "person", ADMIN);
    assert.equal(capped.body.users.length, 10, "the directory caps at 10 results");
    assert.ok(capped.body.users.every((user) => /^Person/.test(user.name || "")));
    // B-3: an over-long query is a client bug, not a search
    assert.equal((await users(base, "a".repeat(65), ADMIN)).status, 400, "65 characters is refused");
    assert.equal((await users(base, "a".repeat(64), ADMIN)).status, 200, "64 characters is allowed");
    assert.equal((await users(base, "a".repeat(2000), ADMIN)).status, 400, "2000 characters is refused");
  });

  await step("B-4: only a room owner (or an admin) may search the directory", async () => {
    // Alice owns "ทีมแชร์" below; before that she is an ordinary signed-in user
    assert.equal((await users(base, "bob", ALICE)).status, 403, "a user who owns no room may not search");
    assert.equal((await users(base, "bob", BOB)).status, 403);
    assert.equal((await users(base, "bob", VIEWER)).status, 403);
    const refused = await users(base, "bob", ALICE);
    assert.match(refused.body?.messageTh || "", /เจ้าของห้อง/, "the refusal carries a Thai message");
    assert.equal((await users(base, "bob", ADMIN)).status, 200, "an admin may always search");
  });

  await step("B-2: % and _ are literal; Thai substrings match", async () => {
    const seed = [
      person("u-ann", "Ann", "ann@x.com"),
      person("u-x_y", "X_Y", "x_y@ex.com"),
      person("u-pct", "ร้อยละ 100%", "pct@x.com"),
      person("u-somchai", "สมชาย ใจดี", "somchai@x.com"),
    ];
    for (const headers of seed) await assertRealIdentity(base, headers);
    const ids = async (q) => (await users(base, q, ADMIN)).body.users.map((user) => user.id);
    assert.deepEqual(await ids("x_y"), ["u-x_y"], "_ matches only a literal underscore");
    assert.deepEqual(await ids("x%y"), [], "% matches only a literal percent");
    assert.deepEqual(await ids("_"), [], "a lone underscore lists nobody");
    assert.deepEqual(await ids("%"), [], "a lone percent lists nobody");
    assert.deepEqual(await ids("100%"), ["u-pct"], "a typed % is part of the search text");
    assert.deepEqual(await ids("NN@"), ["u-ann"], "an @ is literal too");
    // "สมชาย ใจดี" and "Alice สมชาย" both carry สมชาย; ใจดี is the unique spelling
    assert.deepEqual((await ids("สมชาย")).sort(), ["u-alice", "u-somchai"], "Thai text matches exactly");
    assert.deepEqual(await ids("ใจดี"), ["u-somchai"], "a Thai substring matches");
    assert.deepEqual((await ids("สม")).sort(), ["u-alice", "u-somchai"], "a Thai prefix matches");
  });

  await step("a room's member list carries the directory name and e-mail", async () => {
    const created = await api(base, "/api/rooms", json("POST", { name: "ทีมแชร์", color: "teal" }, ADMIN));
    assert.equal(created.status, 201);
    roomId = created.body.room.id;
    const added = await api(base, `/api/rooms/${roomId}/members`, json("POST", { userId: "u-view", role: "viewer" }, ADMIN));
    assert.equal(added.status, 201);
    assert.equal(added.body.member.role, "viewer");
    assert.equal(added.body.member.name, "วีรชัย Viewer");
    assert.equal(added.body.member.email, "viewer@example.com");
    const list = await api(base, `/api/rooms/${roomId}/members`, { headers: ADMIN });
    assert.deepEqual(list.body.members.map((m) => [m.userId, m.role]), [["u-admin", "owner"], ["u-view", "viewer"]]);
    assert.equal(list.body.members[1].email, "viewer@example.com");
    // Alice now co-owns the room, so she may search the directory again
    assert.equal((await api(base, `/api/rooms/${roomId}/members`, json("POST", { userId: "u-alice", role: "owner" }, ADMIN))).status, 201);
    const alice = await users(base, "bob", ALICE);
    assert.equal(alice.status, 200, "a room owner may search");
    assert.deepEqual(alice.body.users.map((user) => user.id), ["u-bob"]);
  });

  await step("setup: one Excalidraw board and one drawDB board in the room", async () => {
    const board = await api(base, "/api/boards", json("POST", { name: "กระดานแชร์", roomId }, ADMIN));
    assert.equal(board.status, 201, board.text);
    boardId = board.body.id;
    const diagram = await api(base, "/api/boards", json("POST", { name: "ไดอะแกรมแชร์", roomId, type: "drawdb" }, ADMIN));
    assert.equal(diagram.status, 201, diagram.text);
    drawdbId = diagram.body.id;
  });

  await step("viewer: reads the board, the scene and the diagram", async () => {
    assert.equal((await api(base, `/api/boards/${boardId}`, { headers: VIEWER })).status, 200);
    assert.equal((await api(base, `/api/boards/${encodeURIComponent(boardId)}/meta`, { headers: VIEWER })).status, 200);
    const diagram = await api(base, `/api/boards/${drawdbId}/diagram`, { headers: VIEWER });
    assert.equal(diagram.status, 200);
    assert.equal(diagram.body.canWrite, false, "the hosted editor is told to open read-only");
    const shell = await api(base, `/d/${drawdbId}`, { headers: VIEWER });
    assert.equal(shell.status, 200);
    assert.match(shell.text, /ดูอย่างเดียว/);
  });

  await step("viewer: every HTTP write is 403", async () => {
    // Validity is checked after the permission, so these would also answer 403
    // with a junk body — but each one sends a body the route would accept, so a
    // 403 can only mean "a viewer may not", never "the test sent nonsense".
    const tag = await api(base, `/api/rooms/${roomId}/tags`, json("POST", { name: "แท็กของห้อง" }, ADMIN));
    assert.equal(tag.status, 201, tag.text);
    const tagId = tag.body.tag.id;
    const diagram = await api(base, `/api/boards/${drawdbId}/diagram`, { headers: ADMIN });
    const writes = [
      ["POST", "/api/boards", { name: "ห้ามสร้าง", roomId }],
      ["PUT", `/api/boards/${boardId}`, scene([el("a", 1)])],
      ["PATCH", `/api/boards/${boardId}/meta`, { title: "เปลี่ยนชื่อ" }],
      ["PATCH", `/api/boards/${boardId}/meta`, { roomId }],
      ["DELETE", `/api/boards/${boardId}`],
      ["POST", `/api/rooms/${roomId}/statuses`, { name: "ห้ามสถานะ", roomId }],
      ["PATCH", `/api/rooms/${roomId}/tags/${tagId}`, { name: "ห้ามแก้แท็ก" }],
      ["DELETE", `/api/rooms/${roomId}/tags/${tagId}`],
      ["POST", `/api/boards/${boardId}/tags`, { tagId }],
      ["DELETE", `/api/boards/${boardId}/tags/${tagId}`],
      ["POST", `/api/boards/${boardId}/tags/swap`, { from: tagId, to: tagId }],
      ["POST", `/api/boards/${boardId}/history/restore`, { tier: "changes", name: "2020-01-01T00-00-00-000Z.excalidraw.gz" }],
      ["POST", `/api/boards/${drawdbId}/diagram/history/restore`, { name: "drawdb-2020-01-01T00-00-00-000Z.json.gz" }],
      ["PUT", `/api/boards/${drawdbId}/diagram`, { version: diagram.body.version, diagram: { tables: [], references: [] } }],
      ["PATCH", `/api/rooms/${roomId}`, { name: "เปลี่ยนห้อง" }],
      ["POST", `/api/rooms/${roomId}/members`, { userId: "u-stranger", role: "viewer" }],
    ];
    for (const [method, path, body] of writes) {
      const res = body === undefined ? await api(base, path, { method, headers: VIEWER }) : await api(base, path, json(method, body, VIEWER));
      assert.equal(res.status, 403, `${method} ${path} answered ${res.status}: ${res.text.slice(0, 120)}`);
    }
  });

  await step("viewer: the websocket receives but its frame is refused", async () => {
    const tab = connect(base, boardId, VIEWER);
    await tab.open;
    const welcome = await waitMessage(tab, "welcome");
    assert.equal(welcome.canWrite, false);
    assert.equal(welcome.role, "viewer");
    tab.ws.send(JSON.stringify({ type: "update", saveId: 1, scene: scene([el("viewer", 1)]) }));
    await waitMessage(tab, "read-only");
    await waitMessage(tab, "save-failed");
    await sleep(200);
    const after = await api(base, `/api/boards/${boardId}`, { headers: ADMIN });
    assert.equal(after.status, 200);
    assert.equal(after.body.elements.some((element) => element.id === "viewer"), false, "a viewer's socket wrote the board");
    tab.ws.close();
  });

  await step("promote to editor: the same writes succeed and the socket may save", async () => {
    const promoted = await api(base, `/api/rooms/${roomId}/members/u-view`, json("PATCH", { role: "editor" }, ADMIN));
    assert.equal(promoted.status, 200, promoted.text);
    assert.equal(promoted.body.member.role, "editor");
    const saved = await api(base, `/api/boards/${boardId}`, json("PUT", scene([el("editor", 1)]), VIEWER));
    assert.equal(saved.status, 200, saved.text);
    const status = await api(base, `/api/rooms/${roomId}/statuses`, json("POST", { name: "ของเอดิเตอร์" }, VIEWER));
    assert.equal(status.status, 201, status.text);

    const tab = connect(base, boardId, VIEWER);
    await tab.open;
    const welcome = await waitMessage(tab, "welcome");
    assert.equal(welcome.canWrite, true);
    tab.ws.send(JSON.stringify({ type: "update", saveId: 1, scene: scene([el("editor", 2)]) }));
    await waitMessage(tab, "saved");
    const after = await api(base, `/api/boards/${boardId}`, { headers: ADMIN });
    assert.equal(after.body.elements.some((element) => element.id === "editor" && element.version === 2), true);
    tab.ws.close();
  });

  await step("a stranger still cannot see or search the room", async () => {
    assert.equal((await api(base, `/api/rooms/${roomId}/members`, { headers: STRANGER })).status, 404);
    assert.equal((await api(base, `/api/boards/${boardId}`, { headers: STRANGER })).status, 404);
    // a stranger owns nothing, so the directory does not open doors for them
    assert.equal((await users(base, "Alice", STRANGER)).status, 403);
    assert.equal((await api(base, `/api/rooms/${roomId}/members`, { headers: VIEWER })).status, 200, "a viewer reads the member list");
  });

  await box.stop();

  /* ----------------------------------------------------- AUTH_MODE=none */
  const none = await startServer({ env: { AUTH_MODE: "none" } });
  await assertNoUserMode(none.base);
  await step("AUTH_MODE=none: no directory and no viewer handling", async () => {
    assert.equal((await api(none.base, "/api/users?q=ali")).status, 404);
    const created = await api(none.base, "/api/rooms", json("POST", { name: "เปิด" }));
    assert.equal(created.status, 201);
    const board = await api(none.base, "/api/boards", json("POST", { name: "ปกติ", roomId: created.body.room.id }));
    assert.equal(board.status, 201);
    assert.equal((await api(none.base, `/api/boards/${board.body.id}`, json("PUT", scene([el("a", 1)])))).status, 200);
  });

  await none.stop();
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
