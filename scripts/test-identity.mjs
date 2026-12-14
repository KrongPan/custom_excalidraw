#!/usr/bin/env node
/**
 * scripts/test-identity.mjs — the pluggable identity layer and who gets recorded.
 *
 * Every case boots app/server.mjs on a free port with a throwaway DATA_DIR under
 * the system temp folder, so the live container and gallery/scenes are never
 * touched. The cases are grouped by AUTH_MODE:
 *
 *   none (default)  -> /api/me is anonymous and the app behaves exactly as before
 *                      (no actor keys appear anywhere, old meta.json still loads)
 *                   -> the editor's own name still becomes a soft actor when sent
 *   header/trusted   -> headers from 127.0.0.1 are believed, Thai names included
 *                   -> createdBy/updatedBy land on boards and groups, `by` on
 *                      history snapshots, restores record the restorer
 *                   -> a soft name never overrides a real identity
 *   header/untrusted -> the same headers are ignored when the peer is not in
 *                      AUTH_TRUSTED_PROXIES
 *   AUTH_REQUIRED=1  -> /api/* is 401 without an identity, so is the websocket,
 *                      while static files, /api/health and /api/me still answer
 *   bad config       -> the process refuses to start and says why
 *   published port   -> a trusted range wide enough to cover the Docker bridge
 *                      (or a default route) adds one warning line at start,
 *                      while a single proxy address stays quiet
 *
 * Node built-ins plus the ws package the server already uses.
 *
 *   node scripts/test-identity.mjs
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readBoardMeta, readHistoryIndex, readStatuses } from "./lib/metadata.mjs";
import WebSocket from "../app/node_modules/ws/index.js";

const HERE = resolve(fileURLToPath(import.meta.url), "..");
const ROOT = resolve(HERE, "..");
const SERVER = join(ROOT, "app", "server.mjs");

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

const cleanups = [];

/**
 * Boot one server. `staticShell` writes an index.html into APP_DIR so the
 * static-file case has something to serve; extra env goes straight through.
 */
async function startServer(env = {}, { staticShell = false } = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), "boards-identity-test-"));
  const appDir = join(dataDir, "app");
  const galleryDir = join(dataDir, "gallery");
  if (staticShell) {
    await mkdir(appDir, { recursive: true });
    await writeFile(join(appDir, "index.html"), "<!doctype html><title>shell</title>ok\n");
  }
  const port = await freePort();
  const logs = [];
  const env0 = { ...process.env };
  // never inherit a half-configured identity from the shell that runs the suite
  for (const key of ["AUTH_MODE", "AUTH_REQUIRED", "AUTH_TRUSTED_PROXIES", "AUTH_HEADER_ID", "AUTH_HEADER_NAME", "AUTH_HEADER_EMAIL", "AUTH_HEADER_ROLES"]) {
    delete env0[key];
  }
  const child = spawn(process.execPath, [SERVER], {
    cwd: ROOT,
    env: {
      ...env0,
      HISTORY_EVERY: "1",
      HISTORY_MIGRATE: "0",
      PORT: String(port),
      DATA_DIR: dataDir,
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
    await rm(dataDir, { recursive: true, force: true });
  };
  cleanups.push(stop);
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 80; i += 1) {
    try {
      if ((await fetch(`${base}/api/health`)).ok) break;
    } catch {
      /* not listening yet */
    }
    await sleep(100);
  }
  return { base, port, dataDir, logs, stop, text: () => logs.join("") };
}

/** Run a server that is expected to die on a bad config, and collect its output. */
async function startExpectingExit(env) {
  const dataDir = await mkdtemp(join(tmpdir(), "boards-identity-bad-"));
  const logs = [];
  const child = spawn(process.execPath, [SERVER], {
    cwd: ROOT,
    env: { ...process.env, PORT: "0", DATA_DIR: dataDir, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (chunk) => logs.push(chunk.toString()));
  child.stderr.on("data", (chunk) => logs.push(chunk.toString()));
  const code = await Promise.race([
    new Promise((ok) => child.once("exit", (value) => ok(value))),
    sleep(5000).then(() => "timeout"),
  ]);
  if (code === "timeout") child.kill("SIGKILL");
  await rm(dataDir, { recursive: true, force: true });
  return { code, text: () => logs.join("") };
}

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
  body: JSON.stringify(value),
});

