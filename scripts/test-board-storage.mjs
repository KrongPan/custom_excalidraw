#!/usr/bin/env node
/**
 * scripts/test-board-storage.mjs — one run for the per-board folder layout.
 *
 * Proves, against a throwaway DATA_DIR (never gallery/scenes):
 *   create -> save twice -> two change snapshots -> newest-first history
 *   -> meta round-trip -> raw /scenes/<id>.excalidraw download
 *   -> a pre-seeded legacy flat board is listed, read and migrated on save
 *   -> DELETE removes the whole folder
 *   -> HISTORY_KEEP prunes oldest-first (a second server with keep=3)
 *   -> gallery/build.mjs --no-render builds a manifest from folder boards
 *
 * Node built-ins only (fetch is global since Node 22); no `excalidraw` CLI.
 *
 *   node scripts/test-board-storage.mjs
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { connect, createServer } from "node:net";
import { gunzipSync } from "node:zlib";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readBoardMeta, readStatuses } from "./lib/metadata.mjs";

const SERVER_ENV = { ...process.env };
for (const key of ["AUTH_MODE", "AUTH_REQUIRED", "AUTH_HEADER_ID", "ALLOWED_ORIGINS"]) {
  delete SERVER_ENV[key];
}

const HERE = resolve(fileURLToPath(import.meta.url), "..");
const ROOT = resolve(HERE, "..");
const SERVER = join(ROOT, "app", "server.mjs");
const BUILD = join(ROOT, "gallery", "build.mjs");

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

async function portFree(port) {
  // On macOS a wildcard listener does not stop a bind to 127.0.0.1, so a
  // successful bind is not proof the port is free: ask it with a connection.
  const taken = await new Promise((ok) => {
    const socket = connect({ host: "127.0.0.1", port });
    const done = (value) => {
      socket.destroy();
      ok(value);
    };
    socket.setTimeout(250, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
  if (taken) return false;
  const probe = createServer();
  try {
    await new Promise((ok, no) => {
      probe.once("error", no);
      probe.listen(port, "127.0.0.1", ok);
    });
    await new Promise((ok) => probe.close(ok));
    return true;
  } catch {
    return false;
  }
}

async function freePort() {
  for (const port of [5801, 5802]) {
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
      if ((await fetch(`${base}/api/health`)).ok) return { base, port, proc, logs, stop };
    } catch {
      /* not listening yet */
    }
    await sleep(100);
  }
  await stop();
  throw new Error(`server did not start:\n${logs.join("")}`);
}

async function runBuild(scenesDir, siteDir) {
  const logs = [];
  const proc = spawn(process.execPath, [BUILD, "--no-render"], {
    cwd: ROOT,
    env: { ...process.env, SCENES_DIR: scenesDir, SITE_DIR: siteDir },
    stdio: ["ignore", "pipe", "pipe"],
  });
  proc.stdout.on("data", (chunk) => logs.push(chunk.toString()));
  proc.stderr.on("data", (chunk) => logs.push(chunk.toString()));
  const code = await new Promise((ok) => proc.once("exit", ok));
  return { code, logs: logs.join("") };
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

/** Directory tree of DATA_DIR — printed so a failure shows what is really on disk. */
async function treeLines(dir, prefix = "") {
  const lines = [];
  let names;
  try {
    names = (await readdir(dir)).sort();
  } catch {
    return lines;
  }
  for (const name of names) {
    const path = join(dir, name);
    const info = await stat(path);
    lines.push(`${prefix}${name}${info.isDirectory() ? "/" : ""}`);
    if (info.isDirectory()) lines.push(...(await treeLines(path, `${prefix}${name}/`)));
  }
  return lines;
}

async function printTree(label) {
  const lines = await treeLines(dataDir);
  process.stdout.write(`\n${label} (${dataDir}):\n${lines.map((line) => `  ${line}`).join("\n")}\n`);
}

const jsonInit = (method, value) => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(value),
});

