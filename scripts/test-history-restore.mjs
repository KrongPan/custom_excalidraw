#!/usr/bin/env node
/**
 * scripts/test-history-restore.mjs — POST /api/boards/:id/history/restore.
 *
 * Proves, against a throwaway DATA_DIR (never gallery/scenes):
 *   -> restoring a changes snapshot rewrites the board with it and returns it
 *   -> the scene the restore replaced is snapshotted into changes first, so the
 *      restore can be undone even when the every-30-saves counter is not due
 *   -> restoring that pre-restore snapshot gives the old board back
 *   -> a daily snapshot restores the same way
 *   -> a restore keeps the theme the board is in now: a snapshot taken in the
 *      other theme never flips it, and a board with no theme does not invent one
 *   -> bad tiers, bad names, a name that walks the tree and broken JSON are 400
 *   -> a well-formed name that is not on disk is 404 (and never leaks a scene)
 *   -> a save still sitting in a socket's debounce is written before the
 *      restore, so it cannot clobber it a moment later
 *   -> every other websocket client of the board receives the restored scene
 *
 * Node built-ins plus the ws package the server already uses.
 *
 *   node scripts/test-history-restore.mjs
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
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

const CHANGE_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}-[0-9]{2}-[0-9]{2}-[0-9]{3}Z(?:-[0-9]+)?\.excalidraw\.gz$/;
const DAY_MS = 86_400_000;
const TZ = process.env.TZ || "Asia/Bangkok";

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

/* ------------------------------------------------------------------- harness */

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

function listen(server) {
  return new Promise((ok, no) => {
    server.once("error", no);
    server.listen(0, "127.0.0.1", () => ok(server.address().port));
  });
}

function portOpen(port) {
  return new Promise((ok) => {
    const socket = connect({ port, host: "127.0.0.1" });
    const done = (open) => {
      socket.destroy();
      ok(open);
    };
    socket.setTimeout(400, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

async function portFree(port) {
  if (await portOpen(port)) return false;
  const probe = createServer();
  try {
    await new Promise((ok, no) => {
      probe.once("error", no);
      probe.listen(port, "0.0.0.0", ok);
    });
    await new Promise((ok) => probe.close(ok));
    return true;
  } catch {
    return false;
  }
}

async function freePort() {
  for (const port of [5821, 5822]) {
    if (await portFree(port)) return port;
  }
  const probe = createServer();
  const port = await listen(probe);
  await new Promise((ok) => probe.close(ok));
  return port;
}

/** Spawn app/server.mjs against `dataDir`, wait for /api/health, return a handle. */
async function startServer(dataDir, extraEnv = {}) {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const logs = [];
  const proc = spawn(process.execPath, [SERVER], {
    cwd: ROOT,
    env: {
      ...SERVER_ENV,
      PORT: String(port),
      DATA_DIR: dataDir,
      APP_DIR: join(dataDir, "app"),
      GALLERY_DIR: join(dataDir, "gallery"),
      AUTH_MODE: "none",
      ...extraEnv,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  proc.stdout.on("data", (chunk) => logs.push(chunk.toString()));
  proc.stderr.on("data", (chunk) => logs.push(chunk.toString()));

  const stop = async () => {
    if (proc.exitCode !== null) return;
    proc.kill("SIGTERM");
    await Promise.race([new Promise((ok) => proc.once("exit", ok)), sleep(2000)]);
    if (proc.exitCode === null) proc.kill("SIGKILL");
  };

  for (let i = 0; i < 80; i += 1) {
    try {
      if ((await fetch(`${base}/api/health`)).ok) {
        const own = `boards server on :${port}`;
        for (let j = 0; j < 120 && !logs.join("").includes(own); j += 1) {
          if (proc.exitCode !== null) break;
          await sleep(25);
        }
        if (!logs.join("").includes(own)) {
          await stop();
          throw new Error(`port ${port} is held by another server:\n${logs.join("")}`);
        }
        return { base, port, proc, logs, stop, text: () => logs.join("") };
      }
    } catch {
      /* not listening yet */
    }
    await sleep(100);
  }
  await stop();
  throw new Error(`server did not start:\n${logs.join("")}`);
}

async function api(base, path, init) {
  const res = await fetch(base + path, init);
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: res.status, headers: res.headers, body, text };
}

const jsonInit = (method, value) => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(value),
});

/* -------------------------------------------------------------- scene + disk */

const sceneWith = (elements) => ({
  type: "excalidraw",
  version: 2,
  source: "history-restore-test",
  elements,
  appState: {},
  files: {},
});

const rect = (id, version) => ({
  id,
  type: "rectangle",
  version,
  versionNonce: version,
  x: 0,
  y: 0,
  width: 10,
  height: 10,
});

const ellipse = (id, version) => ({ ...rect(id, version), type: "ellipse" });

const stampOf = (ms) => new Date(ms).toISOString().replace(/[:.]/g, "-");

const dayFormat = new Intl.DateTimeFormat("en-CA", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  timeZone: TZ,
});

const historyDir = (dataDir, id) => join(dataDir, id, "history");
const changesDir = (dataDir, id) => join(historyDir(dataDir, id), "changes");
const dailyDir = (dataDir, id) => join(historyDir(dataDir, id), "daily");

const idsOf = (scene) => (scene?.elements || []).map((el) => el.id);

async function createBoard(base, name) {
  const res = await api(base, "/api/boards", jsonInit("POST", { name }));
  assert.equal(res.status, 201, `create ${name}: ${res.text}`);
  assert.ok(res.body?.id, `create ${name}: no id in ${res.text}`);
  return res.body.id;
}

async function saveScene(base, id, scene) {
  const res = await api(base, `/api/boards/${id}`, jsonInit("PUT", scene));
  assert.equal(res.status, 200, `save ${id}: ${res.text}`);
}

async function getScene(base, id) {
  const res = await api(base, `/api/boards/${id}`);
  assert.equal(res.status, 200, `get ${id}: ${res.text}`);
  return res.body;
}

/** Drop a gzip snapshot straight into a tier, the way the server stores them. */
async function putSnapshot(dir, name, scene) {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, name), gzipSync(Buffer.from(JSON.stringify(scene))));
}

async function listHistory(base, id) {
  const res = await api(base, `/api/boards/${id}/history`);
  assert.equal(res.status, 200, res.text);
  return res.body;
}

async function readSnapshot(base, id, tier, name) {
  const res = await api(base, `/api/boards/${id}/history/${tier}/${encodeURIComponent(name)}`);
  assert.equal(res.status, 200, res.text);
  return res.body;
}

async function restore(base, id, body) {
  return api(base, `/api/boards/${id}/history/restore`, jsonInit("POST", body));
}

/** Wait for the first ws message of `type` (the room is chatty with presence). */
async function waitForMessage(ws, messages, type, timeout = 3000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const hit = messages.find((message) => message.type === type);
    if (hit) return hit;
    await sleep(25);
  }
  throw new Error(`no ${type} message within ${timeout}ms (saw ${messages.map((m) => m.type).join(", ") || "none"})`);
}

