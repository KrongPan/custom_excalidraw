#!/usr/bin/env node
/**
 * scripts/test-drawdb.mjs — drawDB boards end to end, against a throwaway
 * DATA_DIR/GALLERY_DIR (never gallery/scenes or gallery/site).
 *
 * Proves:
 *   create with type=drawdb -> the Board row carries the type -> list/meta return it
 *   diagram round-trip + optimistic version in the database (a stale PUT is 409)
 *   validation (bad diagram, bad version), preview upload -> real PNG served
 *   the shell at /d/<id>, and each editor route redirects the other kind
 *   export JSON, history list, restore, traversal refusal
 *   DELETE removes diagram/preview as well as the board
 *   gallery/build.mjs emits a drawDB card (badge, /d/ href, manifest type)
 *   the vendored SPA is served under /drawdb/ with its hashed assets
 *
 *   node scripts/test-drawdb.mjs
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, stat } from "node:fs/promises";
import { createServer, connect } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const SERVER_ENV = { ...process.env };
for (const key of ["AUTH_MODE", "AUTH_REQUIRED", "AUTH_HEADER_ID", "ALLOWED_ORIGINS"]) {
  delete SERVER_ENV[key];
}

const HERE = resolve(fileURLToPath(import.meta.url), "..");
const ROOT = resolve(HERE, "..");
const SERVER = join(ROOT, "app", "server.mjs");
const BUILD = join(ROOT, "gallery", "build.mjs");
const DRAWDB = join(ROOT, "vendor", "drawdb", "dist");

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

/** Read the one row the catalogue/server writes outside the API. */
function dbBoard(dataDir, id) {
  const db = new DatabaseSync(join(dataDir, "boards.db"));
  try {
    return db.prepare('SELECT type, drawdbVersion FROM "Board" WHERE id = ?').get(id) ?? null;
  } finally {
    db.close();
  }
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

function listen(server) {
  return new Promise((ok, no) => {
    server.once("error", no);
    server.listen(0, "127.0.0.1", () => ok(server.address().port));
  });
}

async function portFree(port) {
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
  for (const port of [5821, 5822, 5823]) if (await portFree(port)) return port;
  const probe = createServer();
  const port = await listen(probe);
  await new Promise((ok) => probe.close(ok));
  return port;
}

async function startServer(dataDir, galleryDir, extraEnv = {}) {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const logs = [];
  const proc = spawn(process.execPath, [SERVER], {
    cwd: ROOT,
    env: {
      ...SERVER_ENV,
      PORT: String(port),
      DATA_DIR: dataDir,
      GALLERY_DIR: galleryDir,
      APP_DIR: join(ROOT, "app", "dist"),
      DRAWDB_DIR: DRAWDB,
      SKIP_GALLERY: "1",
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

  for (let i = 0; i < 100; i += 1) {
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

const DIAGRAM = {
  database: "postgres",
  tables: [
    {
      id: "t_users",
      name: "users",
      x: 40,
      y: 60,
      fields: [
        { id: "f_id", name: "id", type: "INT", primary: true, notNull: true },
        { id: "f_name", name: "name", type: "VARCHAR", size: 120 },
      ],
    },
    { id: "t_orders", name: "orders", x: 360, y: 60, fields: [{ id: "f_id", name: "id", type: "INT", primary: true }] },
  ],
  references: [{ id: "r_1", startTableId: "t_orders", startFieldId: "f_id", endTableId: "t_users", endFieldId: "f_id" }],
};

// smallest valid PNG (1x1 transparent)
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

/* ---------------------------------------------------------------------- main */

const root = await mkdtemp(join(tmpdir(), "boards-drawdb-test-"));
const dataDir = join(root, "data");
const galleryDir = join(root, "gallery");
await mkdir(dataDir, { recursive: true });
await mkdir(galleryDir, { recursive: true });

let server = null;
const extraDirs = [];
try {
  server = await startServer(dataDir, galleryDir);
  const base = server.base;

  await step("create a drawDB board: type is exposed by create, list and meta", async () => {
    const created = await api(base, "/api/boards", jsonInit("POST", { name: "Database plan", type: "drawdb" }));
    assert.equal(created.status, 201);
    assert.equal(created.body.type, "drawdb");
    const id = created.body.id;
    assert.match(id, /^[A-Za-z0-9][A-Za-z0-9._-]*$/);

    const meta = await api(base, `/api/boards/${id}/meta`);
    assert.equal(meta.status, 200);
    assert.equal(meta.body.type, "drawdb");

    const list = await api(base, "/api/boards");
    assert.equal(list.status, 200);
    assert.equal(list.body.boards.find((b) => b.id === id)?.type, "drawdb");

    assert.equal(dbBoard(dataDir, id)?.type, "drawdb");

    const plain = await api(base, "/api/boards", jsonInit("POST", { type: "excalidraw" }));
    assert.equal(plain.status, 201);
    assert.equal(plain.body.type, "excalidraw");
    const noType = await api(base, "/api/boards", jsonInit("POST", {}));
    assert.equal(noType.status, 201);
    assert.equal(noType.body.type, "excalidraw");
    const bad = await api(base, "/api/boards", jsonInit("POST", { type: "sqlite" }));
    assert.equal(bad.status, 400);

    for (const extra of [plain, noType]) extraDirs.push(extra.body.id);
    extraDirs.push(id);
    globalThis.__id = id;
    globalThis.__plain = plain.body.id;
  });

  const id = globalThis.__id;
  const plainId = globalThis.__plain;

  await step("diagram round-trip and optimistic version", async () => {
    const before = await api(base, `/api/boards/${id}/diagram`);
    assert.equal(before.status, 200);
    assert.deepEqual(before.body.diagram, null);

    const saved = await api(base, `/api/boards/${id}/diagram`, jsonInit("PUT", { version: 0, diagram: DIAGRAM }));
    assert.equal(saved.status, 200, saved.text);
    assert.equal(saved.body.version, 1);

    const got = await api(base, `/api/boards/${id}/diagram`);
    assert.equal(got.status, 200);
    assert.equal(got.body.version, 1);
    assert.deepEqual(got.body.diagram, DIAGRAM);

    // stale tab: says version 0 while disk is at 1
    const stale = await api(base, `/api/boards/${id}/diagram`, jsonInit("PUT", { version: 0, diagram: { tables: [], references: [] } }));
    assert.equal(stale.status, 409);
    assert.equal(stale.body.version, 1);
    const still = await api(base, `/api/boards/${id}/diagram`);
    assert.deepEqual(still.body.diagram, DIAGRAM);

    const badVersion = await api(base, `/api/boards/${id}/diagram`, jsonInit("PUT", { version: "1", diagram: DIAGRAM }));
    assert.equal(badVersion.status, 400);
    const badDiagram = await api(base, `/api/boards/${id}/diagram`, jsonInit("PUT", { version: 1, diagram: { tables: "nope" } }));
    assert.equal(badDiagram.status, 400);

    const envelope = JSON.parse(await readFile(join(dataDir, id, "drawdb.json"), "utf8"));
    assert.equal(envelope.version, undefined, "the file no longer carries the version");
    assert.deepEqual(envelope.diagram, DIAGRAM);
    assert.equal(dbBoard(dataDir, id)?.drawdbVersion, 1);
  });

  await step("preview upload: a real PNG is served at /preview/<id>.png", async () => {
    const put = await fetch(`${base}/api/boards/${id}/diagram/preview`, {
      method: "PUT",
      headers: { "content-type": "image/png" },
      body: PNG,
    });
    assert.equal(put.status, 200, await put.text());
    const res = await fetch(`${base}/preview/${id}.png`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "image/png");
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), PNG);
    const onDisk = await readFile(join(dataDir, id, "drawdb-preview.png"));
    assert.deepEqual(onDisk, PNG);
  });

  await step("renaming a drawDB board keeps it a drawDB board", async () => {
    const res = await api(base, `/api/boards/${id}/meta`, jsonInit("PATCH", { title: "Database plan v2" }));
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.type, "drawdb");
    const meta = await api(base, `/api/boards/${id}/meta`);
    assert.equal(meta.body.type, "drawdb");
    assert.equal(dbBoard(dataDir, id)?.type, "drawdb");
    const list = await api(base, "/api/boards");
    assert.equal(list.body.boards.find((b) => b.id === id)?.type, "drawdb");
  });

  await step("the shell is /d/<id>; /b and /d refuse the other board kind", async () => {
    const shell = await api(base, `/d/${id}`);
    assert.equal(shell.status, 200);
    assert.match(shell.headers.get("content-type"), /text\/html/);
    assert.match(shell.text, new RegExp(`/drawdb/editor/diagrams/${id}`));
    assert.match(shell.text, /drawDB/);

    const wrong = await fetch(`${base}/b/${id}`, { redirect: "manual" });
    assert.equal(wrong.status, 302);
    assert.equal(wrong.headers.get("location"), `/d/${id}`);

    const other = await fetch(`${base}/d/${plainId}`, { redirect: "manual" });
    assert.equal(other.status, 302);
    assert.equal(other.headers.get("location"), `/b/${plainId}`);

    assert.equal((await api(base, `/api/boards/${plainId}/diagram`)).status, 400);
  });

  await step("export, history and restore", async () => {
    const exported = await fetch(`${base}/api/boards/${id}/diagram/export`);
    assert.equal(exported.status, 200);
    assert.match(exported.headers.get("content-disposition"), new RegExp(`${id}\\.drawdb\\.json`));
    assert.deepEqual(await exported.json(), DIAGRAM);

    const history = await api(base, `/api/boards/${id}/diagram/history`);
    assert.equal(history.status, 200);
    assert.ok(Array.isArray(history.body.changes));
    assert.ok(history.body.changes.length >= 1);
    const name = history.body.changes[0].name;
    assert.match(name, /\.json\.gz$/);

    const before = await api(base, `/api/boards/${id}/diagram`);
    const restored = await api(base, `/api/boards/${id}/diagram/history/restore`, jsonInit("POST", { name }));
    assert.equal(restored.status, 200, restored.text);
    assert.ok(restored.body.version > before.body.version);
    assert.equal(typeof restored.body.updatedAt, "string");

    const traversal = await api(base, `/api/boards/${id}/diagram/history/restore`, jsonInit("POST", { name: "../drawdb.json" }));
    assert.equal(traversal.status, 400);
  });

  await step("DELETE removes the diagram, preview and both files", async () => {
    const gone = await api(base, `/api/boards/${id}`, { method: "DELETE" });
    assert.equal(gone.status, 200);
    assert.equal((await api(base, `/d/${id}`)).status, 404);
    assert.equal((await api(base, `/preview/${id}.png`)).status, 404);
    await assert.rejects(() => stat(join(dataDir, id, "drawdb.json")));
  });

  await step("gallery/build.mjs writes a drawDB card and manifest type", async () => {
    const made = await api(base, "/api/boards", jsonInit("POST", { name: "Catalog DB", type: "drawdb" }));
    assert.equal(made.status, 201);
    const catalogId = made.body.id;
    extraDirs.push(catalogId);
    await api(base, `/api/boards/${catalogId}/diagram`, jsonInit("PUT", { version: 0, diagram: DIAGRAM }));
    const putPreview = await fetch(`${base}/api/boards/${catalogId}/diagram/preview`, {
      method: "PUT",
      headers: { "content-type": "image/png" },
      body: PNG,
    });
    assert.equal(putPreview.status, 200);

    const build = spawn(process.execPath, [BUILD, "--no-render"], {
      cwd: ROOT,
      env: { ...process.env, SCENES_DIR: dataDir, SITE_DIR: galleryDir },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const logs = [];
    build.stdout.on("data", (c) => logs.push(c.toString()));
    build.stderr.on("data", (c) => logs.push(c.toString()));
    const code = await new Promise((ok) => build.once("exit", ok));
    assert.equal(code, 0, logs.join(""));

    const manifest = JSON.parse(await readFile(join(galleryDir, "manifest.json"), "utf8"));
    assert.equal(manifest.boards.find((b) => b.id === catalogId)?.type, "drawdb");
    assert.equal(manifest.boards.find((b) => b.id === plainId)?.type, "excalidraw");

    const html = await readFile(join(galleryDir, "index.html"), "utf8");
    assert.match(html, new RegExp(`data-type="drawdb"[^>]*data-weight|data-weight="[^"]*"[^>]*data-type="drawdb"`));
    assert.match(html, new RegExp(`href="/d/${catalogId}"`));
    assert.match(html, /type-badge/);
    assert.match(html, /id="type-filter"/);
    assert.match(html, /drawDB/);
  });

  await step("the vendored SPA is served under /drawdb/", async () => {
    assert.ok((await stat(join(DRAWDB, "index.html"))).isFile(), "run npm run build in vendor/drawdb");
    const page = await api(base, "/drawdb/");
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-type"), /text\/html/);
    const asset = page.text.match(/\/drawdb\/assets\/[^"]+\.js/);
    assert.ok(asset, "index.html references a hashed asset");
    const res = await fetch(base + asset[0]);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /javascript/);
  });
} finally {
  if (server) await server.stop();
  await rm(root, { recursive: true, force: true });
}

process.stdout.write(`\n${passed} passed, ${failures.length} failed\n`);
if (failures.length) {
  for (const failure of failures) process.stdout.write(`\n${failure.name}\n${failure.error?.stack || failure.error}\n`);
  process.exit(1);
}
