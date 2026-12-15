#!/usr/bin/env node
/**
 * scripts/test-history.mjs — the two-tier board history.
 *
 * Proves, against a throwaway DATA_DIR (never gallery/scenes):
 *   boot migration of 120 flat files over 5 days -> 5 daily + 50 changes
 *   -> 29 saves keep no change snapshot, the 30th keeps the replaced scene
 *   -> GET /history describes every/keep/days with newest-first entries
 *   -> GET /history/<tier>/<name> gunzips one snapshot
 *   -> traversal, unknown tiers and malformed names are rejected
 *   -> the save counter survives a server restart
 *   -> 1600 saves keep exactly 50 change snapshots
 *   -> a save that repeats the scene adds no snapshot (HISTORY_EVERY=1)
 *   -> the first save of a new day keeps the previous scene as daily
 *   -> 36 days of dailies prune to the newest 30
 *   -> HISTORY_KEEP=0 writes no history at all
 *   -> HISTORY_MIGRATE=0 leaves old flat files alone
 *   -> migration groups by the Bangkok day of the file mtime (23:30Z spans two
 *      local days), and identical bytes on two days still get two daily files
 *
 * Most steps run the server with TZ=UTC so a "day" is unambiguous; the last
 * step switches to TZ=Asia/Bangkok on purpose.
 *
 * Node built-ins only (fetch is global since Node 22).
 *
 *   node scripts/test-history.mjs
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync, gunzipSync } from "node:zlib";

const SERVER_ENV = { ...process.env };
for (const key of ["AUTH_MODE", "AUTH_REQUIRED", "AUTH_HEADER_ID", "ALLOWED_ORIGINS"]) {
  delete SERVER_ENV[key];
}

const HERE = resolve(fileURLToPath(import.meta.url), "..");
const ROOT = resolve(HERE, "..");
const SERVER = join(ROOT, "app", "server.mjs");

const CHANGE_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}-[0-9]{2}-[0-9]{2}-[0-9]{3}Z(?:-[0-9]+)?\.excalidraw\.gz$/;
const DAILY_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}\.excalidraw\.gz$/;
const DAY_MS = 86_400_000;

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
  // a wildcard listener still lets a 127.0.0.1 bind through on macOS, so ask
  // by connecting first and then by binding the same 0.0.0.0 the server uses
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
  for (const port of [5811, 5812]) {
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
        // boot logs are written before listen but arrive on the pipe later; the
        // line also proves this child owns the port, not a leftover server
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
  source: "history-test",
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

const pad = (n) => String(n).padStart(2, "0");
const dayKey = (ms) => new Date(ms).toISOString().slice(0, 10);
const daysAgoKey = (days) => dayKey(Date.now() - days * DAY_MS);
const stampOf = (ms) => new Date(ms).toISOString().replace(/[:.]/g, "-");

async function fileExists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

const historyDir = (dataDir, id) => join(dataDir, id, "history");
const changesDir = (dataDir, id) => join(historyDir(dataDir, id), "changes");
const dailyDir = (dataDir, id) => join(historyDir(dataDir, id), "daily");

async function namesIn(dir, pattern) {
  const names = await readdir(dir).catch(() => []);
  return names.filter((name) => pattern.test(name)).sort();
}

async function readGz(path) {
  return JSON.parse(gunzipSync(await readFile(path)).toString("utf8"));
}

async function counterOf(dataDir, id) {
  return (await readFile(join(historyDir(dataDir, id), ".counter"), "utf8")).trim();
}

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

/* -------------------------------------------------------------------- main */

const root = await mkdtemp(join(tmpdir(), "boards-history-test-"));
const dataDir = join(root, "data");
await mkdir(dataDir, { recursive: true });