const sceneWith = (elements) => ({
  type: "excalidraw",
  version: 2,
  source: "storage-test",
  elements,
  appState: {},
  files: {},
});

const rect = (id, version) => ({ id, type: "rectangle", version, versionNonce: version, x: 0, y: 0, width: 10, height: 10 });

/* ---------------------------------------------------------------------- main */

const root = await mkdtemp(join(tmpdir(), "boards-storage-test-"));
const dataDir = join(root, "data");
await mkdir(dataDir, { recursive: true });

const cleanupDirs = [root];
let server = null;

try {
  /* ---------------------------------------------------------- folder layout */

  // one board in the pre-folder layout: the boot import has to read it
  await writeFile(join(dataDir, "legacy-board.excalidraw"), `${JSON.stringify(sceneWith([rect("old", 1)]), null, 2)}\n`);
  await writeFile(join(dataDir, "legacy-board.meta.json"), `${JSON.stringify({ title: "Legacy board" }, null, 2)}\n`);
  await mkdir(join(dataDir, ".history", "legacy-board"), { recursive: true });
  await writeFile(
    join(dataDir, ".history", "legacy-board", "2026-01-01T00-00-00-000Z.excalidraw"),
    `${JSON.stringify(sceneWith([]), null, 2)}\n`,
  );

  server = await startServer(dataDir, { HISTORY_EVERY: "1" });
  const { base } = server;
  process.stdout.write(`storage tests — ${base}, DATA_DIR=${dataDir}\n`);
  // the first boot files everything it finds in the default room
  const defaultRoom = (await (await fetch(`${base}/api/rooms`)).json()).rooms[0]?.id || "";

  let id = null;

  await step("POST /api/boards creates <DATA_DIR>/<id>/scene.excalidraw", async () => {
    const res = await api(base, "/api/boards", jsonInit("POST", { name: "scene-test" }));
    assert.equal(res.status, 201);
    id = res.body.id;
    assert.equal(id, "scene-test");
    const scene = await readFile(join(dataDir, id, "scene.excalidraw"), "utf8");
    assert.equal(JSON.parse(scene).type, "excalidraw");
    await assert.rejects(stat(join(dataDir, `${id}.excalidraw`)), "no flat scene file should exist");
  });

  await step("two saves leave two change snapshots in <id>/history/changes/", async () => {
    const first = await api(base, `/api/boards/${id}`, jsonInit("PUT", sceneWith([rect("a", 1)])));
    assert.equal(first.status, 200);
    await sleep(10);
    const second = await api(base, `/api/boards/${id}`, jsonInit("PUT", sceneWith([rect("a", 2)])));
    assert.equal(second.status, 200);
    const dir = join(dataDir, id, "history", "changes");
    const snapshots = (await readdir(dir)).filter((f) => f.endsWith(".excalidraw.gz"));
    assert.equal(snapshots.length, 2, `expected 2 snapshots, saw ${snapshots.join(", ")}`);
    const newest = JSON.parse(await readFile(join(dataDir, id, "scene.excalidraw"), "utf8"));
    assert.equal(newest.elements[0].version, 2, "the live scene should be the last save");
    const snap = JSON.parse(gunzipSync(await readFile(join(dir, snapshots.sort()[1]))).toString("utf8"));
    assert.equal(snap.elements[0].version, 1, "a snapshot should hold the previous save");
  });

  await step("GET history is newest-first, keeps 50 by default, leaks no paths", async () => {
    const res = await api(base, `/api/boards/${id}/history`);
    assert.equal(res.status, 200);
    assert.equal(res.body.id, id);
    assert.equal(res.body.every, 1, "this server was started with HISTORY_EVERY=1");
    assert.equal(res.body.keep, 50, "default HISTORY_KEEP should be 50");
    assert.equal(res.body.days, 30);
    assert.equal(res.body.changes.length, 2);
    assert.deepEqual(res.body.daily, [], "two saves on one day need no daily snapshot");
    const [newest, oldest] = res.body.changes;
    for (const entry of res.body.changes) {
      // `by` is the actor from history/index.json; anonymous writes record null
      assert.deepEqual(Object.keys(entry).sort(), ["by", "bytes", "name", "savedAt"]);
      assert.equal(entry.by, null, "no identity configured, so no name to show");
      assert.ok(entry.bytes > 0, "snapshot should report its size");
      assert.match(entry.name, /^\d{4}-\d{2}-\d{2}T.*\.excalidraw\.gz$/, `unexpected snapshot name ${entry.name}`);
      assert.ok(Date.parse(entry.savedAt) > 0, `unexpected savedAt ${entry.savedAt}`);
    }
    assert.ok(Date.parse(newest.savedAt) >= Date.parse(oldest.savedAt), "history should be newest first");
    assert.ok(!res.text.includes(dataDir), "the response must not contain the data dir");
    assert.ok(!res.text.includes(join(dataDir, id)), "the response must not contain absolute paths");
  });

  await step("PATCH meta round-trips through the database", async () => {
    const res = await api(base, `/api/boards/${id}/meta`, jsonInit("PATCH", { title: "  โครงสร้างใหม่  " }));
    assert.equal(res.status, 200);
    assert.equal(res.body.title, "โครงสร้างใหม่");
    const saved = readBoardMeta(dataDir, id);
    // a board always sits at its room's default status, and a rename keeps it
    const startStatus = readStatuses(dataDir, defaultRoom).find((status) => status.name === "InProgress").id;
    assert.deepEqual(saved, { title: "โครงสร้างใหม่", roomId: defaultRoom, statusId: startStatus });
    await assert.rejects(stat(join(dataDir, id, "meta.json")), "metadata is not written as a file");
    const read = await api(base, `/api/boards/${id}/meta`);
    assert.equal(read.body.title, "โครงสร้างใหม่");
    const list = await api(base, "/api/boards");
    assert.equal(list.body.boards.find((board) => board.id === id)?.title, "โครงสร้างใหม่");
  });

  await step("/scenes/<id>.excalidraw serves the scene, history stays private", async () => {
    const res = await api(base, `/scenes/${id}.excalidraw`);
    assert.equal(res.status, 200);
    assert.equal(JSON.parse(res.text).elements[0].version, 2);
    const onDisk = await fetch(`${base}/scenes/${id}/scene.excalidraw`, { redirect: "manual" });
    assert.equal(onDisk.status, 301);
    assert.equal(onDisk.headers.get("location"), `/scenes/${id}.excalidraw`);
    const history = (await api(base, `/api/boards/${id}/history`)).body.changes;
    const leak = await api(base, `/scenes/${id}/history/changes/${history[0].name}`);
    assert.equal(leak.status, 404, "snapshots must not be downloadable");
    const oldLeak = await api(base, `/scenes/${id}/history/${history[0].name}`);
    assert.equal(oldLeak.status, 404, "the pre-tier path must not be downloadable either");
  });

  /* --------------------------------------------------------------- legacy */

  await step("a pre-seeded legacy flat board is listed and read", async () => {
    const list = await api(base, "/api/boards");
    const board = list.body.boards.find((entry) => entry.id === "legacy-board");
    assert.ok(board, "legacy board missing from the list");
    assert.equal(board.title, "Legacy board", "legacy sidecar should still be read");

    const scene = await api(base, "/api/boards/legacy-board");
    assert.equal(scene.status, 200);
    assert.equal(scene.body.elements[0].id, "old");

    // a pre-folder board keeps its snapshots in .history/<id> until that board
    // is saved once; only then do they become tiers of its own history folder
    const history = await api(base, "/api/boards/legacy-board/history");
    assert.equal(history.status, 200);
    assert.deepEqual(history.body.changes, []);
    assert.deepEqual(history.body.daily, []);

    const raw = await api(base, "/scenes/legacy-board.excalidraw");
    assert.equal(raw.status, 200);
    assert.equal(JSON.parse(raw.text).elements[0].id, "old");
  });

  await step("a save migrates the legacy board into its folder", async () => {
    const res = await api(base, "/api/boards/legacy-board", jsonInit("PUT", sceneWith([rect("new", 3)])));
    assert.equal(res.status, 200, res.text);

    const scene = JSON.parse(await readFile(join(dataDir, "legacy-board", "scene.excalidraw"), "utf8"));
    assert.equal(scene.elements[0].id, "new");
    const meta = readBoardMeta(dataDir, "legacy-board");
    assert.equal(meta.title, "Legacy board");
    await assert.rejects(stat(join(dataDir, "legacy-board.excalidraw")), "the flat scene should be gone");
    // the old sidecar is a rollback artifact: the save writes the database, not the file
    assert.equal(JSON.parse(await readFile(join(dataDir, "legacy-board.meta.json"), "utf8")).title, "Legacy board");
    await assert.rejects(stat(join(dataDir, ".history", "legacy-board")), "the legacy history dir should be gone");

    const tiers = join(dataDir, "legacy-board", "history");
    const daily = (await readdir(join(tiers, "daily"))).filter((f) => f.endsWith(".excalidraw.gz"));
    const changes = (await readdir(join(tiers, "changes"))).filter((f) => f.endsWith(".excalidraw.gz"));
    assert.equal(daily.length, 1, `the old snapshot should survive as one daily, saw ${daily.join(", ")}`);
    assert.equal(changes.length, 1, `the save snapshot, saw ${changes.join(", ")}`);
    assert.equal(gunzipSync(await readFile(join(tiers, "daily", daily[0]))).toString("utf8").includes('"elements": []'), true);

    const read = await api(base, "/api/boards/legacy-board");
    assert.equal(read.body.elements[0].id, "new");
    const raw = await api(base, "/scenes/legacy-board.excalidraw");
    assert.equal(JSON.parse(raw.text).elements[0].id, "new");
  });

  await printTree("DATA_DIR after the legacy migration");

  /* ---------------------------------------------------------------- delete */

  await step("DELETE removes the whole board folder", async () => {
    const res = await api(base, `/api/boards/${id}`, { method: "DELETE" });
    assert.equal(res.status, 200);
    await assert.rejects(stat(join(dataDir, id)), "the board folder should be gone");
    assert.equal((await api(base, `/api/boards/${id}`)).status, 404);
    assert.equal((await api(base, `/api/boards/${id}/history`)).status, 404);
  });

  await step("a save for a deleted board is refused instead of recreating it", async () => {
    const scene = { type: "excalidraw", version: 2, elements: [], appState: {} };
    const res = await api(base, `/api/boards/${id}`, jsonInit("PUT", scene));
    assert.equal(res.status, 404, "a PUT on a missing board must not create it");
    await assert.rejects(stat(join(dataDir, id)), "the deleted folder should stay deleted");
    assert.equal((await api(base, `/api/boards`)).body.boards.some((b) => b.id === id), false);
  });

  await step("DELETE also clears a never-migrated legacy board", async () => {
    const res = await api(base, "/api/boards/legacy-board", { method: "DELETE" });
    assert.equal(res.status, 200);
    await assert.rejects(stat(join(dataDir, "legacy-board")), "the board folder should be gone");
    await assert.rejects(stat(join(dataDir, ".history", "legacy-board")), "legacy history should be gone");
  });

  await server.stop();
  server = null;

  /* -------------------------------------------------------------- retention */

  await step("HISTORY_KEEP=3 keeps the three newest change snapshots", async () => {
    server = await startServer(dataDir, { HISTORY_KEEP: "3", HISTORY_EVERY: "1" });
    const created = await api(server.base, "/api/boards", jsonInit("POST", { name: "prune-me" }));
    assert.equal(created.status, 201);

    let previous = [];
    for (let version = 1; version <= 5; version += 1) {
      await sleep(10);
      const saved = await api(server.base, `/api/boards/${created.body.id}`, jsonInit("PUT", sceneWith([rect("a", version)])));
      assert.equal(saved.status, 200);
      previous = (await api(server.base, `/api/boards/${created.body.id}/history`)).body.changes.map((entry) => entry.name);
    }

    const history = await api(server.base, `/api/boards/${created.body.id}/history`);
    assert.equal(history.body.keep, 3);
    assert.equal(history.body.changes.length, 3, `expected 3 snapshots, saw ${history.body.changes.length}`);
    assert.deepEqual(
      history.body.changes.map((entry) => entry.name),
      previous.slice(0, 3),
      "the kept snapshots should be the newest three",
    );
    assert.equal(
      (await readdir(join(dataDir, "prune-me", "history", "changes"))).filter((f) => f.endsWith(".excalidraw.gz")).length,
      3,
      "the pruned snapshots should be gone from disk",
    );
  });

  await server.stop();
  server = null;
} catch (error) {
  failures.push({ name: "harness", error });
  process.stdout.write(`  ✗ harness\n    ${error?.message || error}\n`);
} finally {
  if (server) await server.stop();
}