const sceneOf = (version) => ({
  type: "excalidraw",
  version: 2,
  source: "identity-test",
  elements: [{ id: "rect-1", type: "rectangle", version, versionNonce: version, x: 0, y: 0, width: 10, height: 10 }],
  appState: {},
  files: {},
});

/*
 * Node's fetch refuses header values above U+00FF, exactly like a proxy that can
 * only forward Latin-1 — so a Thai name travels as its UTF-8 bytes through that
 * door, which is what the server's header decoding reverses.
 */
const latin1 = (text) => Buffer.from(text, "utf8").toString("latin1");

/** The identity headers a trusting reverse proxy would forward. */
const om = {
  "x-user-id": "u-1",
  "x-user-name": latin1("ออม"),
  "x-user-email": "om@example.com",
  "x-user-roles": "admin,editor",
};

const meOf = async (base, headers = {}) => (await api(base, "/api/me", { headers })).body;

const readMeta = async (dataDir, id) => readBoardMeta(dataDir, id);
const metaExists = (dataDir, id) =>
  stat(join(dataDir, id, "meta.json")).then(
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

/* ---------------------------------------------------------------------- main */

try {
  /* ------------------------------------------------------- none: as before */

  const anon = await startServer();
  process.stdout.write(`identity tests — none mode, DATA_DIR=${anon.dataDir}\n`);

  let anonId = null;
  // the room the first boot files everything in: no identity, so no filter
  const anonRoom = (await api(anon.base, "/api/rooms")).body.rooms[0].id;
  // a board always sits at a status: a new board starts at its room's default
  const anonStatus = (await api(anon.base, `/api/rooms/${anonRoom}/statuses`)).body.statuses.find(
    (status) => status.name === "InProgress",
  );

  await step("none — /api/me answers {anonymous:true}, even with spoofed headers", async () => {
    assert.deepEqual(await meOf(anon.base), { anonymous: true });
    assert.deepEqual(await meOf(anon.base, om), { anonymous: true });
  });

  await step("none — create, save, rename and file a board exactly like today", async () => {
    const created = await api(anon.base, "/api/boards", json("POST", {}));
    assert.equal(created.status, 201);
    anonId = created.body.id;
    assert.equal((await api(anon.base, `/api/boards/${encodeURIComponent(anonId)}`, json("PUT", sceneOf(1)))).status, 200);
    assert.equal((await api(anon.base, `/api/boards/${encodeURIComponent(anonId)}`, json("PUT", sceneOf(2)))).status, 200);
    const patched = await api(anon.base, `/api/boards/${encodeURIComponent(anonId)}/meta`, json("PATCH", { title: "ไม่มีชื่อ" }));
    assert.equal(patched.status, 200);
    const createdStatus = await api(anon.base, `/api/rooms/${anonRoom}/statuses`, json("POST", { name: "รอตรวจ" }));
    assert.equal(createdStatus.status, 201);
    const listed = await api(anon.base, `/api/rooms/${anonRoom}/statuses`);
    const added = listed.body.statuses.find((status) => status.name === "รอตรวจ");
    assert.deepEqual(Object.keys(added), ["id", "name", "color", "order"]);
    const history = await api(anon.base, `/api/boards/${encodeURIComponent(anonId)}/history`);
    assert.equal(history.status, 200);
    assert.equal(history.body.changes.length, 2);
    for (const entry of history.body.changes) assert.equal(entry.by, null);
  });

  await step("none — no identity means no actor keys were written anywhere", async () => {
    const meta = await readMeta(anon.dataDir, anonId);
    // the room and the status are not actors: they are written for every
    // board, signed or not
    assert.deepEqual(meta, { title: "ไม่มีชื่อ", roomId: anonRoom, statusId: anonStatus.id });
    const statuses = readStatuses(anon.dataDir, anonRoom);
    assert.deepEqual(statuses.map((status) => status.name), ["ToDo", "InProgress", "Done", "รอตรวจ"]);
    const index = readHistoryIndex(anon.dataDir, anonId);
    for (const entry of Object.values(index)) assert.equal(entry.by, undefined);
  });

  await step("none — metadata without actor fields loads and is saved back unchanged", async () => {
    const patch = await api(
      anon.base,
      `/api/boards/${encodeURIComponent(anonId)}/meta`,
      json("PATCH", { title: "กระดานเก่า" }),
    );
    assert.equal(patch.status, 200);
    const read = await api(anon.base, `/api/boards/${encodeURIComponent(anonId)}/meta`);
    const inProgress = (await api(anon.base, `/api/rooms/${anonRoom}/statuses`)).body.statuses.find(
      (status) => status.name === "InProgress",
    );
    assert.deepEqual(read.body, {
      id: anonId,
      title: "กระดานเก่า",
      subtitle: "",
      tags: [],
      tagDetails: [],
      status: inProgress,
      statusId: inProgress.id,
      roomId: anonRoom,
      type: "excalidraw",
    });
    assert.equal((await api(anon.base, `/api/boards/${encodeURIComponent(anonId)}`, json("PUT", sceneOf(3)))).status, 200);
    assert.equal((await api(anon.base, `/api/boards/${encodeURIComponent(anonId)}/meta`, json("PATCH", { title: "เปลี่ยนชื่อ" }))).status, 200);
    assert.deepEqual(await readMeta(anon.dataDir, anonId), {
      title: "เปลี่ยนชื่อ",
      roomId: anonRoom,
      statusId: inProgress.id,
    });
  });

  await step("none — the editor's own name becomes a soft actor, never an identity", async () => {
    const headers = { "x-boards-name": encodeURIComponent("แขก 42") };
    const put = await api(anon.base, `/api/boards/${encodeURIComponent(anonId)}`, json("PUT", sceneOf(4), headers));
    assert.equal(put.status, 200);
    const meta = await readMeta(anon.dataDir, anonId);
    assert.equal(meta.updatedBy.name, "แขก 42");
    assert.equal(meta.updatedBy.id, null);
    assert.equal(meta.updatedBy.soft, true);
    assert.ok(Date.parse(meta.updatedAt) > 0, "a save should stamp updatedAt");
    const history = await api(anon.base, `/api/boards/${encodeURIComponent(anonId)}/history`);
    assert.equal(history.body.changes[0].by.name, "แขก 42");
    assert.equal(history.body.changes[1].by, null, "an older anonymous save keeps by:null");
  });

  await step("none — the same soft name twice keeps one soft actor", async () => {
    const before = (await readMeta(anon.dataDir, anonId)).updatedBy;
    await sleep(20);
    const headers = { "x-boards-name": encodeURIComponent("แขก 42") };
    await api(anon.base, `/api/boards/${encodeURIComponent(anonId)}`, json("PUT", sceneOf(5), headers));
    const after = await readMeta(anon.dataDir, anonId);
    assert.deepEqual(after.updatedBy, before);
    assert.equal(after.createdBy, undefined, "a soft name is never an identity");
  });

  await anon.stop();

  /* --------------------------------------- header mode, trusted proxy peer */

  const trusted = await startServer({ AUTH_MODE: "header" });
  process.stdout.write(`\nidentity tests — header mode (trusted), DATA_DIR=${trusted.dataDir}\n`);

  let boardId = null;
  const trustedRoom = (await api(trusted.base, "/api/rooms")).body.rooms[0].id;

  await step("header — trusted headers resolve a real user, Thai name intact", async () => {
    const me = await meOf(trusted.base, om);
    assert.deepEqual(me, { id: "u-1", name: "ออม", email: "om@example.com", roles: ["admin", "editor"], source: "header" });
  });

  await step("header — the same headers from an untrusted peer are not needed here (peer is trusted)", async () => {
    assert.match(trusted.text(), /auth header — headers from 127\.0\.0\.1, ::1/);
  });

  await step("header — creating a board records createdBy, and nothing else yet", async () => {
    const created = await api(trusted.base, "/api/boards", json("POST", {}, om));
    assert.equal(created.status, 201);
    boardId = created.body.id;
    const meta = await readMeta(trusted.dataDir, boardId);
    assert.deepEqual(meta.createdBy, { id: "u-1", name: "ออม" });
    assert.equal(meta.updatedBy, undefined, "nobody has saved it yet");
  });

  await step("header — saves record updatedBy, updatedAt and `by` on the snapshot", async () => {
    const put = await api(trusted.base, `/api/boards/${encodeURIComponent(boardId)}`, json("PUT", sceneOf(1), om));
    assert.equal(put.status, 200);
    const meta = await readMeta(trusted.dataDir, boardId);
    assert.deepEqual(meta.updatedBy, { id: "u-1", name: "ออม" });
    assert.ok(Date.parse(meta.updatedAt) > 0);
    assert.deepEqual(meta.createdBy, { id: "u-1", name: "ออม" });
    await api(trusted.base, `/api/boards/${encodeURIComponent(boardId)}`, json("PUT", sceneOf(2), om));
    const history = await api(trusted.base, `/api/boards/${encodeURIComponent(boardId)}/history`);
    assert.equal(history.body.changes.length, 2);
    for (const entry of history.body.changes) assert.deepEqual(entry.by, { id: "u-1", name: "ออม" });
  });

  await step("header — a rename is attributed and keeps createdBy", async () => {
    const res = await api(trusted.base, `/api/boards/${encodeURIComponent(boardId)}/meta`, json("PATCH", { title: "กระดานออม" }, om));
    assert.equal(res.status, 200);
    assert.equal(res.body.title, "กระดานออม");
    const meta = await readMeta(trusted.dataDir, boardId);
    assert.equal(meta.title, "กระดานออม");
    assert.deepEqual(meta.createdBy, { id: "u-1", name: "ออม" });
    assert.deepEqual(meta.updatedBy, { id: "u-1", name: "ออม" });
  });

  await step("header — a room's statuses are written with no actor fields", async () => {
    // statuses belong to the room, not to a person: whoever edits the workflow
    // is not recorded on the step, so the shape stays exactly these five keys
    const created = await api(trusted.base, `/api/rooms/${trustedRoom}/statuses`, json("POST", { name: "ทีมเว็บ" }, om));
    assert.equal(created.status, 201);
    assert.deepEqual(Object.keys(created.body.status), ["id", "roomId", "name", "color", "order"]);
    const patched = await api(trusted.base, `/api/rooms/${trustedRoom}/statuses/${created.body.status.id}`, json("PATCH", { name: "ทีมเว็บใหม่" }, om));
    assert.equal(patched.status, 200);
    assert.equal(patched.body.status.name, "ทีมเว็บใหม่");
    assert.deepEqual(Object.keys(patched.body.status), ["id", "roomId", "name", "color", "order"]);
  });

  await step("header — a restore is attributed to the restorer, pre-restore copy included", async () => {
    const history = await api(trusted.base, `/api/boards/${encodeURIComponent(boardId)}/history`);
    // newest snapshot = the scene the latest save replaced, which is scene v1
    const target = history.body.changes[0];
    const restored = await api(
      trusted.base,
      `/api/boards/${encodeURIComponent(boardId)}/history/restore`,
      json("POST", { tier: "changes", name: target.name }, om),
    );
    assert.equal(restored.status, 200);
    const scene = await api(trusted.base, `/api/boards/${encodeURIComponent(boardId)}`);
    assert.equal(scene.body.elements[0].version, 1, "the restored snapshot should be back");
    const meta = await readMeta(trusted.dataDir, boardId);
    assert.deepEqual(meta.updatedBy, { id: "u-1", name: "ออม" });
    const after = await api(trusted.base, `/api/boards/${encodeURIComponent(boardId)}/history`);
    for (const entry of after.body.changes) assert.deepEqual(entry.by, { id: "u-1", name: "ออม" });
  });

  await step("header — a soft name never overrides the real identity", async () => {
    const headers = { ...om, "x-boards-name": encodeURIComponent("แขก 42") };
    const put = await api(trusted.base, `/api/boards/${encodeURIComponent(boardId)}`, json("PUT", sceneOf(6), headers));
    assert.equal(put.status, 200);
    const meta = await readMeta(trusted.dataDir, boardId);
    assert.deepEqual(meta.updatedBy, { id: "u-1", name: "ออม" });
    const history = await api(trusted.base, `/api/boards/${encodeURIComponent(boardId)}/history`);
    assert.deepEqual(history.body.changes[0].by, { id: "u-1", name: "ออม" });
  });

  await step("header — /api/me without headers is anonymous, no accidental name", async () => {
    assert.deepEqual(await meOf(trusted.base), { anonymous: true });
  });

  await trusted.stop();

  /* ------------------------------------- header mode, untrusted peer address */

  const untrusted = await startServer({ AUTH_MODE: "header", AUTH_TRUSTED_PROXIES: "10.9.9.9" });
  process.stdout.write(`\nidentity tests — header mode (untrusted peer), DATA_DIR=${untrusted.dataDir}\n`);

  await step("untrusted — headers from a peer outside AUTH_TRUSTED_PROXIES are ignored", async () => {
    assert.deepEqual(await meOf(untrusted.base, om), { anonymous: true });
    assert.match(untrusted.text(), /headers from 10\.9\.9\.9/);
  });

  await step("untrusted — a write records no actor and writes no actor keys", async () => {
    const created = await api(untrusted.base, "/api/boards", json("POST", {}, om));
    assert.equal(created.status, 201);
    await api(untrusted.base, `/api/boards/${encodeURIComponent(created.body.id)}`, json("PUT", sceneOf(1), om));
    // the sidecar exists for the room and the status alone: a board keeps both
    const untrustedRoom = (await api(untrusted.base, "/api/rooms")).body.rooms[0].id;
    const untrustedStatus = (await api(untrusted.base, `/api/rooms/${untrustedRoom}/statuses`)).body.statuses.find(
      (status) => status.name === "InProgress",
    );
    assert.deepEqual(readBoardMeta(untrusted.dataDir, created.body.id), {
      roomId: untrustedRoom,
      statusId: untrustedStatus.id,
    });
    const history = await api(untrusted.base, `/api/boards/${encodeURIComponent(created.body.id)}/history`);
    assert.equal(history.body.changes[0].by, null);
  });

  await untrusted.stop();

  /* ------------------------------------------------------ CIDR trust, required */

  const required = await startServer({ AUTH_MODE: "header", AUTH_TRUSTED_PROXIES: "127.0.0.0/8", AUTH_REQUIRED: "1" }, { staticShell: true });
  process.stdout.write(`\nidentity tests — header mode (required), DATA_DIR=${required.dataDir}\n`);

  let requiredId = null;

  await step("required — /api/* is 401 without an identity, /api/me and /api/health still answer", async () => {
    assert.equal((await api(required.base, "/api/boards")).status, 401);
    assert.equal((await api(required.base, "/api/boards", json("POST", {}))).status, 401);
    assert.equal((await api(required.base, "/api/boards/whatever", json("PUT", sceneOf(1)))).status, 401);
    assert.equal((await api(required.base, "/api/rooms/room_aaaaaaaaaaaaaaaa/statuses")).status, 401);
    assert.deepEqual(await meOf(required.base), { anonymous: true });
    const health = await api(required.base, "/api/health");
    assert.equal(health.status, 200);
    assert.equal(health.body.ok, true);
  });

  await step("required — an unidentified websocket upgrade is refused with 401", async () => {
    assert.equal(await upgradeStatus(required.port, "whatever"), 401);
  });

  await step("required — with trusted headers everything works, websocket included", async () => {
    const created = await api(required.base, "/api/boards", json("POST", {}, om));
    assert.equal(created.status, 201);
    requiredId = created.body.id;
    assert.equal((await api(required.base, "/api/boards", { headers: om })).status, 200);
    assert.deepEqual(await meOf(required.base, om), {
      id: "u-1",
      name: "ออม",
      email: "om@example.com",
      roles: ["admin", "editor"],
      source: "header",
    });
    assert.equal(await upgradeStatus(required.port, requiredId, om), 101);
    await api(required.base, `/api/boards/${encodeURIComponent(requiredId)}`, json("PUT", sceneOf(1), om));
    const meta = await readMeta(required.dataDir, requiredId);
    assert.deepEqual(meta.createdBy, { id: "u-1", name: "ออม" });
    assert.deepEqual(meta.updatedBy, { id: "u-1", name: "ออม" });
  });

  await step("required — the editor shell and static files need a signed-in user", async () => {
    // a board's page is content: no login, no shell
    const shell = await api(required.base, `/b/${encodeURIComponent(requiredId)}`);
    assert.equal(shell.status, 401);
    assert.equal(shell.body.error, "authentication required");
    const unknown = await api(required.base, "/b/no-such-board");
    assert.equal(unknown.status, 401, "the gate comes before the lookup");
    // the app itself is behind the same gate, and the health check is not
    assert.equal((await api(required.base, "/index.html")).status, 401);
    assert.equal((await api(required.base, "/")).status, 401);
    assert.equal((await api(required.base, "/api/health")).status, 200);
  });

  await required.stop();

  /* ------------------------------------------------------- the published port */

  process.stdout.write("\nidentity tests — trusting a whole network\n");

  await step("a trusted bridge range warns at start and names the offender", async () => {
    const wide = await startServer({ AUTH_MODE: "header", AUTH_TRUSTED_PROXIES: "172.17.0.0/16" });
    try {
      assert.match(wide.text(), /warn AUTH_TRUSTED_PROXIES trusts 172\.17\.0\.0\/16/);
      assert.match(wide.text(), /forge x-user-id/);
    } finally {
      await wide.stop();
    }
    const whole = await startServer({ AUTH_MODE: "header", AUTH_TRUSTED_PROXIES: "172.16.0.0/12,10.0.0.5" });
    try {
      assert.match(whole.text(), /trusts 172\.16\.0\.0\/12/);
      assert.doesNotMatch(whole.text(), /trusts[^\n]*10\.0\.0\.5/, "a narrow address is not named");
    } finally {
      await whole.stop();
    }
  });

  await step("default routes warn, for both address families", async () => {
    const open = await startServer({ AUTH_MODE: "header", AUTH_TRUSTED_PROXIES: "127.0.0.1,0.0.0.0/0,::/0" });
    try {
      assert.match(open.text(), /trusts 0\.0\.0\.0\/0 \(every address\), ::\/0 \(every address\)/);
    } finally {
      await open.stop();
    }
  });

  await step("a single docker gateway address warns, a proxy address does not", async () => {
    // 172.17.0.1 is the default bridge gateway: every client of a published
    // port arrives from there, so trusting it is trusting the whole LAN.
    const gateway = await startServer({ AUTH_MODE: "header", AUTH_TRUSTED_PROXIES: "172.17.0.1" });
    try {
      assert.match(gateway.text(), /trusts 172\.17\.0\.1 \(a Docker network gateway\)/);
      const forged = await api(gateway.base, "/api/me", { headers: { "x-user-id": "fake" } });
      assert.equal(forged.body.id, undefined, "the address is trusted, so this only documents the hole");
    } finally {
      await gateway.stop();
    }
    const proxy = await startServer({ AUTH_MODE: "header", AUTH_TRUSTED_PROXIES: "172.19.0.5" });
    try {
      assert.doesNotMatch(proxy.text(), /warn AUTH_TRUSTED_PROXIES/);
    } finally {
      await proxy.stop();
    }
  });

  await step("a single proxy address, and none mode, stay quiet", async () => {
    const narrow = await startServer({ AUTH_MODE: "header", AUTH_TRUSTED_PROXIES: "127.0.0.1,172.19.0.2" });
    try {
      assert.doesNotMatch(narrow.text(), /warn AUTH_TRUSTED_PROXIES/);
      const me = await api(narrow.base, "/api/me", { headers: { "x-user-id": "u1" } });
      assert.equal(me.body.id, "u1", "the address is still trusted, only the warning is absent");
    } finally {
      await narrow.stop();
    }
    const none = await startServer({ AUTH_MODE: "none" });
    try {
      assert.doesNotMatch(none.text(), /warn AUTH_TRUSTED_PROXIES/);
    } finally {
      await none.stop();
    }
  });

  /* --------------------------------------------------------- refusing to boot */

  process.stdout.write("\nidentity tests — bad configuration\n");

  await step("an unknown AUTH_MODE refuses to start and names the allowed modes", async () => {
    const bad = await startExpectingExit({ AUTH_MODE: "saml" });
    assert.equal(bad.code, 1);
    assert.match(bad.text(), /AUTH_MODE="saml" is not supported/);
    assert.match(bad.text(), /none, header, oidc/);
  });

  await step("a malformed AUTH_TRUSTED_PROXIES refuses to start", async () => {
    const prefix = await startExpectingExit({ AUTH_MODE: "header", AUTH_TRUSTED_PROXIES: "127.0.0.1/33" });
    assert.equal(prefix.code, 1);
    assert.match(prefix.text(), /AUTH_TRUSTED_PROXIES/);
    const address = await startExpectingExit({ AUTH_MODE: "header", AUTH_TRUSTED_PROXIES: "not-an-ip" });
    assert.equal(address.code, 1);
    assert.match(address.text(), /AUTH_TRUSTED_PROXIES/);
  });
} catch (error) {
  failures.push({ name: "harness", error });
  process.stdout.write(`  ✗ harness\n    ${error?.message || error}\n`);
} finally {
  for (const stop of cleanups.reverse()) await stop();
}

process.stdout.write(`\n${passed} passed, ${failures.length} failed\n`);
if (failures.length) {
  for (const { name, error } of failures) process.stdout.write(`\nFAILED: ${name}\n${error?.stack || error}\n`);
  process.exit(1);
}