/* A pre-upgrade board: 120 flat snapshots over five days, 24 per day. */
const OLD_BOARD = "old-board";
const oldEntries = [];
for (const ago of [1, 2, 3, 4, 5]) {
  const day = daysAgoKey(ago);
  for (let k = 0; k < 24; k += 1) {
    const index = oldEntries.length + 1;
    const ms = Date.parse(`${day}T${pad(8 + Math.floor(k / 2))}:${k % 2 ? "30" : "00"}:00.000Z`);
    const scene = sceneWith([rect(`f${index}`, index)]);
    const path = join(historyDir(dataDir, OLD_BOARD), `${stampOf(ms)}.excalidraw`);
    await mkdir(historyDir(dataDir, OLD_BOARD), { recursive: true });
    await writeFile(path, `${JSON.stringify(scene, null, 2)}\n`);
    await utimes(path, new Date(ms), new Date(ms));
    oldEntries.push({ ms, day, scene, path });
  }
}
await writeFile(join(dataDir, OLD_BOARD, "scene.excalidraw"), JSON.stringify(sceneWith([]), null, 1));

const newestByDay = new Map();
for (const entry of oldEntries) {
  const seen = newestByDay.get(entry.day);
  if (!seen || seen.ms < entry.ms) newestByDay.set(entry.day, entry);
}
const expectedDaily = new Map([...newestByDay].map(([day, entry]) => [day, entry.scene]));
const expectedChanges = oldEntries
  .filter((entry) => newestByDay.get(entry.day) !== entry)
  .sort((a, b) => b.ms - a.ms)
  .slice(0, 50)
  .map((entry) => `${stampOf(entry.ms)}.excalidraw.gz`);

let a = await startServer(dataDir, { TZ: "UTC" });
const ids = {};

await step("boot migration: 120 flat files -> 5 daily + 50 changes, old files gone", async () => {
  const daily = await namesIn(dailyDir(dataDir, OLD_BOARD), DAILY_RE);
  assert.deepEqual(
    daily,
    [...expectedDaily.keys()].sort().map((day) => `${day}.excalidraw.gz`),
  );
  for (const [day, scene] of expectedDaily) {
    assert.deepEqual(await readGz(join(dailyDir(dataDir, OLD_BOARD), `${day}.excalidraw.gz`)), scene);
  }

  const changes = await namesIn(changesDir(dataDir, OLD_BOARD), CHANGE_RE);
  assert.deepEqual(changes, expectedChanges.sort());

  const flat = (await readdir(historyDir(dataDir, OLD_BOARD))).filter((name) => name.endsWith(".excalidraw"));
  assert.deepEqual(flat, [], "flat snapshots left behind");

  const text = a.text();
  assert.match(
    text,
    /history migrate old-board: 120 old -> 5 daily \+ 50 changes \(65 removed\), [\d.]+ (?:B|KB|MB) -> [\d.]+ (?:B|KB|MB)/,
  );
  assert.match(text, /history migrate: 1 board\(s\), [\d.]+ (?:B|KB|MB) -> [\d.]+ (?:B|KB|MB)/);
});

await step("29 saves keep no change snapshot; the 30th keeps the replaced scene", async () => {
  ids.every = await createBoard(a.base, "every");
  for (let version = 1; version <= 29; version += 1) {
    await saveScene(a.base, ids.every, sceneWith([rect("a", version)]));
  }
  assert.deepEqual(await namesIn(changesDir(dataDir, ids.every), CHANGE_RE), []);
  assert.equal(await counterOf(dataDir, ids.every), "29");

  await saveScene(a.base, ids.every, sceneWith([rect("a", 30)]));
  const names = await namesIn(changesDir(dataDir, ids.every), CHANGE_RE);
  assert.equal(names.length, 1, names.join(", "));
  assert.deepEqual(await readGz(join(changesDir(dataDir, ids.every), names[0])), sceneWith([rect("a", 29)]));
  assert.equal(await counterOf(dataDir, ids.every), "30");
});

