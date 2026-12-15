#!/usr/bin/env node
/**
 * scripts/test-live-sync.mjs — the five data-loss paths of live sync.
 *
 *   node scripts/test-live-sync.mjs
 *
 * Boots app/server.mjs on a random port with a throwaway DATA_DIR and drives
 * two or three websocket clients. Each step reproduces one way a board used to
 * lose data: concurrent edits to different elements, a stale full PUT, a peer
 * frame sent before a restore, a save after a delete, and a non-durable write.
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import WebSocket from "../app/node_modules/ws/index.js";

const SERVER_ENV = { ...process.env };
for (const key of ["AUTH_MODE", "AUTH_REQUIRED", "AUTH_HEADER_ID", "ALLOWED_ORIGINS"]) {
  delete SERVER_ENV[key];
}

const HERE = resolve(fileURLToPath(import.meta.url), "..");
const ROOT = resolve(HERE, "..");
const SERVER = join(ROOT, "app", "server.mjs");
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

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

const el = (id, version, x = 0) => ({
  id,
  type: "rectangle",
  x,
  y: 0,
  width: 40,
  height: 30,
  version,
  versionNonce: version,
  isDeleted: false,
});
const scene = (elements, appState = { theme: "dark" }) => ({
  type: "excalidraw",
  version: 2,
  elements,
  appState,
  files: {},
});
const idsOf = (elements) => elements.map((item) => item.id);
const byId = (elements) => new Map(elements.map((item) => [item.id, item]));

async function waitServer(base) {
  for (let i = 0; i < 100; i += 1) {
    try {
      if ((await fetch(`${base}/api/boards`)).ok) return;
    } catch {
      /* not up yet */
    }
    await sleep(100);
  }
  throw new Error("server did not start");
}

async function api(base, path, init) {
  const res = await fetch(`${base}${path}`, init);
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: res.status, body, text };
}

const json = (method, body) => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

async function createBoard(base, name) {
  const res = await api(base, "/api/boards", json("POST", { name }));
  assert.ok(res.status === 200 || res.status === 201, res.text);
  return res.body.id;
}

async function putScene(base, id, body) {
  return api(base, `/api/boards/${id}`, json("PUT", body));
}

async function getScene(base, id) {
  const res = await api(base, `/api/boards/${id}`);
  assert.equal(res.status, 200, res.text);
  return res.body;
}

function connect(base, id) {
  const ws = new WebSocket(`${base.replace(/^http/, "ws")}/ws/board/${id}?name=probe`);
  const messages = [];
  ws.on("message", (raw) => {
    try {
      messages.push(JSON.parse(raw.toString()));
    } catch {
      /* ignore */
    }
  });
  return { ws, messages, open: new Promise((ok, no) => (ws.once("open", ok), ws.once("error", no))) };
}

async function waitMessage(client, type, timeout = 4000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const hit = client.messages.find((message) => message.type === type);
    if (hit) return hit;
    await sleep(25);
  }
  throw new Error(`no ${type} message (saw ${client.messages.map((m) => m.type).join(", ") || "none"})`);
}

async function waitScene(base, id, predicate, timeout = 6000) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeout) {
    try {
      last = await getScene(base, id);
      if (predicate(last)) return last;
    } catch {
      /* mid-write */
    }
    await sleep(60);
  }
  throw new Error(`scene never matched: ${last ? JSON.stringify(last.elements.map((e) => [e.id, e.version])) : "none"}`);
}

const sleepPreload = `const fs = require("node:fs");
const { syncBuiltinESMExports } = require("node:module");
const log = process.env.SYNC_LOG;
const original = fs.promises.open;
fs.promises.open = async function trackedOpen(path, flags, ...rest) {
  const handle = await original.call(this, path, flags, ...rest);
  const sync = handle.sync.bind(handle);
  handle.sync = async function trackedSync() {
    if (log) fs.appendFileSync(log, String(path) + "\\n");
    return sync();
  };
  return handle;
};
syncBuiltinESMExports();
`;

/* --------------------------------------------------------------------- main */

const root = await mkdtemp(join(tmpdir(), "live-sync-"));
const dataDir = join(root, "scenes");
const syncLog = join(root, "synced.log");
const preload = join(root, "track-sync.cjs");
await mkdir(dataDir, { recursive: true });
await writeFile(preload, sleepPreload);

const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, [SERVER], {
  cwd: ROOT,
  stdio: "ignore",
  env: {
    ...SERVER_ENV,
    PORT: String(port),
    DATA_DIR: dataDir,
    GALLERY_DIR: join(root, "site"),
    APP_DIR: join(ROOT, "app", "dist"),
    HISTORY_EVERY: "1",
    NODE_OPTIONS: `--require ${preload}`,
    SYNC_LOG: syncLog,
    AUTH_MODE: "none",
  },
});