/* --------------------------------------------------------------- gallery */

try {
  const scenesDir = join(root, "scenes");
  const siteDir = join(root, "site");
  const folderScene = sceneWith([rect("folder", 1)]);
  await mkdir(join(scenesDir, "folder-board"), { recursive: true });
  await mkdir(join(scenesDir, "folder-board", "history"), { recursive: true });
  await writeFile(join(scenesDir, "folder-board", "scene.excalidraw"), `${JSON.stringify(folderScene, null, 2)}\n`);
  await writeFile(join(scenesDir, "folder-board", "meta.json"), `${JSON.stringify({ title: "Folder board", subtitle: "ใหม่" }, null, 2)}\n`);
  await writeFile(
    join(scenesDir, "folder-board", "history", "2026-01-01T00-00-00-000Z.excalidraw"),
    `${JSON.stringify(sceneWith([]), null, 2)}\n`,
  );
  await writeFile(join(scenesDir, "legacy-flat.excalidraw"), `${JSON.stringify(sceneWith([rect("flat", 1)]), null, 2)}\n`);

  await step("gallery/build.mjs --no-render reads the folder layout", async () => {
    const result = await runBuild(scenesDir, siteDir);
    assert.equal(result.code, 0, result.logs);
    const manifest = JSON.parse(await readFile(join(siteDir, "manifest.json"), "utf8"));
    assert.equal(manifest.boards.length, 2, `expected 2 boards, saw ${manifest.boards.length}`);
    const folder = manifest.boards.find((board) => board.id === "folder-board");
    assert.ok(folder, "the folder board should be in the manifest");
    assert.equal(folder.title, "Folder board");
    assert.equal(folder.subtitle, "ใหม่");
    assert.equal(folder.elements, 1);
    assert.ok(manifest.boards.some((board) => board.id === "legacy-flat"), "the legacy flat board should still be catalogued");
    assert.ok(!manifest.boards.some((board) => board.slug.includes("2026")), "history snapshots must not be catalogued");
    const copy = await readFile(join(siteDir, "scenes", `${folder.slug}.excalidraw`), "utf8");
    assert.equal(JSON.parse(copy).elements[0].id, "folder");
    assert.ok(!JSON.stringify(manifest).includes(scenesDir), "the manifest must not contain absolute paths");
  });

  await printTree("DATA_DIR after the scenario (folder boards deleted, retention board left)");
} catch (error) {
  failures.push({ name: "gallery", error });
  process.stdout.write(`  ✗ gallery\n    ${error?.message || error}\n`);
}

for (const dir of cleanupDirs) await rm(dir, { recursive: true, force: true });

process.stdout.write(`\n${passed} passed, ${failures.length} failed\n`);
if (failures.length) {
  for (const { name, error } of failures) process.stdout.write(`\nFAILED: ${name}\n${error?.stack || error}\n`);
  process.exit(1);
}