await step("GET /history describes both tiers newest-first with byte counts", async () => {
  const res = await api(a.base, `/api/boards/${ids.every}/history`);
  assert.equal(res.status, 200);
  assert.equal(res.body.id, ids.every);
  assert.equal(res.body.every, 30);
  assert.equal(res.body.keep, 50);
  assert.equal(res.body.days, 30);
  assert.equal(res.body.changes.length, 1);
  assert.deepEqual(res.body.daily, []);

  const entry = res.body.changes[0];
  assert.match(entry.name, CHANGE_RE);
  assert.equal(entry.bytes, (await stat(join(changesDir(dataDir, ids.every), entry.name))).size);
  assert.match(entry.savedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
});

await step("GET /history/changes/<name> gunzips one snapshot back to JSON", async () => {
  const [name] = await namesIn(changesDir(dataDir, ids.every), CHANGE_RE);
  const res = await api(a.base, `/api/boards/${ids.every}/history/changes/${name}`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") || "", /application\/json/);
  assert.deepEqual(res.body, sceneWith([rect("a", 29)]));
});

await step("traversal, unknown tiers and malformed names are rejected", async () => {
  const cases = [
    // decodeURIComponent turns these into a name with slashes -> no route match
    [`/api/boards/${ids.every}/history/changes/..%2F..%2Fmeta.json`, 404],
    [`/api/boards/${ids.every}/history/daily/..%2f..%2fscene.excalidraw.gz`, 404],
    [`/api/boards/${ids.every}/history/changes/%2e%2e%2fmeta.json`, 404],
    // wrong tier, wrong name shape, and a valid name that is not on disk
    [`/api/boards/${ids.every}/history/scenes/x.excalidraw.gz`, 404],
    [`/api/boards/${ids.every}/history/changes/${encodeURIComponent("not-a-stamp")}.excalidraw.gz`, 400],
    [`/api/boards/${ids.every}/history/daily/2000-01-01.excalidraw`, 400],
    [`/api/boards/${ids.every}/history/changes/2000-01-01T00-00-00-000Z.excalidraw.gz`, 404],
  ];
  for (const [path, status] of cases) {
    const res = await api(a.base, path);
    assert.equal(res.status, status, `${path} -> ${res.status}`);
    assert.doesNotMatch(res.text, /"elements"/, `${path} leaked a scene`);
  }
});

await step("the save counter and both tiers survive a server restart", async () => {
  const id = await createBoard(a.base, "restart");
  for (let version = 1; version <= 10; version += 1) {
    await saveScene(a.base, id, sceneWith([rect("r", version)]));
  }
  assert.equal(await counterOf(dataDir, id), "10");
  const dailyBefore = await namesIn(dailyDir(dataDir, OLD_BOARD), DAILY_RE);
  const changesBefore = await namesIn(changesDir(dataDir, OLD_BOARD), CHANGE_RE);

  await a.stop();
  a = await startServer(dataDir, { TZ: "UTC" });
  // the fixture is already migrated: a second boot must not migrate again
  assert.doesNotMatch(a.text(), /history migrate/);
  assert.deepEqual(await namesIn(dailyDir(dataDir, OLD_BOARD), DAILY_RE), dailyBefore);
  assert.deepEqual(await namesIn(changesDir(dataDir, OLD_BOARD), CHANGE_RE), changesBefore);

  for (let version = 11; version <= 29; version += 1) {
    await saveScene(a.base, id, sceneWith([rect("r", version)]));
  }
  assert.equal(await counterOf(dataDir, id), "29");
  assert.deepEqual(await namesIn(changesDir(dataDir, id), CHANGE_RE), []);

  await saveScene(a.base, id, sceneWith([rect("r", 30)]));
  const names = await namesIn(changesDir(dataDir, id), CHANGE_RE);
  assert.equal(names.length, 1);
  assert.deepEqual(await readGz(join(changesDir(dataDir, id), names[0])), sceneWith([rect("r", 29)]));
});

await step("1600 saves keep exactly the newest 50 change snapshots", async () => {
  const id = await createBoard(a.base, "many");
  const started = Date.now();
  for (let version = 1; version <= 1600; version += 1) {
    await saveScene(a.base, id, sceneWith([rect("m", version)]));
  }
  const elapsed = ((Date.now() - started) / 1000).toFixed(1);
  const names = await namesIn(changesDir(dataDir, id), CHANGE_RE);
  assert.equal(names.length, 50, `${names.length} files after 1600 saves in ${elapsed}s`);
  assert.equal(await counterOf(dataDir, id), "1600");

  // names sort like their ISO stamps, so the last name is the newest snapshot
  const newest = await readGz(join(changesDir(dataDir, id), names.at(-1)));
  assert.equal(newest.elements[0].version, 1589);
  assert.equal((await readGz(join(changesDir(dataDir, id), names[0]))).elements[0].version, 119);

  const list = (await api(a.base, `/api/boards/${id}/history`)).body.changes;
  assert.equal(list.length, 50);
  assert.equal(list[0].name, names.at(-1));
  assert.equal(list[49].name, names[0]);
  assert.ok(list[0].savedAt >= list[49].savedAt);
});

await step("a save that repeats the scene adds no snapshot (HISTORY_EVERY=1)", async () => {
  const same = await startServer(dataDir, { TZ: "UTC", HISTORY_EVERY: "1" });
  try {
    const id = await createBoard(same.base, "same");
    const counts = [];
    for (const version of [1, 2, 2, 2]) {
      await saveScene(same.base, id, sceneWith([rect("s", version)]));
      counts.push((await namesIn(changesDir(dataDir, id), CHANGE_RE)).length);
    }
    assert.deepEqual(counts, [1, 2, 3, 3]);
    const names = await namesIn(changesDir(dataDir, id), CHANGE_RE);
    assert.deepEqual(await readGz(join(changesDir(dataDir, id), names.at(-1))), sceneWith([rect("s", 2)]));

    // the skip is sticky: the newest stored snapshot is still v2, so saving v2
    // again stays a duplicate, and only the next real change is kept
    await saveScene(same.base, id, sceneWith([rect("s", 3)]));
    assert.equal((await namesIn(changesDir(dataDir, id), CHANGE_RE)).length, 3);
    await saveScene(same.base, id, sceneWith([rect("s", 4)]));
    const after = await namesIn(changesDir(dataDir, id), CHANGE_RE);
    assert.equal(after.length, 4);
    assert.deepEqual(await readGz(join(changesDir(dataDir, id), after.at(-1))), sceneWith([rect("s", 3)]));
  } finally {
    await same.stop();
  }
});

await step("the first save of a new day keeps yesterday's scene as one daily file", async () => {
  const id = await createBoard(a.base, "daily");
  await saveScene(a.base, id, sceneWith([rect("d", 1)]));
  const day = daysAgoKey(1);
  const ms = Date.parse(`${day}T12:00:00.000Z`);
  await utimes(join(dataDir, id, "scene.excalidraw"), new Date(ms), new Date(ms));

  await saveScene(a.base, id, sceneWith([rect("d", 2)]));
  const names = await namesIn(dailyDir(dataDir, id), DAILY_RE);
  assert.deepEqual(names, [`${day}.excalidraw.gz`]);
  assert.deepEqual(await readGz(join(dailyDir(dataDir, id), names[0])), sceneWith([rect("d", 1)]));

  const res = await api(a.base, `/api/boards/${id}/history/daily/${names[0]}`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, sceneWith([rect("d", 1)]));

  // a second save on the same day has nothing new to keep
  await saveScene(a.base, id, sceneWith([rect("d", 3)]));
  assert.deepEqual(await namesIn(dailyDir(dataDir, id), DAILY_RE), names);

  const list = (await api(a.base, `/api/boards/${id}/history`)).body.daily;
  assert.equal(list.length, 1);
  assert.equal(list[0].date, day);
  assert.equal(list[0].name, names[0]);
});

await step("36 days of dailies prune to the newest 30", async () => {
  const id = await createBoard(a.base, "days");
  await saveScene(a.base, id, sceneWith([rect("k", 1)]));
  for (let ago = 1; ago <= 35; ago += 1) {
    const path = join(dailyDir(dataDir, id), `${daysAgoKey(ago)}.excalidraw.gz`);
    await mkdir(dailyDir(dataDir, id), { recursive: true });
    await writeFile(path, gzipSync(JSON.stringify(sceneWith([]))));
  }
  const oldest = daysAgoKey(36);
  const ms = Date.parse(`${oldest}T12:00:00.000Z`);
  await utimes(join(dataDir, id, "scene.excalidraw"), new Date(ms), new Date(ms));

  await saveScene(a.base, id, sceneWith([rect("k", 2)]));
  const names = await namesIn(dailyDir(dataDir, id), DAILY_RE);
  const expected = Array.from({ length: 30 }, (_, i) => `${daysAgoKey(i + 1)}.excalidraw.gz`).sort();
  assert.deepEqual(names, expected);
  assert.ok(!(await fileExists(join(dailyDir(dataDir, id), `${oldest}.excalidraw.gz`))));
});

await step("HISTORY_KEEP=0 writes no history at all", async () => {
  const keepDir = join(root, "keep-zero");
  const zero = await startServer(keepDir, { TZ: "UTC", HISTORY_KEEP: "0" });
  try {
    const id = await createBoard(zero.base, "zero");
    for (let version = 1; version <= 35; version += 1) {
      await saveScene(zero.base, id, sceneWith([rect("z", version)]));
    }
    assert.equal(await fileExists(historyDir(keepDir, id)), false);

    const res = await api(zero.base, `/api/boards/${id}/history`);
    assert.equal(res.status, 200);
    assert.equal(res.body.keep, 0);
    assert.deepEqual(res.body.changes, []);
    assert.deepEqual(res.body.daily, []);
  } finally {
    await zero.stop();
  }
});

await step("HISTORY_MIGRATE=0 leaves old flat files alone and says so", async () => {
  const skipDir = join(root, "no-migrate");
  const dir = historyDir(skipDir, "keep-board");
  await mkdir(dir, { recursive: true });
  for (let i = 1; i <= 3; i += 1) {
    await writeFile(join(dir, `2026-01-0${i}T10-00-00-000Z.excalidraw`), JSON.stringify(sceneWith([])));
  }
  await writeFile(join(skipDir, "keep-board", "scene.excalidraw"), JSON.stringify(sceneWith([])));

  const skip = await startServer(skipDir, { TZ: "UTC", HISTORY_MIGRATE: "0" });
  try {
    const names = await readdir(dir);
    assert.deepEqual(names.sort(), [
      "2026-01-01T10-00-00-000Z.excalidraw",
      "2026-01-02T10-00-00-000Z.excalidraw",
      "2026-01-03T10-00-00-000Z.excalidraw",
    ]);
    assert.match(skip.text(), /history migrate skipped \(HISTORY_MIGRATE=0\)/);

    const res = await api(skip.base, "/api/boards/keep-board/history");
    assert.equal(res.status, 200, `history of keep-board: ${res.text}`);
    assert.deepEqual(res.body.changes, []);
    assert.deepEqual(res.body.daily, []);
  } finally {
    await skip.stop();
  }
});

await step("migrate splits on the Bangkok day (23:30Z) and keeps identical days", async () => {
  const bkkData = join(root, "bkk", "data");
  const id = "bkk-board";
  const dir = historyDir(bkkData, id);
  const sceneX = sceneWith([rect("x", 1)]);
  const sceneY = sceneWith([rect("y", 1)]);
  const sceneOld = sceneWith([rect("old", 1)]);
  // 23:30Z is 06:30 the next morning in Bangkok: every UTC date here belongs to
  // a local day one later, so grouping by the name stamp or by UTC would fail.
  const files = [
    ["2026-11-24T22:00:00.000Z", sceneOld, "2026-11-25"],
    ["2026-11-24T23:30:00.000Z", sceneX, "2026-11-25"],
    ["2026-11-25T23:30:00.000Z", sceneY, "2026-11-26"],
    ["2026-11-26T23:30:00.000Z", sceneX, "2026-11-27"],
  ];
  await mkdir(dir, { recursive: true });
  for (const [iso, scene] of files) {
    const path = join(dir, `${stampOf(Date.parse(iso))}.excalidraw`);
    await writeFile(path, JSON.stringify(scene));
    await utimes(path, new Date(iso), new Date(iso));
  }
  await writeFile(join(bkkData, id, "scene.excalidraw"), JSON.stringify(sceneWith([])));

  /* a board whose files were copied without their mtimes: three name stamps over
     three days, one mtime day -> one daily, and the log has to say why */
  const crushed = "crushed-board";
  await mkdir(historyDir(bkkData, crushed), { recursive: true });
  for (const iso of ["2026-11-24T10:00:00.000Z", "2026-11-25T10:00:00.000Z", "2026-11-26T10:00:00.000Z"]) {
    const path = join(historyDir(bkkData, crushed), `${stampOf(Date.parse(iso))}.excalidraw`);
    await writeFile(path, JSON.stringify(sceneWith([rect(iso, 1)])));
  }
  await writeFile(join(bkkData, crushed, "scene.excalidraw"), JSON.stringify(sceneWith([])));

  const bkk = await startServer(bkkData, { TZ: "Asia/Bangkok" });
  try {
    const daily = await namesIn(dailyDir(bkkData, id), DAILY_RE);
    assert.deepEqual(daily, ["2026-11-25.excalidraw.gz", "2026-11-26.excalidraw.gz", "2026-11-27.excalidraw.gz"]);
    assert.deepEqual(await readGz(join(dailyDir(bkkData, id), daily[0])), sceneX, "newest of 11-25 local");
    assert.deepEqual(await readGz(join(dailyDir(bkkData, id), daily[1])), sceneY, "newest of 11-26 local");
    assert.deepEqual(await readGz(join(dailyDir(bkkData, id), daily[2])), sceneX, "11-27 has the same bytes as 11-25 and still gets a daily");

    // identical-skip belongs to the changes tier only
    assert.deepEqual(await namesIn(changesDir(bkkData, id), CHANGE_RE), ["2026-11-24T22-00-00-000Z.excalidraw.gz"]);

    const res = await api(bkk.base, `/api/boards/${id}/history`);
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(res.body.daily.map((entry) => entry.date), ["2026-11-27", "2026-11-26", "2026-11-25"]);
    assert.match(bkk.text(), /history migrate bkk-board: 4 old -> 3 daily \+ 1 changes \(0 removed\)/);

    // flattened mtimes collapse to one day, and the log names the trap
    assert.equal((await namesIn(dailyDir(bkkData, crushed), DAILY_RE)).length, 1);
    assert.match(
      bkk.text(),
      /history migrate crushed-board: 3 old -> 1 daily \+ 2 changes \(0 removed\), .*did a copy drop the mtimes\?/,
    );
  } finally {
    await bkk.stop();
  }
});

/* ------------------------------------------------------------------- report */

await a.stop();
await rm(root, { recursive: true, force: true });

for (const failure of failures) {
  process.stdout.write(`\n✗ ${failure.name}\n${failure.error?.stack || failure.error}\n`);
}
process.stdout.write(`\n${passed} passed, ${failures.length} failed\n`);
process.exitCode = failures.length ? 1 : 0;
