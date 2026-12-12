#!/usr/bin/env node
/**
 * scripts/test-tags-api.mjs — the HTTP contract of the per-room tag routes.
 *
 * One room with an owner, a member (the "viewer") and a stranger, plus one
 * board. Checks the routes the catalogue uses:
 *
 *   GET    /api/rooms/:id/tags            a room starts with no tags
 *   POST   /api/rooms/:id/tags            create, empty name 400
 *   PATCH  /api/rooms/:id/tags/:tagId     rename, recolour, reorder
 *   DELETE /api/rooms/:id/tags/:tagId     owner only — a member gets 403
 *   POST   /api/boards/:id/tags           own tag on a board
 *   DELETE /api/boards/:id/tags/:tagId    removes an own tag
 *   POST   /api/boards/:id/tags/swap      swaps one own tag for another
 *
 * A room a caller cannot see answers 404, never 403, so existence does not leak.
 * Needs app/node_modules (Prisma client and the migration CLI).
 *
 *   node scripts/test-tags-api.mjs
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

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

const ROOM = "room_aaaabbbb";
const OTHER = "room_ccccdddd";
const BOARD = "board-tags";
const OWNER = { "x-user-id": "u-owner" };
const MEMBER = { "x-user-id": "u-member" };
const STRANGER = { "x-user-id": "u-stranger" };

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
  return { status: res.status, body };
};
const post = (base, path, body, headers) =>
  api(base, path, {
    method: "POST",
    headers: { "content-type": "application/json", ...(headers || {}) },
    body: JSON.stringify(body || {}),
  });
const patch = (base, path, body, headers) =>
  api(base, path, {
    method: "PATCH",
    headers: { "content-type": "application/json", ...(headers || {}) },
    body: JSON.stringify(body || {}),
  });

async function seed(dataDir) {
  const stamp = "2026-01-01T00:00:00.000Z";
  await writeFile(
    join(dataDir, ".rooms.json"),
    `${JSON.stringify(
      {
        version: 1,
        rooms: [
          {
            id: ROOM,
            name: "ห้องทดสอบ",
            color: "violet",
            everyone: false,
            members: [
              { userId: "u-owner", role: "owner", addedAt: stamp },
              { userId: "u-member", role: "member", addedAt: stamp },
            ],
            createdAt: stamp,
            updatedAt: stamp,
          },
          {
            id: OTHER,
            name: "ห้องอื่น",
            color: "rose",
            everyone: false,
            members: [{ userId: "u-owner", role: "owner", addedAt: stamp }],
            createdAt: stamp,
            updatedAt: stamp,
          },
        ],
      },
      null,
      2,
    )}\n`,
  );
  await mkdir(join(dataDir, BOARD), { recursive: true });
  await writeFile(
    join(dataDir, BOARD, "scene.excalidraw"),
    `${JSON.stringify({ type: "excalidraw", version: 2, elements: [], appState: {}, files: {} }, null, 2)}\n`,
  );
  await writeFile(
    join(dataDir, BOARD, "meta.json"),
    `${JSON.stringify({ title: "กระดานทดสอบ", roomId: ROOM }, null, 2)}\n`,
  );
}

const root = await mkdtemp(join(tmpdir(), "boards-tags-api-"));
const cleanups = [];
async function start() {
  const dataDir = await mkdtemp(join(tmpdir(), "boards-tags-api-data-"));
  await seed(dataDir);
  const port = await freePort();
  const env = { ...process.env };
  for (const key of ["AUTH_MODE", "AUTH_REQUIRED", "AUTH_HEADER_ID", "ALLOWED_ORIGINS"]) delete env[key];
  const child = spawn(process.execPath, [SERVER], {
    cwd: ROOT,
    env: {
      ...env,
      AUTH_MODE: "header",
      AUTH_HEADER_ID: "x-user-id",
      GALLERY_BUILD: "",
      PORT: String(port),
      DATA_DIR: dataDir,
      APP_DIR: join(dataDir, "app"),
      GALLERY_DIR: join(dataDir, "gallery"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const logs = [];
  child.stdout.on("data", (chunk) => logs.push(String(chunk)));
  child.stderr.on("data", (chunk) => logs.push(String(chunk)));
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
  for (let i = 0; i < 120; i += 1) {
    try {
      if ((await fetch(`${base}/api/health`)).ok) return { base, logs };
    } catch {
      /* booting */
    }
    await sleep(100);
  }
  throw new Error(`server did not boot:\n${logs.join("")}`);
}

