#!/usr/bin/env node
/**
 * scripts/test-sharing-matrix.mjs — every write route against every role, and
 * the role changes that happen while somebody has the board open.
 *
 * The audit behind rooms left a table of routes no test covered. This suite
 * walks it:
 *   - for every write route: a viewer gets 403, an editor gets the status the
 *     route answers when it is allowed, an owner gets 200 on an owner-only route
 *     and 403 on it as an editor;
 *   - an editor demoted to viewer is refused over HTTP from the next request:
 *     the role is read per request, never cached on a connection;
 *   - a viewer who sends a nonsensical body to a room route gets 403, not the
 *     400 the body deserves — permission is decided before shape;
 *   - one person may be an editor in one room and a viewer in another;
 *   - a non-member reading a private room's member list gets 404, a viewer 200;
 *   - a legacy stored "member" reads as an editor and may write;
 *   - the websocket follows a role change both ways, and a removed member's
 *     socket follows too;
 *   - the drawDB GET carries canWrite and the read-only shell honours it.
 *
 *   node scripts/test-sharing-matrix.mjs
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
  const dir = dataDir || (await mkdtemp(join(tmpdir(), "boards-matrix-test-")));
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
  let up = false;
  for (let i = 0; i < 100; i += 1) {
    try {
      if ((await fetch(`${base}/api/health`)).ok) {
        up = true;
        break;
      }
    } catch {
      /* not listening yet */
    }
    await sleep(100);
  }
  if (!up) {
    await stop();
    throw new Error(`server did not start:\n${logs.join("").slice(-2000)}`);
  }
  return { base, port, dataDir: dir, logs, stop, text: () => logs.join("") };
}

const person = (id, name, email, roles = "") => ({
  "x-user-id": id,
  "x-user-name": encodeURIComponent(name),
  "x-user-email": encodeURIComponent(email),
  ...(roles ? { "x-user-roles": roles } : {}),
});
const OWNER = person("u-owner", "เจ้าของห้อง", "owner@example.com");
const EDITOR = person("u-editor", "เอดิเตอร์", "editor@example.com");
const VIEWER = person("u-viewer", "ผู้ชม", "viewer@example.com");
const OUTSIDER = person("u-outsider", "คนนอก", "outsider@example.com");
const DUAL = person("u-dual", "สองห้อง", "dual@example.com");
const LEGACY = person("u-legacy", "รุ่นเก่า", "legacy@example.com");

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
  source: "sharing-matrix",
  elements,
  appState: { theme: "light" },
  files: {},
});
const el = (id, version, extra = {}) => ({
  id,
  type: "rectangle",
  x: 0,
  y: 0,
  width: 100,
  height: 60,
  version,
  versionNonce: version,
  isDeleted: false,
  ...extra,
});
const DRAWDB_EMPTY = { tables: [], references: [] };
const emptyTable = (n) => ({ id: `t${n}`, name: `ตาราง ${n}`, x: 0, y: 0, fields: [], indices: [] });

/** A one-pixel PNG: the preview route sniffs the header, so a stub will not do. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

/**
 * The identity guard: without it a server that lost its AUTH_MODE answers every
 * caller as anonymous, and several of these assertions would then pass by
 * accident. Every suite that talks to a user-system server must check first.
 */
async function assertRealIdentity(base, headers, label = "owner") {
  const me = await api(base, "/api/me", { headers });
  assert.equal(me.status, 200, `GET /api/me (${label}) answered ${me.status}`);
  assert.equal(me.body?.anonymous, undefined, `GET /api/me (${label}) reports anonymous: ${me.text}`);
  assert.equal(typeof me.body?.id, "string", `GET /api/me (${label}) has no id: ${me.text}`);
  return me.body;
}

function connect(base, id, headers) {
  const ws = new WebSocket(`${base.replace(/^http/, "ws")}/ws/board/${encodeURIComponent(id)}?name=probe`, { headers });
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
async function waitMessage(tab, type, timeout = 5000, accept = () => true) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const found = tab.messages.find((message) => message.type === type && accept(message));
    if (found) return found;
    await sleep(50);
  }
  throw new Error(`no ${type} message; saw ${tab.messages.map((m) => m.type).join(",") || "(none)"}`);
}