function connectBoard(base, id) {
  const url = `${base.replace(/^http/, "ws")}/ws/board/${id}?name=probe`;
  const ws = new WebSocket(url);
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

/* -------------------------------------------------------------------- fixtures */

const BEFORE = sceneWith([rect("before-a", 1), rect("before-b", 1), ellipse("before-c", 1)]);
const CHANGES_OLD = sceneWith([rect("old-a", 2), rect("old-b", 2), ellipse("old-c", 2), rect("old-d", 2)]);
const DAILY_OLD = sceneWith([rect("day-a", 3), rect("day-b", 3), ellipse("day-c", 3)]);

const changeName = `${stampOf(Date.now() - 60_000)}.excalidraw.gz`;
const dailyName = `${dayFormat.format(new Date(Date.now() - DAY_MS))}.excalidraw.gz`;

/**
 * A board holding BEFORE on disk plus one snapshot in each tier. `keepOut` is
 * left out of the seeded snapshots so every test can restore something that
 * differs from what the board shows.
 */
async function seedBoard(base, dataDir, name) {
  const id = await createBoard(base, name);
  await saveScene(base, id, BEFORE);
  await putSnapshot(changesDir(dataDir, id), changeName, CHANGES_OLD);
  await putSnapshot(dailyDir(dataDir, id), dailyName, DAILY_OLD);
  await sleep(25); // mtimes must be older than the snapshot a restore writes
  return id;
}

/* -------------------------------------------------------------------- main */

const root = await mkdtemp(join(tmpdir(), "boards-restore-test-"));
const dataDir = join(root, "data");
await mkdir(dataDir, { recursive: true });

const a = await startServer(dataDir);

await step("restore rewrites the board with the chosen changes snapshot", async () => {
  const id = await seedBoard(a.base, dataDir, "changes");
  const res = await restore(a.base, id, { tier: "changes", name: changeName });
  assert.equal(res.status, 200, res.text);
  assert.deepEqual(idsOf(res.body), idsOf(CHANGES_OLD));
  assert.deepEqual(await getScene(a.base, id), CHANGES_OLD);
  assert.match(a.text(), new RegExp(`history restore ${id} changes`));
});

await step("restoring an old snapshot keeps the theme the board is in now", async () => {
  // the theme is the reader's choice, not part of the drawing: a snapshot taken
  // in the other theme must not flip the board back when it is restored
  const id = await createBoard(a.base, "keeps-theme");
  await saveScene(a.base, id, { ...BEFORE, appState: { theme: "dark" } });
  const lightShot = `${stampOf(Date.now() - 90_000)}.excalidraw.gz`;
  await putSnapshot(changesDir(dataDir, id), lightShot, { ...CHANGES_OLD, appState: { theme: "light" } });
  await sleep(25);

  const res = await restore(a.base, id, { tier: "changes", name: lightShot });
  assert.equal(res.status, 200, res.text);
  assert.deepEqual(idsOf(res.body), idsOf(CHANGES_OLD), "elements still come from the snapshot");
  assert.equal(res.body.appState.theme, "dark", "the response keeps the board's theme");
  assert.equal((await getScene(a.base, id)).appState.theme, "dark", "the board stays dark");

  // and the other way round: a dark snapshot does not darken a light board
  const light = await createBoard(a.base, "stays-light");
  await saveScene(a.base, light, { ...BEFORE, appState: { theme: "light" } });
  const darkShot = `${stampOf(Date.now() - 80_000)}.excalidraw.gz`;
  await putSnapshot(changesDir(dataDir, light), darkShot, { ...CHANGES_OLD, appState: { theme: "dark" } });
  await sleep(25);
  assert.equal((await restore(a.base, light, { tier: "changes", name: darkShot })).status, 200);
  assert.equal((await getScene(a.base, light)).appState.theme, "light", "a light board stays light");

  // a board that never chose a theme does not inherit the snapshot's
  const blank = await createBoard(a.base, "no-theme-yet");
  await saveScene(a.base, blank, BEFORE);
  const themedShot = `${stampOf(Date.now() - 70_000)}.excalidraw.gz`;
  await putSnapshot(changesDir(dataDir, blank), themedShot, { ...CHANGES_OLD, appState: { theme: "dark" } });
  await sleep(25);
  assert.equal((await restore(a.base, blank, { tier: "changes", name: themedShot })).status, 200);
  assert.equal((await getScene(a.base, blank)).appState.theme, undefined, "no theme is invented");
});

await step("the replaced scene is kept in changes, so the restore can be undone", async () => {
  const id = await seedBoard(a.base, dataDir, "undoable");
  assert.equal((await restore(a.base, id, { tier: "changes", name: changeName })).status, 200);

  const list = await listHistory(a.base, id);
  const contents = await Promise.all(
    list.changes.map((entry) => readSnapshot(a.base, id, "changes", entry.name)),
  );
  const index = contents.findIndex((scene) => JSON.stringify(scene) === JSON.stringify(BEFORE));
  assert.ok(index >= 0, `the pre-restore scene is missing from changes (${list.changes.length} entries)`);
  assert.equal(
    list.changes[0].name,
    (await listHistory(a.base, id)).changes[0].name,
    "history must be stable between two reads",
  );
  // newest first: the snapshot written by the restore leads the list
  assert.equal(index, 0, `pre-restore snapshot is at ${index}, not the top of the list`);

  const back = await restore(a.base, id, { tier: "changes", name: list.changes[0].name });
  assert.equal(back.status, 200, back.text);
  assert.deepEqual(await getScene(a.base, id), BEFORE);
});

await step("a daily snapshot restores the same way", async () => {
  const id = await seedBoard(a.base, dataDir, "daily");
  const res = await restore(a.base, id, { tier: "daily", name: dailyName });
  assert.equal(res.status, 200, res.text);
  assert.deepEqual(idsOf(res.body), idsOf(DAILY_OLD));
  assert.deepEqual(await getScene(a.base, id), DAILY_OLD);
  const list = await listHistory(a.base, id);
  assert.ok(list.daily.some((entry) => entry.name === dailyName), "the restored daily snapshot disappeared");
  const newest = await readSnapshot(a.base, id, "changes", list.changes[0].name);
  assert.deepEqual(newest, BEFORE, "the pre-restore scene was not kept");
});

await step("bad tier, bad name, traversal and broken JSON are 400", async () => {
  const id = await seedBoard(a.base, dataDir, "invalid");
  const cases = [
    { tier: "scenes", name: changeName },
    { tier: "CHANGES", name: changeName },
    { name: changeName },
    { tier: "changes" },
    { tier: "changes", name: "../meta.json" },
    { tier: "changes", name: "../../scene.excalidraw" },
    { tier: "changes", name: "not-a-stamp.excalidraw.gz" },
    { tier: "daily", name: "2000-1-1.excalidraw.gz" },
    { tier: "daily", name: `${changeName}` },
    { tier: "changes", name: 42 },
  ];
  for (const body of cases) {
    const res = await restore(a.base, id, body);
    assert.equal(res.status, 400, `${JSON.stringify(body)} -> ${res.status} ${res.text}`);
    assert.equal(res.body?.elements, undefined, `${JSON.stringify(body)} leaked a scene`);
  }
  const broken = await api(a.base, `/api/boards/${id}/history/restore`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{not json",
  });
  assert.equal(broken.status, 400, broken.text);
  // the board is untouched by every refused request
  assert.deepEqual(await getScene(a.base, id), BEFORE);
});

await step("a valid name that is not on disk is 404 and leaks nothing", async () => {
  const id = await seedBoard(a.base, dataDir, "missing");
  for (const body of [
    { tier: "changes", name: "2001-01-01T00-00-00-000Z.excalidraw.gz" },
    { tier: "daily", name: "2001-01-01.excalidraw.gz" },
  ]) {
    const res = await restore(a.base, id, body);
    assert.equal(res.status, 404, `${body.tier}/${body.name} -> ${res.status} ${res.text}`);
    assert.doesNotMatch(res.text, /"elements"/);
  }
  const unknownBoard = await restore(a.base, "no-such-board", { tier: "changes", name: changeName });
  assert.equal(unknownBoard.status, 404, unknownBoard.text);
  const wrongMethod = await api(a.base, `/api/boards/${id}/history/restore`);
  assert.equal(wrongMethod.status, 405, wrongMethod.text);
});

await step("every other websocket client receives the restored scene", async () => {
  const id = await seedBoard(a.base, dataDir, "broadcast");
  const target = sceneWith([rect("ws-a", 9), ellipse("ws-b", 9)]);
  const name = `${stampOf(Date.now() - 120_000)}.excalidraw.gz`;
  await putSnapshot(changesDir(dataDir, id), name, target);

  const client = connectBoard(a.base, id);
  try {
    await client.open;
    await waitForMessage(client.ws, client.messages, "welcome");
    const res = await restore(a.base, id, { tier: "changes", name });
    assert.equal(res.status, 200, res.text);
    const update = await waitForMessage(client.ws, client.messages, "update");
    assert.deepEqual(idsOf(update.scene), idsOf(target));
    assert.deepEqual(idsOf(update.scene), idsOf(res.body));
  } finally {
    client.ws.close();
  }
});

await step("a save still in a socket's debounce is written before the restore", async () => {
  const id = await seedBoard(a.base, dataDir, "racesave");
  const target = sceneWith([rect("race-target", 11)]);
  const name = `${stampOf(Date.now() - 180_000)}.excalidraw.gz`;
  await putSnapshot(changesDir(dataDir, id), name, target);

  const client = connectBoard(a.base, id);
  try {
    await client.open;
    await waitForMessage(client.ws, client.messages, "welcome");
    const queued = sceneWith([rect("race-queued", 11), ellipse("race-queued-b", 11)]);
    client.ws.send(JSON.stringify({ type: "update", scene: queued }));
    await sleep(200); // the server debounces 350ms: this write has not happened yet

    const res = await restore(a.base, id, { tier: "changes", name });
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(await getScene(a.base, id), target, "the queued save clobbered the restore");

    const list = await listHistory(a.base, id);
    const contents = await Promise.all(
      list.changes.map((entry) => readSnapshot(a.base, id, "changes", entry.name)),
    );
    // Saves merge element-by-element, so the snapshot written before a restore
    // is the union of the debounced save and the board it landed on, not the
    // sender's whole scene. What matters is that no element was lost.
    const queuedIds = idsOf(queued);
    const beforeIds = idsOf(BEFORE);
    assert.ok(
      contents.some((scene) => {
        const ids = new Set(idsOf(scene));
        return queuedIds.every((elementId) => ids.has(elementId)) && beforeIds.every((elementId) => ids.has(elementId));
      }),
      "the pre-restore scene did not keep both the queued save and the board it landed on",
    );
  } finally {
    client.ws.close();
  }
});

await a.stop();

process.stdout.write(`\n${passed} passed, ${failures.length} failed\n`);
if (failures.length) {
  for (const failure of failures) process.stdout.write(`\n${failure.name}\n${failure.error?.stack || failure.error}\n`);
  process.exit(1);
}
