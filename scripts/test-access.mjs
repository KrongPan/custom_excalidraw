#!/usr/bin/env node
/**
 * scripts/test-access.mjs — who may read and who may delete.
 *
 * Three doors, one rule each:
 *   - with no identity at all (AUTH_MODE unset) the server is the old server:
 *     every board, every download, every websocket, and an anonymous visitor
 *     is not a "member" the page has to be careful about;
 *   - with identity on, an anonymous visitor only walks into rooms marked
 *     `everyone`, and deleting a board or a group is the owner's call, not a
 *     member's;
 *   - with `AUTH_REQUIRED=1`, board content — the page, scenes, thumbnails,
 *     the manifest, the editor and the websocket — needs a signed-in user,
 *     while the health check and /api/me stay open;
 *   - a request that changes something must come from this same site, unless
 *     ALLOWED_ORIGINS names the other site.
 *
 *   node scripts/test-access.mjs
 *
 * Needs the ws package at app/node_modules (the server needs it anyway).
 */

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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

async function startServer({ dataDir, env = {} } = {}) {
  const dir = dataDir || (await mkdtemp(join(tmpdir(), "boards-access-test-")));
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
    "ALLOWED_ORIGINS",
  ]) {
    delete env0[key];
  }
  const child = spawn(process.execPath, [SERVER], {
    cwd: ROOT,
    env: {
      ...env0,
      HISTORY_EVERY: "1000",
      HISTORY_MIGRATE: "0",
      GALLERY_BUILD: "",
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

const OPEN_ROOM = "room_11112222";
const SECRET_ROOM = "room_33334444";
const OPEN_GROUP = "grp_11112222";
const SECRET_GROUP = "grp_22223333";

/**
 * Two rooms: "ทั่วไป", open to anybody who walks in, and a members-only one.
 * board-a lives in the open room; board-secret and board-ops in the closed one;
 * alice owns the closed room, bob is only a member of it.
 */
async function seed(dataDir) {
  const scene = (title) => ({
    type: "excalidraw",
    version: 2,
    source: "access-test",
    elements: [],
    appState: { name: title },
    files: {},
  });
  const rooms = {
    version: 1,
    rooms: [
      {
        id: OPEN_ROOM,
        name: "ทั่วไป",
        color: "violet",
        everyone: true,
        members: [],
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: SECRET_ROOM,
        name: "ทีมลับ",
        color: "rose",
        everyone: false,
        members: [
          { userId: "u-alice", role: "owner", addedAt: "2026-01-01T00:00:00.000Z" },
          { userId: "u-bob", role: "member", addedAt: "2026-01-01T00:00:00.000Z" },
        ],
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ],
  };
  await writeFile(join(dataDir, ".rooms.json"), `${JSON.stringify(rooms, null, 2)}\n`);
  const boards = [
    ["board-a", "ห้องเอ", OPEN_ROOM],
    ["board-secret", "แผนลับ", SECRET_ROOM],
    ["board-ops", "งานภายใน", SECRET_ROOM],
  ];
  for (const [id, title, roomId] of boards) {
    await mkdir(join(dataDir, id), { recursive: true });
    await writeFile(join(dataDir, id, "scene.excalidraw"), `${JSON.stringify(scene(title), null, 2)}\n`);
    await writeFile(join(dataDir, id, "meta.json"), `${JSON.stringify({ title, roomId }, null, 2)}\n`);
  }
  const stamps = { createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
  await writeFile(
    join(dataDir, ".groups.json"),
    `${JSON.stringify(
      {
        version: 1,
        groups: [
          { id: OPEN_GROUP, name: "งาน", color: "blue", roomId: OPEN_ROOM, ...stamps },
          { id: SECRET_GROUP, name: "ลับ", color: "red", roomId: SECRET_ROOM, ...stamps },
        ],
      },
      null,
      2,
    )}\n`,
  );
  // the catalogue page is rendered per request from a real build, so build one
  const gallery = join(dataDir, "gallery");
  await mkdir(join(gallery, "thumbs"), { recursive: true });
  const built = spawnSync(process.execPath, [join(ROOT, "gallery", "build.mjs"), "--no-render"], {
    env: { ...process.env, SCENES_DIR: dataDir, SITE_DIR: gallery },
    encoding: "utf8",
  });
  assert.equal(built.status, 0, `gallery build failed: ${built.stderr || built.stdout}`);
  for (const [id] of boards) {
    await writeFile(join(gallery, "thumbs", `${id}.png`), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  }
  const app = join(dataDir, "app");
  await mkdir(app, { recursive: true });
  await writeFile(join(app, "index.html"), "<!doctype html><title>shell</title>shell\n");
}

/* ----------------------------------------------------------------- identities */

const ALICE = { "x-user-id": "u-alice" };
const BOB = { "x-user-id": "u-bob" };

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

const boardIds = async (base, headers, query = "") => {
  const answer = await api(base, `/api/boards${query}`, { headers });
  return answer.status === 200 ? answer.body.boards.map((board) => board.id) : [];
};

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

const EVIL = { origin: "http://evil.example" };
const localOrigin = (server) => ({ origin: `http://127.0.0.1:${server.port}` });

/**
 * Whether the rendered page's card for `id` offers delete in its ⋯ menu.
 * The menu is client-rendered; the card carries the same server-side
 * permission flag the menu reads, so this checks the offer without a browser.
 */
const offersDelete = (page, id) => {
  const tag = page.match(new RegExp(`<article[^>]*data-slug="${id}"[^>]*>`));
  return Boolean(tag && /data-can-delete="1"/.test(tag[0]));
};

/* --------------------------------------------------------------------- main */

try {
  /* ---------------------------------------- no identity: the server as it was */

  const plainDir = await mkdtemp(join(tmpdir(), "boards-access-plain-"));
  await seed(plainDir);
  const plain = await startServer({ dataDir: plainDir });
  process.stdout.write(`access tests — no identity, DATA_DIR=${plain.dataDir}\n`);

  await step("no identity: every board is listed, read, thumbnailed and joined", async () => {
    assert.deepEqual((await boardIds(plain.base)).sort(), ["board-a", "board-ops", "board-secret"]);
    assert.equal((await api(plain.base, "/scenes/board-secret.excalidraw")).status, 200);
    assert.equal((await api(plain.base, "/gallery/thumbs/board-secret.png")).status, 200);
    assert.equal((await api(plain.base, "/gallery/scenes/board-secret.excalidraw")).status, 200);
    assert.equal(await upgradeStatus(plain.port, "board-secret"), 101);
    assert.match((await api(plain.base, "/")).text, /ห้องเอ/);
  });

  await step("no identity: the page still offers delete, and delete works", async () => {
    const page = await api(plain.base, "/");
    assert.ok(offersDelete(page.text, "board-a"));
    assert.equal((await api(plain.base, `/api/boards/board-a`, { method: "DELETE" })).status, 200);
    assert.equal((await api(plain.base, `/api/groups/${OPEN_GROUP}`, { method: "DELETE" })).status, 200);
  });

  await step("a cross-origin write is refused, a same-origin one is not", async () => {
    const evil = await api(plain.base, "/api/boards", json("POST", { name: "จากเว็บอื่น" }, EVIL));
    assert.equal(evil.status, 403);
    assert.equal(evil.body.error, "cross-origin request refused");
    assert.equal((await boardIds(plain.base)).includes("จากเว็บอื่น"), false);
    const same = await api(plain.base, "/api/boards", json("POST", { name: "จากที่นี่" }, localOrigin(plain)));
    assert.equal(same.status, 201);
    // a delete is a write too
    const evilDelete = await api(plain.base, "/api/groups/grp_deadbeef", { method: "DELETE", headers: EVIL });
    assert.equal(evilDelete.status, 403);
    // and so is the websocket's hello
    assert.equal(await upgradeStatus(plain.port, "board-op-x", EVIL), 403);
  });

  await step("a malformed ALLOWED_ORIGINS stops the server at boot", async () => {
    const port = await freePort();
    const { code, text } = await new Promise((ok) => {
      const child = spawn(process.execPath, [SERVER], {
        cwd: ROOT,
        env: {
          ...process.env,
          AUTH_MODE: "none",
          PORT: String(port),
          ALLOWED_ORIGINS: "not a url",
          DATA_DIR: plain.dataDir,
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      const chunks = [];
      child.stdout.on("data", (chunk) => chunks.push(chunk.toString()));
      child.stderr.on("data", (chunk) => chunks.push(chunk.toString()));
      child.on("exit", (code) => ok({ code, text: chunks.join("") }));
    });
    assert.equal(code, 1);
    assert.match(text, /ALLOWED_ORIGINS/);
  });

  /* ------------------------------------ identity on: anonymous walks in the open */

  const anonDir = await mkdtemp(join(tmpdir(), "boards-access-anon-"));
  await seed(anonDir);
  const anon = await startServer({ dataDir: anonDir, env: { AUTH_MODE: "header" } });
  process.stdout.write(`access tests — anonymous, DATA_DIR=${anon.dataDir}\n`);

  await step("anonymous: only the open room's board is listed, read and joined", async () => {
    assert.deepEqual(await boardIds(anon.base), ["board-a"]);
    assert.equal((await api(anon.base, "/scenes/board-a.excalidraw")).status, 200);
    assert.equal((await api(anon.base, "/gallery/thumbs/board-a.png")).status, 200);
    assert.equal(await upgradeStatus(anon.port, "board-a"), 101);
    for (const path of [
      "/scenes/board-secret.excalidraw",
      "/gallery/thumbs/board-secret.png",
      "/gallery/scenes/board-secret.excalidraw",
      "/b/board-secret",
      "/api/boards/board-secret",
    ]) {
      assert.equal((await api(anon.base, path)).status, 404, path);
    }
    assert.equal(await upgradeStatus(anon.port, "board-secret"), 404);
    // the manifest is the same list in JSON
    const manifest = (await api(anon.base, "/gallery/manifest.json")).text;
    assert.match(manifest, /board-a/);
    assert.doesNotMatch(manifest, /board-secret/);
  });

  await step("anonymous: a room they are not in cannot be asked for by name", async () => {
    assert.equal((await api(anon.base, `/api/boards?room=${SECRET_ROOM}`)).status, 404);
    // the open room is still addressable — that is what the menu links to
    assert.deepEqual(await boardIds(anon.base, {}, `?room=${OPEN_ROOM}`), ["board-a"]);
    const rooms = (await api(anon.base, "/api/rooms")).body.rooms;
    assert.deepEqual(rooms.map((room) => [room.id, room.role]), [[OPEN_ROOM, "member"]]);
  });

  await step("anonymous: the page shows the open room and offers no delete", async () => {
    const page = await api(anon.base, "/");
    assert.equal(page.status, 200);
    assert.match(page.text, /ห้องเอ/);
    assert.doesNotMatch(page.text, /แผนลับ/);
    assert.equal(offersDelete(page.text, "board-a"), false);
    // the "no user system" note belongs to AUTH_MODE=none only
    assert.doesNotMatch(page.text, /ยังไม่ได้เชื่อมระบบผู้ใช้/);
  });

  await step("a member cannot delete a board or a group", async () => {
    const board = await api(anon.base, "/api/boards/board-a", { method: "DELETE" });
    assert.equal(board.status, 403);
    assert.match(board.body.error, /owner/);
    const group = await api(anon.base, `/api/groups/${OPEN_GROUP}`, { method: "DELETE" });
    assert.equal(group.status, 403);
    assert.match(group.body.error, /owner/);
    // nothing was removed
    assert.deepEqual(await boardIds(anon.base), ["board-a"]);
    assert.equal((await api(anon.base, "/api/groups")).body.groups.length, 1);
  });

  await step("a member may still create, in a room they are in", async () => {
    assert.equal((await api(anon.base, "/api/boards", json("POST", { name: "ใหม่" }))).status, 201);
    const elsewhere = await api(anon.base, "/api/boards", json("POST", { name: "ที่อื่น", roomId: SECRET_ROOM }));
    assert.equal(elsewhere.status, 403);
  });

  /* -------------------------------- identity on: the owner is the one who deletes */

  await step("owner vs member: only the closed room's owner deletes", async () => {
    assert.equal((await api(anon.base, "/api/boards/board-ops", { method: "DELETE", headers: BOB })).status, 403);
    assert.equal((await api(anon.base, `/api/groups/${SECRET_GROUP}`, { method: "DELETE", headers: BOB })).status, 403);
    assert.equal((await api(anon.base, "/api/boards/board-ops", { method: "DELETE", headers: ALICE })).status, 200);
    assert.equal((await api(anon.base, `/api/groups/${SECRET_GROUP}`, { method: "DELETE", headers: ALICE })).status, 200);
    const ids = await boardIds(anon.base, ALICE);
    assert.ok(ids.includes("board-a") && ids.includes("board-secret"), ids.join(","));
    assert.equal(ids.includes("board-ops"), false);
  });

  await step("the page offers delete to the room's owner only", async () => {
    // alice is a member of the open room, owner of the closed one
    const openPage = await api(anon.base, "/", { headers: ALICE });
    assert.match(openPage.text, /ห้องเอ/);
    assert.equal(offersDelete(openPage.text, "board-a"), false);
    const ownedPage = await api(anon.base, `/?room=${SECRET_ROOM}`, { headers: ALICE });
    assert.equal(ownedPage.status, 200);
    assert.match(ownedPage.text, /แผนลับ/);
    assert.ok(offersDelete(ownedPage.text, "board-secret"));
    // bob owns nothing, so neither page offers him the button
    const bobPage = await api(anon.base, `/?room=${SECRET_ROOM}`, { headers: BOB });
    assert.match(bobPage.text, /แผนลับ/);
    assert.equal(offersDelete(bobPage.text, "board-secret"), false);
  });

  /* --------------------------------------------- AUTH_REQUIRED: content needs a user */

  const gatedDir = await mkdtemp(join(tmpdir(), "boards-access-gated-"));
  await seed(gatedDir);
  const gated = await startServer({ dataDir: gatedDir, env: { AUTH_MODE: "header", AUTH_REQUIRED: "1" } });
  process.stdout.write(`access tests — AUTH_REQUIRED=1, DATA_DIR=${gated.dataDir}\n`);

  await step("AUTH_REQUIRED: board content answers 401 to an anonymous visitor", async () => {
    for (const path of [
      "/",
      "/b/board-a",
      "/new",
      "/scenes/board-a.excalidraw",
      "/gallery/thumbs/board-a.png",
      "/gallery/scenes/board-a.excalidraw",
      "/gallery/manifest.json",
    ]) {
      const answer = await api(gated.base, path);
      assert.equal(answer.status, 401, path);
      assert.equal(answer.body.error, "authentication required", path);
    }
    assert.equal(await upgradeStatus(gated.port, "board-a"), 401);
  });

  await step("AUTH_REQUIRED: the health check and /api/me stay open", async () => {
    assert.equal((await api(gated.base, "/api/health")).status, 200);
    const me = await api(gated.base, "/api/me");
    assert.equal(me.status, 200);
    assert.equal(me.body.anonymous, true);
  });

  await step("AUTH_REQUIRED: a signed-in user reads the boards they may see", async () => {
    assert.equal((await api(gated.base, "/", { headers: ALICE })).status, 200);
    assert.equal((await api(gated.base, "/b/board-secret", { headers: ALICE })).status, 200);
    assert.equal((await api(gated.base, "/scenes/board-a.excalidraw", { headers: ALICE })).status, 200);
    assert.equal((await api(gated.base, "/gallery/thumbs/board-a.png", { headers: ALICE })).status, 200);
    // the room filter still applies behind the gate
    assert.equal((await api(gated.base, "/scenes/board-nope.excalidraw", { headers: ALICE })).status, 404);
  });

  /* ------------------------------------------------------ ALLOWED_ORIGINS */

  const corsDir = await mkdtemp(join(tmpdir(), "boards-access-cors-"));
  await seed(corsDir);
  const cors = await startServer({
    dataDir: corsDir,
    env: { AUTH_MODE: "header", ALLOWED_ORIGINS: "https://boards.example.com" },
  });
  process.stdout.write(`access tests — ALLOWED_ORIGINS, DATA_DIR=${cors.dataDir}\n`);

  await step("ALLOWED_ORIGINS: the named site may write, another may not", async () => {
    const allowed = await api(
      cors.base,
      "/api/boards",
      json("POST", { name: "จากเว็บหลัก" }, { origin: "https://boards.example.com" }),
    );
    assert.equal(allowed.status, 201);
    const evil = await api(cors.base, "/api/boards", json("POST", { name: "จากเว็บอื่น" }, EVIL));
    assert.equal(evil.status, 403);
    // the named origin may open the websocket too
    assert.equal(await upgradeStatus(cors.port, "board-a", { origin: "https://boards.example.com" }), 101);
    assert.equal(await upgradeStatus(cors.port, "board-a", EVIL), 403);
    // a page of this very server keeps working
    assert.equal((await api(cors.base, "/api/boards", json("POST", { name: "ในเว็บ" }, localOrigin(cors)))).status, 201);
  });
} finally {
  for (const cleanup of cleanups.reverse()) await cleanup();
}

/* --------------------------------------------------------------------- report */

if (failures.length) {
  process.stdout.write(`\n${failures.length} failed, ${passed} passed\n`);
  for (const { name, error } of failures) {
    process.stdout.write(`\n✗ ${name}\n${error?.stack || error}\n`);
  }
  process.exit(1);
}
process.stdout.write(`\n${passed} passed\n`);