try {
  const box = await startServer({ env: { AUTH_MODE: "header" } });
  const base = box.base;
  process.stdout.write(`sharing matrix — AUTH_MODE=header, DATA_DIR=${box.dataDir}\n`);

  for (const [headers, id] of [
    [OWNER, "u-owner"],
    [EDITOR, "u-editor"],
    [VIEWER, "u-viewer"],
    [OUTSIDER, "u-outsider"],
    [DUAL, "u-dual"],
    [LEGACY, "u-legacy"],
  ]) {
    assert.equal((await assertRealIdentity(base, headers, id)).id, id);
  }

  /* --------------------------------------------------------------- fixture */

  let ownerRoom = "";
  let scratchRoom = "";
  let boardId = "";
  let drawdbId = "";
  let groupId = "";
  let tagId = "";
  let secondTagId = "";

  await step("fixture: a private room with an owner, an editor, a viewer", async () => {
    const room = await api(base, "/api/rooms", json("POST", { name: "ห้องแมทริกซ์" }, OWNER));
    assert.equal(room.status, 201, room.text);
    ownerRoom = room.body.room.id;
    assert.match(ownerRoom, /^room_[0-9a-f]{8}$/);
    for (const [userId, role] of [
      ["u-editor", "editor"],
      ["u-viewer", "viewer"],
      ["u-dual", "editor"],
      ["u-legacy", "member"],
    ]) {
      const added = await api(base, `/api/rooms/${ownerRoom}/members`, json("POST", { userId, role }, OWNER));
      assert.equal(added.status, 201, `${userId}: ${added.text}`);
    }
    const board = await api(base, "/api/boards", json("POST", { name: "กระดาน", roomId: ownerRoom }, OWNER));
    assert.equal(board.status, 201, board.text);
    boardId = board.body.id;
    const diagram = await api(base, "/api/boards", json("POST", { name: "ไดอะแกรม", roomId: ownerRoom, type: "drawdb" }, OWNER));
    assert.equal(diagram.status, 201, diagram.text);
    drawdbId = diagram.body.id;
    const group = await api(base, "/api/groups", json("POST", { name: "กลุ่ม", roomId: ownerRoom }, OWNER));
    assert.equal(group.status, 201, group.text);
    groupId = group.body.group.id;
    const tag = await api(base, `/api/rooms/${ownerRoom}/tags`, json("POST", { name: "งานด่วน" }, OWNER));
    assert.equal(tag.status, 201, tag.text);
    tagId = tag.body.tag.id;
    const tag2 = await api(base, `/api/rooms/${ownerRoom}/tags`, json("POST", { name: "ภายหลัง" }, OWNER));
    assert.equal(tag2.status, 201, tag2.text);
    secondTagId = tag2.body.tag.id;
  });

  /* -------------------------------------------------------- route matrix */

  /**
   * Each entry runs the route as one caller and reports the status. The viewer
   * must see 403 on all of them; the editor must see the allowed status; an
   * owner-only route answers the editor 403 and the owner 200.
   */
  const ROUTES = [
    {
      name: "POST /api/boards",
      can: "editor",
      allowed: 201,
      run: (who) => {
        const name = `สร้าง-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        return api(base, "/api/boards", json("POST", { name, roomId: ownerRoom }, who));
      },
    },
    {
      name: "PUT /api/boards/:id",
      can: "editor",
      allowed: 200,
      run: (who, n) => api(base, `/api/boards/${boardId}`, json("PUT", scene([el("shared", n)]), who)),
    },
    {
      name: "PATCH /api/boards/:id/meta",
      can: "editor",
      allowed: 200,
      run: (who, n) => api(base, `/api/boards/${boardId}/meta`, json("PATCH", { title: `ชื่อ ${n}` }, who)),
    },
    {
      name: "DELETE /api/boards/:id (owner only)",
      can: "owner",
      allowed: 200,
      run: async (who) => {
        const made = await api(base, "/api/boards", json("POST", { name: `ลบได้-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, roomId: ownerRoom }, OWNER));
        assert.equal(made.status, 201, made.text);
        return api(base, `/api/boards/${made.body.id}`, { method: "DELETE", headers: who });
      },
    },
    {
      name: "POST /api/groups",
      can: "editor",
      allowed: 201,
      run: (who) => api(base, "/api/groups", json("POST", { name: `กลุ่ม-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, roomId: ownerRoom }, who)),
    },
    {
      name: "PATCH /api/groups/:id",
      can: "editor",
      allowed: 200,
      run: (who, n) => api(base, `/api/groups/${groupId}`, json("PATCH", { color: n % 2 ? "amber" : "teal" }, who)),
    },
    {
      name: "DELETE /api/groups/:id (owner only)",
      can: "owner",
      allowed: 200,
      run: async (who) => {
        const made = await api(base, "/api/groups", json("POST", { name: `ลบกลุ่ม-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, roomId: ownerRoom }, OWNER));
        assert.equal(made.status, 201, made.text);
        return api(base, `/api/groups/${made.body.group.id}`, { method: "DELETE", headers: who });
      },
    },
    {
      name: "POST /api/rooms/:id/tags",
      can: "editor",
      allowed: 201,
      run: (who) => api(base, `/api/rooms/${ownerRoom}/tags`, json("POST", { name: `แท็ก-${Date.now()}-${Math.random().toString(36).slice(2, 7)}` }, who)),
    },
    {
      name: "PATCH /api/rooms/:id/tags/:tagId",
      can: "editor",
      allowed: 200,
      run: (who, n) => api(base, `/api/rooms/${ownerRoom}/tags/${tagId}`, json("PATCH", { color: n % 2 ? "red" : "blue" }, who)),
    },
    {
      name: "DELETE /api/rooms/:id/tags/:tagId (owner only)",
      can: "owner",
      allowed: 200,
      run: async (who) => {
        const made = await api(base, `/api/rooms/${ownerRoom}/tags`, json("POST", { name: `ลบแท็ก-${Date.now()}-${Math.random().toString(36).slice(2, 7)}` }, OWNER));
        assert.equal(made.status, 201, made.text);
        return api(base, `/api/rooms/${ownerRoom}/tags/${made.body.tag.id}`, { method: "DELETE", headers: who });
      },
    },
    {
      name: "POST /api/boards/:id/tags",
      can: "editor",
      allowed: 200,
      run: (who, n) =>
        api(base, `/api/boards/${boardId}/tags`, json("POST", { tagId: n % 2 ? tagId : secondTagId }, who)),
    },
    {
      name: "DELETE /api/boards/:id/tags/:tagId",
      can: "editor",
      allowed: 200,
      run: (who) => api(base, `/api/boards/${boardId}/tags/${tagId}`, { method: "DELETE", headers: who }),
    },
    {
      name: "POST /api/boards/:id/tags/swap",
      can: "editor",
      allowed: 200,
      prepare: async () => {
        const added = await api(base, `/api/boards/${boardId}/tags`, json("POST", { tagId }, OWNER));
        assert.equal(added.status, 200, added.text);
      },
      run: (who) => api(base, `/api/boards/${boardId}/tags/swap`, json("POST", { from: tagId, to: secondTagId }, who)),
    },
    {
      name: "POST /api/groups/:id/tags",
      can: "editor",
      allowed: 200,
      run: (who, n) => api(base, `/api/groups/${groupId}/tags`, json("POST", { tagId: n % 2 ? secondTagId : tagId }, who)),
    },
    {
      name: "DELETE /api/groups/:id/tags/:tagId",
      can: "editor",
      allowed: 200,
      run: (who) => api(base, `/api/groups/${groupId}/tags/${tagId}`, { method: "DELETE", headers: who }),
    },
    {
      name: "PATCH /api/rooms/:id (owner only)",
      can: "owner",
      allowed: 200,
      run: (who, n) => api(base, `/api/rooms/${ownerRoom}`, json("PATCH", { color: n % 2 ? "teal" : "rose" }, who)),
    },
    {
      name: "POST /api/rooms/:id/members (owner only)",
      can: "owner",
      allowed: 201,
      run: (who, n) => api(base, `/api/rooms/${ownerRoom}/members`, json("POST", { userId: `u-guest-${n}`, role: "viewer" }, who)),
    },
    {
      name: "PATCH /api/rooms/:id/members/:userId (owner only)",
      can: "owner",
      allowed: 200,
      run: async (who, n) => {
        assert.equal((await api(base, `/api/rooms/${ownerRoom}/members`, json("POST", { userId: `u-guest-${n}`, role: "viewer" }, OWNER))).status, 201);
        return api(base, `/api/rooms/${ownerRoom}/members/u-guest-${n}`, json("PATCH", { role: n % 2 ? "viewer" : "editor" }, who));
      },
    },
    {
      name: "DELETE /api/rooms/:id/members/:userId (owner only)",
      can: "owner",
      allowed: 200,
      run: async (who, n) => {
        const userId = `u-guest-${n}`;
        assert.equal((await api(base, `/api/rooms/${ownerRoom}/members`, json("POST", { userId, role: "viewer" }, OWNER))).status, 201);
        return api(base, `/api/rooms/${ownerRoom}/members/${userId}`, { method: "DELETE", headers: who });
      },
    },
    {
      // the room is the owner's and empty (only an empty room may go), and
      // every caller is a member of it, so nobody meets the "not visible, 404"
      // leg — the answer is always a permission, never a missing room
      name: "DELETE /api/rooms/:id (owner only)",
      can: "owner",
      allowed: 200,
      prepare: async () => {
        const made = await api(base, "/api/rooms", json("POST", { name: `ห้องว่าง-${Date.now()}-${Math.random().toString(36).slice(2, 7)}` }, OWNER));
        assert.equal(made.status, 201, made.text);
        scratchRoom = made.body.room.id;
        for (const [userId, role] of [["u-editor", "editor"], ["u-viewer", "viewer"]]) {
          assert.equal((await api(base, `/api/rooms/${scratchRoom}/members`, json("POST", { userId, role }, OWNER))).status, 201);
        }
      },
      run: (who) => api(base, `/api/rooms/${scratchRoom}`, { method: "DELETE", headers: who }),
    },
    {
      name: "PUT /api/boards/:id/diagram",
      can: "editor",
      allowed: 200,
      // version is the optimistic lock: read the current one, then save on it
      run: async (who) => {
        const current = await api(base, `/api/boards/${drawdbId}/diagram`, { headers: OWNER });
        assert.equal(current.status, 200, current.text);
        return api(base, `/api/boards/${drawdbId}/diagram`, json("PUT", { version: current.body.version, diagram: { ...DRAWDB_EMPTY, tables: [emptyTable(Date.now())] } }, who));
      },
    },
    {
      name: "PUT /api/boards/:id/diagram/preview",
      can: "editor",
      allowed: 200,
      run: (who) =>
        api(base, `/api/boards/${drawdbId}/diagram/preview`, {
          method: "PUT",
          headers: { "content-type": "image/png", ...who },
          body: PNG,
        }),
    },
    {
      name: "POST /api/boards/:id/diagram/history/restore",
      can: "editor",
      allowed: 404,
      // a snapshot name that does not exist: an allowed caller reaches the
      // snapshot store and is told 404, a viewer never gets that far
      run: (who) => api(base, `/api/boards/${drawdbId}/diagram/history/restore`, json("POST", { name: "drawdb-2020-01-01T00-00-00-000Z.json.gz" }, who)),
    },
    {
      name: "POST /api/boards/:id/history/restore",
      can: "editor",
      allowed: 404,
      run: (who) => api(base, `/api/boards/${boardId}/history/restore`, json("POST", { tier: "changes", name: "2020-01-01T00-00-00-000Z.excalidraw.gz" }, who)),
    },
  ];

  /*
   * Each route gets a fresh fixture before every caller runs it. Some routes
   * destroy what the next caller would write to (the owner deleting a board,
   * a guest leaving the room), and a fixture that only works on the first
   * caller turns a permission bug into a confusing 404.
   */
  let seq = 0;
  async function routeRun(route, who) {
    seq += 1;
    if (route.prepare) await route.prepare();
    return route.run(who, seq);
  }

  await step(`viewer is refused on every write route (${ROUTES.length} routes)`, async () => {
    for (const route of ROUTES) {
      const res = await routeRun(route, VIEWER);
      assert.equal(res.status, 403, `${route.name} as viewer answered ${res.status}: ${res.text.slice(0, 160)}`);
      assert.equal(typeof res.body?.error, "string", `${route.name} as viewer has no error body`);
    }
  });

  await step("editor is allowed on the routes a member may use", async () => {
    for (const route of ROUTES.filter((entry) => entry.can === "editor")) {
      const res = await routeRun(route, EDITOR);
      assert.equal(res.status, route.allowed, `${route.name} as editor answered ${res.status}: ${res.text.slice(0, 160)}`);
    }
  });

  await step("owner-only routes: editor 403, owner 200", async () => {
    for (const route of ROUTES.filter((entry) => entry.can === "owner")) {
      const refused = await routeRun(route, EDITOR);
      assert.equal(refused.status, 403, `${route.name} as editor answered ${refused.status}: ${refused.text.slice(0, 160)}`);
      const allowed = await routeRun(route, OWNER);
      assert.equal(allowed.status, route.allowed, `${route.name} as owner answered ${allowed.status}: ${allowed.text.slice(0, 160)}`);
    }
  });

  await step("a viewer may remove itself from the room (200), not another member", async () => {
    const id = ownerRoom; // the fixture room already holds the viewer
    const other = await api(base, `/api/rooms/${id}/members/u-owner`, { method: "DELETE", headers: VIEWER });
    assert.equal(other.status, 403, "a viewer removing the owner");
    const self = await api(base, `/api/rooms/${id}/members/u-viewer`, { method: "DELETE", headers: VIEWER });
    assert.equal(self.status, 200, self.text);
    // put the viewer back for the rest of the suite
    assert.equal((await api(base, `/api/rooms/${ownerRoom}/members`, json("POST", { userId: "u-viewer", role: "viewer" }, OWNER))).status, 201);
  });

  await step("permission comes before body validation on the room routes", async () => {
    // a viewer gets 403 for a body the route would reject anyway — never a 400
    // that tells them their request was malformed rather than refused
    for (const [method, path, body] of [
      ["PATCH", `/api/rooms/${ownerRoom}`, { color: "chartreuse" }],
      ["PATCH", `/api/rooms/${ownerRoom}`, {}],
      ["POST", `/api/rooms/${ownerRoom}/members`, { userId: 42, role: "nope" }],
      ["PATCH", `/api/rooms/${ownerRoom}/members/u-editor`, { role: "nope" }],
    ]) {
      const res = await api(base, path, json(method, body, VIEWER));
      assert.equal(res.status, 403, `${method} ${path} as viewer with a bad body answered ${res.status}: ${res.text}`);
    }
    // and an owner still hears about the bad body
    const ownerBad = await api(base, `/api/rooms/${ownerRoom}`, json("PATCH", { color: "chartreuse" }, OWNER));
    assert.equal(ownerBad.status, 400, ownerBad.text);
  });

  await step("member list: non-member 404, viewer 200", async () => {
    assert.equal((await api(base, `/api/rooms/${ownerRoom}/members`, { headers: OUTSIDER })).status, 404);
    const list = await api(base, `/api/rooms/${ownerRoom}/members`, { headers: VIEWER });
    assert.equal(list.status, 200);
    assert.ok(Array.isArray(list.body.members));
    assert.equal(list.body.room.role, "viewer");
  });

  await step("a legacy stored member reads as editor on the wire and may write", async () => {
    const list = await api(base, `/api/rooms/${ownerRoom}/members`, { headers: OWNER });
    const legacy = list.body.members.find((member) => member.userId === "u-legacy");
    // added as "member" (the pre-viewer word the API still accepts): it is
    // stored under that word and read back as its modern meaning, editor
    assert.equal(legacy?.role, "editor", "a legacy member is reported as an editor");
    assert.equal((await api(base, "/api/me", { headers: LEGACY })).body.id, "u-legacy");
    assert.equal((await api(base, "/api/rooms", { headers: LEGACY })).body.rooms.find((room) => room.id === ownerRoom)?.role, "editor");
    const write = await api(base, `/api/boards/${boardId}`, json("PUT", scene([el("legacy", 1)]), LEGACY));
    assert.equal(write.status, 200, `a legacy member is an editor: ${write.text}`);
    const ws = connect(base, boardId, LEGACY);
    await ws.open;
    const welcome = await waitMessage(ws, "welcome");
    assert.equal(welcome.canWrite, true);
    ws.ws.close();
  });

  await step("one person: editor in room A, viewer in room B", async () => {
    const roomB = await api(base, "/api/rooms", json("POST", { name: "ห้องบี" }, OWNER));
    assert.equal(roomB.status, 201, roomB.text);
    const idB = roomB.body.room.id;
    assert.equal((await api(base, `/api/rooms/${idB}/members`, json("POST", { userId: "u-dual", role: "viewer" }, OWNER))).status, 201);
    const boardB = await api(base, "/api/boards", json("POST", { name: "กระดานบี", roomId: idB }, OWNER));
    assert.equal(boardB.status, 201, boardB.text);

    const inA = await api(base, `/api/boards/${boardId}`, json("PUT", scene([el("dual-a", 1)]), DUAL));
    assert.equal(inA.status, 200, `editor in A: ${inA.text}`);
    const inB = await api(base, `/api/boards/${boardB.body.id}`, json("PUT", scene([el("dual-b", 1)]), DUAL));
    assert.equal(inB.status, 403, `viewer in B: ${inB.text}`);

    const tabA = connect(base, boardId, DUAL);
    const tabB = connect(base, boardB.body.id, DUAL);
    await Promise.all([tabA.open, tabB.open]);
    assert.equal((await waitMessage(tabA, "welcome")).canWrite, true);
    assert.equal((await waitMessage(tabB, "welcome")).canWrite, false);
    tabB.ws.send(JSON.stringify({ type: "update", saveId: 1, scene: scene([el("dual-b", 2)]) }));
    await waitMessage(tabB, "read-only");
    tabA.ws.close();
    tabB.ws.close();
  });

  await step("an editor demoted to viewer is refused from the next HTTP write", async () => {
    const demoted = await api(base, `/api/rooms/${ownerRoom}/members/u-editor`, json("PATCH", { role: "viewer" }, OWNER));
    assert.equal(demoted.status, 200, demoted.text);
    const before = await api(base, `/api/boards/${boardId}`, { headers: OWNER });
    const write = await api(base, `/api/boards/${boardId}`, json("PUT", scene([el("demoted", 99)]), EDITOR));
    assert.equal(write.status, 403, `demoted editor: ${write.text}`);
    const after = await api(base, `/api/boards/${boardId}`, { headers: OWNER });
    assert.equal(after.body.elements.some((element) => element.id === "demoted"), false);
    assert.equal(before.body.elements.some((element) => element.id === "demoted"), false);
    // promotion brings the writes back
    assert.equal((await api(base, `/api/rooms/${ownerRoom}/members/u-editor`, json("PATCH", { role: "editor" }, OWNER))).status, 200);
    const again = await api(base, `/api/boards/${boardId}`, json("PUT", scene([el("promoted", 1)]), EDITOR));
    assert.equal(again.status, 200, again.text);
  });

  /* ------------------------------------------------------ live role change */

  await step("websocket: demote while open refuses the next frame, writes nothing", async () => {
    assert.equal((await api(base, `/api/rooms/${ownerRoom}/members/u-editor`, json("PATCH", { role: "editor" }, OWNER))).status, 200);
    const tab = connect(base, boardId, EDITOR);
    await tab.open;
    const welcome = await waitMessage(tab, "welcome");
    assert.equal(welcome.canWrite, true);
    // one allowed save first, so the socket is known to write
    tab.ws.send(JSON.stringify({ type: "update", saveId: 1, scene: scene([el("before-demote", 1)]) }));
    await waitMessage(tab, "saved", 5000, (m) => m.saveId === 1);

    assert.equal((await api(base, `/api/rooms/${ownerRoom}/members/u-editor`, json("PATCH", { role: "viewer" }, OWNER))).status, 200);
    // the demoted tab is told, without any further frame from it
    const roleFrame = await waitMessage(tab, "role");
    assert.equal(roleFrame.canWrite, false);
    assert.equal(roleFrame.role, "viewer");

    tab.ws.send(JSON.stringify({ type: "update", saveId: 2, scene: scene([el("after-demote", 1)]) }));
    const readOnly = await waitMessage(tab, "read-only", 5000, () => true);
    assert.equal(readOnly.board, boardId);
    await waitMessage(tab, "save-failed", 5000, (m) => m.saveId === 2);
    await sleep(500); // longer than the persist debounce
    const stored = await api(base, `/api/boards/${boardId}`, { headers: OWNER });
    assert.equal(stored.body.elements.some((element) => element.id === "after-demote"), false, "a demoted editor's frame was persisted");
    assert.equal(stored.body.elements.some((element) => element.id === "before-demote"), true);
    tab.ws.close();
    assert.equal((await api(base, `/api/rooms/${ownerRoom}/members/u-editor`, json("PATCH", { role: "editor" }, OWNER))).status, 200);
  });

  await step("websocket: promote while open lets the same socket save", async () => {
    const tab = connect(base, boardId, VIEWER);
    await tab.open;
    assert.equal((await waitMessage(tab, "welcome")).canWrite, false);
    assert.equal((await api(base, `/api/rooms/${ownerRoom}/members/u-viewer`, json("PATCH", { role: "editor" }, OWNER))).status, 200);
    const roleFrame = await waitMessage(tab, "role");
    assert.equal(roleFrame.canWrite, true);
    assert.equal(roleFrame.role, "editor");
    tab.ws.send(JSON.stringify({ type: "update", saveId: 3, scene: scene([el("promoted-live", 1)]) }));
    await waitMessage(tab, "saved", 5000, (m) => m.saveId === 3);
    await sleep(400);
    const stored = await api(base, `/api/boards/${boardId}`, { headers: OWNER });
    assert.equal(stored.body.elements.some((element) => element.id === "promoted-live"), true);
    tab.ws.close();
    assert.equal((await api(base, `/api/rooms/${ownerRoom}/members/u-viewer`, json("PATCH", { role: "viewer" }, OWNER))).status, 200);
  });

  await step("websocket: a removed member's socket stops writing and cannot save", async () => {
    assert.equal((await api(base, `/api/rooms/${ownerRoom}/members/u-editor`, json("PATCH", { role: "editor" }, OWNER))).status, 200);
    const tab = connect(base, boardId, EDITOR);
    await tab.open;
    assert.equal((await waitMessage(tab, "welcome")).canWrite, true);
    assert.equal((await api(base, `/api/rooms/${ownerRoom}/members/u-editor`, { method: "DELETE", headers: OWNER })).status, 200);
    const roleFrame = await waitMessage(tab, "role");
    assert.equal(roleFrame.canWrite, false);
    tab.ws.send(JSON.stringify({ type: "update", saveId: 4, scene: scene([el("removed", 1)]) }));
    await waitMessage(tab, "save-failed", 5000, (m) => m.saveId === 4);
    await sleep(500);
    const stored = await api(base, `/api/boards/${boardId}`, { headers: OWNER });
    assert.equal(stored.body.elements.some((element) => element.id === "removed"), false);
    assert.equal((await api(base, `/api/boards/${boardId}`, { headers: EDITOR })).status, 404, "a removed member reads nothing");
    tab.ws.close();
  });

  await step("the drawDB GET carries canWrite and the shell opens read-only", async () => {
    assert.equal((await api(base, `/api/rooms/${ownerRoom}/members`, json("POST", { userId: "u-viewer", role: "viewer" }, OWNER))).status, 409, "already a member");
    const viewerGet = await api(base, `/api/boards/${drawdbId}/diagram`, { headers: VIEWER });
    assert.equal(viewerGet.status, 200);
    assert.equal(viewerGet.body.canWrite, false);
    assert.equal((await api(base, `/api/boards/${drawdbId}/diagram`, { headers: OWNER })).body.canWrite, true);
    assert.equal((await api(base, `/api/boards/${drawdbId}/diagram`, { headers: OUTSIDER })).status, 404);
    const shell = await api(base, `/d/${drawdbId}`, { headers: VIEWER });
    assert.equal(shell.status, 200);
    // the bar is what tells a viewer why the editor will not take an edit
    assert.match(shell.text, /<[^>]*class="[^"]*\breadonly-bar\b[^"]*"[^>]*>/);
    const bar = shell.text.match(/<[^>]*class="[^"]*\breadonly-bar\b[^"]*"[^>]*>/)[0];
    assert.match(bar, /id="readonly"/);
    assert.doesNotMatch(bar, /\shidden(?:[\s=>]|$)/);
    // and the same page as an editor has it hidden
    const editorShell = await api(base, `/d/${drawdbId}`, { headers: OWNER });
    const editorBar = editorShell.text.match(/<[^>]*class="[^"]*\breadonly-bar\b[^"]*"[^>]*>/);
    assert.ok(editorBar, "the shell always has the bar");
    assert.match(editorBar[0], /\shidden(?:[\s=>]|$)/);
    // a new board never echoes canWrite to its creator
    const made = await api(base, "/api/boards", json("POST", { name: "ใหม่", roomId: ownerRoom }, OWNER));
    assert.equal(made.body.canWrite, undefined);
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
