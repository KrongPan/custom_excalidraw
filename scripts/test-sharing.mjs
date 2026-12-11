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
const BOB = person("u-bob", "Bob ใจดี", "bob@example.com");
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

  for (const headers of [ADMIN, ALICE, BOB, VIEWER]) {
    assert.equal((await api(base, "/api/me", { headers })).status, 200);
  }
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
    const writes = [
      ["POST", "/api/boards", { name: "ห้ามสร้าง", roomId }],
      ["PUT", `/api/boards/${boardId}`, scene([el("a", 1)])],
      ["PATCH", `/api/boards/${boardId}/meta`, { title: "เปลี่ยนชื่อ" }],
      ["PATCH", `/api/boards/${boardId}/meta`, { roomId }],
      ["DELETE", `/api/boards/${boardId}`],
      ["POST", "/api/groups", { name: "ห้ามกลุ่ม", roomId }],
      ["POST", `/api/rooms/${roomId}/tags`, { name: "ห้ามแท็ก" }],
      ["POST", `/api/boards/${boardId}/tags/swap`, { tagIds: [] }],
      ["POST", `/api/boards/${boardId}/history/restore`, { tier: "changes", name: "x" }],
      ["PUT", `/api/boards/${drawdbId}/diagram`, { version: 0, diagram: { tables: [], relationships: [], subjectAreas: [] } }],
      ["PATCH", `/api/rooms/${roomId}`, { name: "เปลี่ยนห้อง" }],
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
    const group = await api(base, "/api/groups", json("POST", { name: "กลุ่มของเอดิเตอร์", roomId }, VIEWER));
    assert.equal(group.status, 201, group.text);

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
    // the directory itself is company-wide, but not a way into a room
    assert.equal((await users(base, "Alice", STRANGER)).status, 200);
  });

  await box.stop();

  /* ----------------------------------------------------- AUTH_MODE=none */
  const none = await startServer({ env: { AUTH_MODE: "none" } });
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