try {
  await waitServer(base);

  await step("concurrent edits to different elements both survive", async () => {
    const id = await createBoard(base, "concurrent");
    const seeded = await putScene(base, id, scene([el("a", 1), el("b", 1)], { theme: "dark" }));
    assert.equal(seeded.status, 200, seeded.text);
    const one = connect(base, id);
    const two = connect(base, id);
    await Promise.all([one.open, two.open]);
    await Promise.all([waitMessage(one, "welcome"), waitMessage(two, "welcome")]);

    // each tab edited one shape and still carries the other shape at version 1
    one.ws.send(JSON.stringify({ type: "update", scene: scene([el("a", 2), el("b", 1)], { theme: "light" }) }));
    two.ws.send(JSON.stringify({ type: "update", scene: scene([el("a", 1), el("b", 2)], { theme: "light" }) }));

    const merged = await waitScene(base, id, (board) => {
      const current = byId(board.elements);
      return current.get("a")?.version === 2 && current.get("b")?.version === 2;
    });
    assert.deepEqual(idsOf(merged.elements).sort(), ["a", "b"]);
    assert.equal(merged.appState.theme, "dark", "a peer's save repainted the board theme");
    // each side was told about the element it lacked, not only the sender
    await waitMessage(one, "update");
    await waitMessage(two, "update");
    one.ws.close();
    two.ws.close();
  });

  await step("a stale full PUT cannot revert a newer element", async () => {
    const id = await createBoard(base, "stale-put");
    await putScene(base, id, scene([el("a", 5), el("b", 1)]));
    const tab = connect(base, id);
    await tab.open;
    await waitMessage(tab, "welcome");
    tab.ws.send(JSON.stringify({ type: "update", saveId: 1, scene: scene([el("a", 7), el("b", 1)]) }));
    await waitMessage(tab, "saved");
    const stale = await putScene(base, id, scene([el("a", 6), el("b", 1)]));
    assert.equal(stale.status, 200, stale.text);
    assert.equal(byId(stale.body.scene.elements).get("a").version, 7, "the PUT response kept the older element");
    const board = await getScene(base, id);
    assert.equal(byId(board.elements).get("a").version, 7, "the older PUT won");

    // a deletion is a tombstone with a newer version, not a missing element
    tab.ws.send(
      JSON.stringify({ type: "update", saveId: 2, scene: scene([el("a", 8, 0), el("b", 1)]) }),
    );
    tab.ws.send(
      JSON.stringify({ type: "update", saveId: 3, scene: scene([{ ...el("a", 9), isDeleted: true }, el("b", 1)]) }),
    );
    const dead = await waitScene(base, id, (value) => byId(value.elements).get("a")?.isDeleted === true);
    const afterStale = await putScene(base, id, scene([el("a", 7), el("b", 1)]));
    assert.equal(afterStale.status, 200, afterStale.text);
    assert.equal(byId((await getScene(base, id)).elements).get("a").isDeleted, true, "a stale PUT resurrected the deleted element");
    tab.ws.close();
  });

  await step("a peer frame sent before a restore cannot clobber it", async () => {
    const id = await createBoard(base, "restore-race");
    await putScene(base, id, scene([el("a", 1), el("b", 1)], { theme: "dark" }));
    const name = "2026-12-09T10-00-00-000Z.excalidraw.gz";
    const target = scene([el("a", 40), el("b", 40)], { theme: "light" });
    await mkdir(join(dataDir, id, "history", "changes"), { recursive: true });
    await writeFile(join(dataDir, id, "history", "changes", name), gzipSync(Buffer.from(JSON.stringify(target))));

    const tab = connect(base, id);
    await tab.open;
    await waitMessage(tab, "welcome");
    const restored = await api(base, `/api/boards/${id}/history/restore`, json("POST", { tier: "changes", name }));
    assert.equal(restored.status, 200, restored.text);

    // epoch 0, version 50: sent before the restore and arriving after it
    tab.ws.send(JSON.stringify({ type: "update", epoch: 0, scene: scene([el("a", 50), el("b", 50)]) }));
    const board = await waitScene(base, id, (value) => byId(value.elements).get("a")?.version === 40);
    await sleep(500); // give the stale frame time to be (wrongly) written
    assert.equal(byId((await getScene(base, id)).elements).get("a").version, 40, "the stale frame won");
    assert.equal(board.appState.theme, "dark", "the restore repainted the board theme");
    tab.ws.close();
  });

  await step("a save after a delete cannot resurrect the board", async () => {
    const id = await createBoard(base, "deleted");
    await putScene(base, id, scene([el("a", 1)]));
    const tab = connect(base, id);
    await tab.open;
    await waitMessage(tab, "welcome");
    const removed = await api(base, `/api/boards/${id}`, { method: "DELETE" });
    assert.equal(removed.status, 200, removed.text);
    await waitMessage(tab, "deleted");

    const late = await putScene(base, id, scene([el("a", 2)]));
    assert.ok(late.status === 404 || late.status === 410, `late PUT answered ${late.status}`);
    await sleep(200);
    assert.equal((await api(base, `/api/boards/${id}`)).status, 404, "the late PUT recreated the board");
    await assert.rejects(readdir(join(dataDir, id)), /ENOENT/, "the deleted board's folder came back");
    tab.ws.close();
  });

  await step("a save fsyncs its temp file before the rename", async () => {
    const id = await createBoard(base, "durable");
    const saved = await putScene(base, id, scene([el("a", 1)]));
    assert.equal(saved.status, 200, saved.text);
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      const lines = await import("node:fs/promises").then((fs) => fs.readFile(syncLog, "utf8").catch(() => ""));
      if (lines.split("\n").some((line) => line.includes(`${id}/scene.excalidraw.tmp-`))) return;
      await sleep(50);
    }
    throw new Error("no fsync of the scene temp file before rename");
  });
} finally {
  server.kill("SIGTERM");
  await new Promise((ok) => {
    server.once("exit", ok);
    setTimeout(ok, 3000);
  });
  await rm(root, { recursive: true, force: true });
}

process.stdout.write(`\n${passed} passed, ${failures.length} failed\n`);
if (failures.length) {
  for (const failure of failures) process.stdout.write(`\n${failure.name}\n${failure.error?.stack || failure.error}\n`);
  process.exit(1);
}