try {
  await mkdir(root, { recursive: true });
  const { base } = await start();

  let todo = null;
  let doing = null;
  let done = null;
  await step("room tags: a room starts with no tags, and creating three keeps a deterministic order", async () => {
    const res = await api(base, `/api/rooms/${ROOM}/tags`, { headers: OWNER });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.tags, [], "ToDo/InProgress/Done are statuses now, not tags");
    for (const [name, color] of [["ToDo", "slate"], ["InProgress", "amber"], ["Done", "teal"]]) {
      const made = await post(base, `/api/rooms/${ROOM}/tags`, { name, color }, OWNER);
      assert.equal(made.status, 201);
    }
    const listed = await api(base, `/api/rooms/${ROOM}/tags`, { headers: OWNER });
    assert.deepEqual(
      listed.body.tags.map((tag) => tag.name),
      ["ToDo", "InProgress", "Done"],
    );
    [todo, doing, done] = listed.body.tags;
    assert.deepEqual(
      listed.body.tags.map((tag) => tag.kanban),
      [false, false, false],
      "a tag is not a Kanban column unless someone says so",
    );
  });

  await step("room tags: a member may read them", async () => {
    assert.equal((await api(base, `/api/rooms/${ROOM}/tags`, { headers: MEMBER })).status, 200);
  });

  await step("room tags: a stranger gets 404, not a leaking 403", async () => {
    assert.equal((await api(base, `/api/rooms/${ROOM}/tags`, { headers: STRANGER })).status, 404);
  });

  let review = null;
  await step("room tags: a member creates a tag", async () => {
    const res = await post(base, `/api/rooms/${ROOM}/tags`, { name: "รีวิว", color: "teal" }, MEMBER);
    assert.equal(res.status, 201);
    assert.equal(res.body.tag.name, "รีวิว");
    assert.equal(res.body.tag.color, "teal");
    assert.equal(res.body.tag.kanban, false, "a new tag starts outside Kanban");
    review = res.body.tag;
  });

  await step("room tags: an empty name is a 400", async () => {
    assert.equal((await post(base, `/api/rooms/${ROOM}/tags`, { name: "  ", color: "blue" }, MEMBER)).status, 400);
  });

  await step("room tags: a member renames, recolours and reorders", async () => {
    const res = await patch(
      base,
      `/api/rooms/${ROOM}/tags/${review.id}`,
      { name: "รีวิวละเอียด", color: "amber", order: 0 },
      MEMBER,
    );
    assert.equal(res.status, 200);
    assert.equal(res.body.tag.name, "รีวิวละเอียด");
    assert.equal(res.body.tag.color, "amber");
    review = res.body.tag;
  });

  await step("room tags: a member toggles a tag as a Kanban column", async () => {
    const res = await patch(base, `/api/rooms/${ROOM}/tags/${review.id}`, { kanban: true }, MEMBER);
    assert.equal(res.status, 200);
    assert.equal(res.body.tag.kanban, true);
    review = res.body.tag;
    const listed = await api(base, `/api/rooms/${ROOM}/tags`, { headers: MEMBER });
    assert.equal(listed.body.tags.find((tag) => tag.id === review.id).kanban, true);
  });

  await step("room tags: the Kanban flag goes back off and survives a rename", async () => {
    const off = await patch(base, `/api/rooms/${ROOM}/tags/${review.id}`, { kanban: false }, MEMBER);
    assert.equal(off.body.tag.kanban, false);
    const renamed = await patch(base, `/api/rooms/${ROOM}/tags/${review.id}`, { name: "รีวิวสุดท้าย" }, MEMBER);
    assert.equal(renamed.body.tag.name, "รีวิวสุดท้าย");
    assert.equal(renamed.body.tag.kanban, false, "a rename must not resurrect the column flag");
  });

  await step("room tags: only the owner deletes (member 403)", async () => {
    assert.equal((await api(base, `/api/rooms/${ROOM}/tags/${review.id}`, { method: "DELETE", headers: MEMBER })).status, 403);
    const gone = await api(base, `/api/rooms/${ROOM}/tags/${review.id}`, { method: "DELETE", headers: OWNER });
    assert.equal(gone.status, 200);
    assert.equal((await api(base, `/api/rooms/${ROOM}/tags`, { headers: OWNER })).body.tags.some((tag) => tag.id === review.id), false);
  });

  let urgent = null;
  await step("room tags: a tag from another room cannot attach", async () => {
    urgent = (await post(base, `/api/rooms/${ROOM}/tags`, { name: "ด่วน", color: "rose" }, MEMBER)).body.tag;
    const foreign = await api(base, `/api/rooms/${OTHER}/tags`, { headers: OWNER });
    const foreignTag = (await post(base, `/api/rooms/${OTHER}/tags`, { name: "อื่น", color: "blue" }, OWNER)).body.tag;
    assert.equal(foreign.status, 200);
    assert.equal((await post(base, `/api/boards/${BOARD}/tags`, { tagId: foreignTag.id }, MEMBER)).status, 409);
  });

  await step("board tags: adding and listing an own tag", async () => {
    const added = await post(base, `/api/boards/${BOARD}/tags`, { tagId: todo.id }, MEMBER);
    assert.equal(added.status, 200);
    assert.equal(added.body.tags.some((tag) => tag.id === todo.id && tag.source === "board"), true);
    const listed = await api(base, `/api/boards/${BOARD}/meta`, { headers: MEMBER });
    assert.equal(listed.status, 200);
    assert.equal(listed.body.tagDetails.some((tag) => tag.id === todo.id), true);
  });

  await step("board tags: two tags sit on one board, each sourced on the board", async () => {
    const added = await post(base, `/api/boards/${BOARD}/tags`, { tagId: doing.id }, MEMBER);
    assert.equal(added.status, 200);
    const listed = await api(base, `/api/boards/${BOARD}/meta`, { headers: MEMBER });
    const own = listed.body.tagDetails.find((tag) => tag.id === doing.id);
    assert.equal(own.source, "board");
    assert.equal(own.sourceId, BOARD);
  });

  await step("board tags: a removed own tag is gone afterwards", async () => {
    const res = await api(base, `/api/boards/${BOARD}/tags/${doing.id}`, { method: "DELETE", headers: MEMBER });
    assert.equal(res.status, 200);
    const listed = await api(base, `/api/boards/${BOARD}/meta`, { headers: MEMBER });
    assert.equal(listed.body.tagDetails.some((tag) => tag.id === doing.id), false);
    assert.equal(listed.body.tagDetails.some((tag) => tag.id === todo.id), true);
    await post(base, `/api/boards/${BOARD}/tags`, { tagId: doing.id }, MEMBER);
  });

  await step("board tags: swap keeps the other tags and moves one", async () => {
    const before = (await api(base, `/api/boards/${BOARD}/meta`, { headers: MEMBER })).body.tagDetails;
    assert.equal(before.some((tag) => tag.id === urgent.id), false);
    const swapped = await post(base, `/api/boards/${BOARD}/tags/swap`, { from: todo.id, to: urgent.id }, MEMBER);
    assert.equal(swapped.status, 200);
    const ids = swapped.body.tags.map((tag) => tag.id);
    assert.equal(ids.includes(urgent.id), true);
    assert.equal(ids.includes(todo.id), false);
    assert.equal(ids.includes(doing.id), true, "the board's other tag must survive");
  });

  await step("board tags: a stranger cannot change a board", async () => {
    assert.equal((await post(base, `/api/boards/${BOARD}/tags`, { tagId: done.id }, STRANGER)).status, 404);
  });
} catch (error) {
  failures.push({ name: "harness", error });
  console.error(error.stack || error);
} finally {
  for (const stop of cleanups.reverse()) {
    try {
      await stop();
    } catch {
      /* already gone */
    }
  }
  await rm(root, { recursive: true, force: true }).catch(() => {});
}

console.log(`\n${passed}/${passed + failures.length} checks passed`);
if (failures.length) process.exitCode = 1;
