#!/usr/bin/env node
/**
 * scripts/test-room-categories.mjs — categories belong to one room.
 *
 * The catalogue asks the server for one room's groups (`/api/groups?room=`),
 * so a category can only exist in a room and can only be edited there. This
 * suite pins that contract and the migration that gets old data there:
 *
 *   - the pre-rooms shape (global groups, boards without a room) is scoped on
 *     boot: each group lands in the room its boards use, a second room gets its
 *     own copy, a roomless board is filed in the default room, and a backup plus
 *     a journal are written;
 *   - running the migration twice changes nothing (same bytes, same mtimes);
 *   - categories stay per room through the API: creating/renaming one in room A
 *     leaves room B alone, and the same name may exist in both rooms;
 *   - the catalogue page carries the selected room (`/?room=<id>`): its boards
 *     and categories only, with the room marked in the sidebar;
 *   - a viewer who cannot see a room gets no room, no category and no board
 *     from it — through the API or through the page.
 *
 *   node scripts/test-room-categories.mjs
 *
 * Needs the ws package at app/node_modules (the server needs it anyway).
 */

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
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

/* ------------------------------------------------------------------ the box */

const cleanups = [];

async function startServer({ dataDir, env = {} } = {}) {
  const dir = dataDir || (await mkdtemp(join(tmpdir(), "boards-room-categories-")));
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
  ]) {
    delete env0[key];
  }
  const child = spawn(process.execPath, [SERVER], {
    cwd: ROOT,
    env: {
      ...env0,
      HISTORY_EVERY: "1000",
      HISTORY_MIGRATE: "0",
      GALLERY_BUILD: "", // the catalogue is built once by seedOldShape()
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
  let up = false;
  for (let i = 0; i < 80; i += 1) {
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
    throw new Error(`server did not come up:\n${logs.join("")}`);
  }
  return { base, port, dataDir: dir, logs, stop, text: () => logs.join("") };
}

const ROOM_A = "room_aaaaaaaa";
const ROOM_B = "room_bbbbbbbb";
const G_WORK = "grp_11112222";
const G_PRIVATE = "grp_33334444";
const G_UNUSED = "grp_55556666";

/**
 * What a deployment looks like the day rooms ship: rooms already exist (hand
 * written or restored), every category is global, and one board predates rooms
 * altogether.
 */
async function seedOldShape(dataDir) {
  const scene = (title) => ({
    type: "excalidraw",
    version: 2,
    source: "room-categories-test",
    elements: [],
    appState: { name: title },
    files: {},
  });
  const now = "2026-01-01T00:00:00.000Z";
  const boards = [
    // [id, title, roomId, groupId]
    ["board-a", "กระดานห้องเอ", ROOM_A, G_WORK],
    ["board-b", "กระดานห้องบี", ROOM_B, G_WORK],
    ["board-c", "กระดานส่วนตัวบี", ROOM_B, G_PRIVATE],
    ["board-old", "กระดานก่อนมีห้อง", undefined, undefined],
  ];
  for (const [id, title, roomId, groupId] of boards) {
    await mkdir(join(dataDir, id), { recursive: true });
    await writeFile(join(dataDir, id, "scene.excalidraw"), `${JSON.stringify(scene(title), null, 2)}\n`);
    const meta = { title, createdAt: now, updatedAt: now };
    if (roomId) meta.roomId = roomId;
    if (groupId) meta.groupId = groupId;
    await writeFile(join(dataDir, id, "meta.json"), `${JSON.stringify(meta, null, 2)}\n`);
  }
  await writeFile(
    join(dataDir, ".rooms.json"),
    `${JSON.stringify(
      {
        version: 1,
        rooms: [
          {
            id: ROOM_A,
            name: "ทั่วไป",
            color: "violet",
            members: [],
            everyone: true,
            createdAt: now,
            updatedAt: now,
          },
          {
            id: ROOM_B,
            name: "ทีมดีไซน์",
            color: "teal",
            members: [{ userId: "u-bob", role: "owner" }],
            everyone: false,
            createdAt: now,
            updatedAt: now,
          },
        ],
      },
      null,
      2,
    )}\n`,
  );
  await writeFile(
    join(dataDir, ".groups.json"),
    `${JSON.stringify(
      {
        version: 1,
        groups: [
          { id: G_WORK, name: "งาน", color: "blue", createdAt: now, updatedAt: now },
          { id: G_PRIVATE, name: "ส่วนตัว", color: "rose", createdAt: now, updatedAt: now },
          { id: G_UNUSED, name: "ว่าง", color: "green", createdAt: now, updatedAt: now },
        ],
      },
      null,
      2,
    )}\n`,
  );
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
}

const readJson = async (path) => JSON.parse(await readFile(path, "utf8"));

/* ------------------------------------------------------------- identity + api */

const AUTH = { AUTH_MODE: "header", ROOM_ADMIN_ROLE: "boards-admin" };
const headersFor = (id, role) => ({
  "x-user-id": id,
  ...(role ? { "x-user-roles": role } : {}),
});
const ADMIN = headersFor("u-admin", "boards-admin");
const BOB = headersFor("u-bob");
const MALLORY = headersFor("u-mallory");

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

const listGroups = async (base, roomId, headers) => {
  const res = await api(base, `/api/groups?room=${encodeURIComponent(roomId)}`, { headers });
  assert.equal(res.status, 200, `GET groups ${res.status}: ${res.text.slice(0, 200)}`);
  return res.body.groups;
};

const groupNames = (groups) => groups.map((group) => group.name).sort();

/* ----------------------------------------------------------------- the test */

const main = async () => {
  process.stdout.write("room categories\n");
  const box = await startServer({ env: AUTH });
  let base = box.base;
  const dir = box.dataDir;
  await box.stop();
  await seedOldShape(dir);
  const groupsPath = join(dir, ".groups.json");
  const beforeGroups = await readFile(groupsPath, "utf8");
  const boardsBefore = {};
  for (const id of ["board-a", "board-b", "board-c", "board-old"]) {
    boardsBefore[id] = JSON.parse(await readFile(join(dir, id, "meta.json"), "utf8"));
  }

  /* ---- migration: old shape -> one category store per room ---- */
  let boot = await startServer({ dataDir: dir, env: AUTH });

  await step("migration scopes every global category into a room", async () => {
    const store = await readJson(groupsPath);
    assert.equal(store.groups.length, 4, `expected 3 + 1 copy, got ${store.groups.length}`);
    const work = store.groups.find((group) => group.id === G_WORK);
    assert.equal(work.roomId, ROOM_A, "the group used by the default room stays there");
    const workCopy = store.groups.find((group) => group.id !== G_WORK && group.name === "งาน");
    assert.ok(workCopy, "the other room gets its own copy of งาน");
    assert.equal(workCopy.roomId, ROOM_B);
    assert.notEqual(workCopy.id, G_WORK);
    assert.equal(store.groups.find((group) => group.id === G_PRIVATE).roomId, ROOM_B);
    assert.equal(store.groups.find((group) => group.id === G_UNUSED).roomId, ROOM_A, "an unused group falls back to the default room");
    assert.ok(boot.text().includes("group(s) scoped"), "the boot log names the migration");
  });

  await step("migration re-files only the boards that moved rooms", async () => {
    const copy = (await readJson(groupsPath)).groups.find((group) => group.name === "งาน" && group.id !== G_WORK);
    const after = {};
    for (const id of ["board-a", "board-b", "board-c"]) {
      after[id] = await readJson(join(dir, id, "meta.json"));
      assert.equal(after[id].roomId, boardsBefore[id].roomId, `${id} keeps its room`);
    }
    assert.equal(after["board-a"].groupId, G_WORK);
    assert.equal(after["board-b"].groupId, copy.id, "the board in room B points at the copy");
    assert.equal(after["board-c"].groupId, G_PRIVATE);
  });

  await step("a board from before rooms is filed in the default room", async () => {
    const meta = await readJson(join(dir, "board-old", "meta.json"));
    assert.equal(meta.roomId, ROOM_A);
    const journal = await readJson(join(dir, ".roomless-boards-migration.json"));
    assert.deepEqual(journal.boards, [{ id: "board-old", roomId: ROOM_A }]);
  });

  await step("the migration leaves a backup and a journal", async () => {
    const backup = await readJson(join(dir, ".groups.json.bak"));
    assert.equal(backup.groups.length, 3);
    assert.ok(backup.groups.every((group) => !group.roomId), "the backup is the untouched global store");
    const journal = await readJson(join(dir, ".room-categories-migration.json"));
    assert.equal(journal.groups.length, 3);
    assert.deepEqual(
      journal.boards.map((entry) => [entry.id, entry.roomId]),
      [["board-b", ROOM_B]],
      "the journal says which board link was rewritten",
    );
  });

  const firstBytes = await readFile(groupsPath, "utf8");
  const firstStat = await stat(groupsPath);
  await boot.stop();

  await step("a second boot is a no-op: same bytes, same mtime", async () => {
    boot = await startServer({ dataDir: dir, env: AUTH });
    base = boot.base;
    assert.equal(await readFile(groupsPath, "utf8"), firstBytes);
    assert.equal((await stat(groupsPath)).mtimeMs, firstStat.mtimeMs);
    assert.ok(!boot.text().includes("group(s) scoped"), "the second boot does not migrate again");
  });

  await step("the migration is reversible from the journal", async () => {
    // not applied here (the suite keeps using the migrated world); this proves
    // the recorded shape is enough to put every group back and re-point boards
    const journal = await readJson(join(dir, ".room-categories-migration.json"));
    const byId = new Map(journal.groups.map((group) => [group.id, group]));
    assert.equal(byId.get(G_WORK).name, "งาน");
    assert.ok(journal.boards.every((entry) => !byId.has(entry.id) || byId.has(entry.groupId)));
    await writeFile(join(dir, ".groups.json"), `${JSON.stringify({ version: 1, groups: journal.groups }, null, 2)}\n`);
    for (const entry of journal.boards) {
      const meta = await readJson(join(dir, entry.id, "meta.json"));
      await writeFile(join(dir, entry.id, "meta.json"), `${JSON.stringify({ ...meta, groupId: entry.groupId }, null, 2)}\n`);
    }
    const back = await readJson(groupsPath);
    assert.ok(back.groups.every((group) => !group.roomId), "every group is global again");
    assert.equal((await readJson(join(dir, "board-b", "meta.json"))).groupId, G_WORK);
    // and the next boot migrates it again, to the same result
    await boot.stop();
    boot = await startServer({ dataDir: dir, env: AUTH });
    base = boot.base;
    const again = (await readJson(groupsPath)).groups;
    assert.deepEqual(
      again.map((group) => [group.name, group.roomId]),
      JSON.parse(firstBytes).groups.map((group) => [group.name, group.roomId]),
      "re-migrating lands on the same rooms",
    );
    assert.equal(again.length, 4);
  });

  /* ---- categories are per room through the API ---- */
  await step("each room lists only its own categories", async () => {
    assert.deepEqual(groupNames(await listGroups(base, ROOM_A, ADMIN)), ["งาน", "ว่าง"]);
    assert.deepEqual(groupNames(await listGroups(base, ROOM_B, ADMIN)), ["งาน", "ส่วนตัว"]);
    const a = await listGroups(base, ROOM_A, ADMIN);
    const b = await listGroups(base, ROOM_B, ADMIN);
    assert.notEqual(a.find((group) => group.name === "งาน").id, b.find((group) => group.name === "งาน").id);
  });

  await step("creating a category in one room does not touch the other", async () => {
    const beforeB = await listGroups(base, ROOM_B, ADMIN);
    const res = await api(base, "/api/groups", json("POST", { name: "เอเท่านั้น", color: "amber", roomId: ROOM_A }, ADMIN));
    assert.equal(res.status, 201, res.text.slice(0, 200));
    assert.equal(res.body.group.roomId, ROOM_A);
    assert.deepEqual(groupNames(await listGroups(base, ROOM_A, ADMIN)), ["งาน", "ว่าง", "เอเท่านั้น"].sort());
    assert.deepEqual(await listGroups(base, ROOM_B, ADMIN), beforeB, "room B is byte-for-byte unchanged");
  });

  await step("renaming a category in room A leaves room B's same-named one alone", async () => {
    const a = (await listGroups(base, ROOM_A, ADMIN)).find((group) => group.name === "งาน");
    const bBefore = (await listGroups(base, ROOM_B, ADMIN)).find((group) => group.name === "งาน");
    const res = await api(base, `/api/groups/${a.id}`, json("PATCH", { name: "งานเอ" }, ADMIN));
    assert.equal(res.status, 200, res.text.slice(0, 200));
    const bAfter = (await listGroups(base, ROOM_B, ADMIN)).find((group) => group.name === "งาน");
    assert.ok(bAfter, "room B still has its งาน");
    assert.equal(bAfter.name, bBefore.name);
    assert.equal(bAfter.id, bBefore.id);
    assert.equal((await readJson(join(dir, "board-b", "meta.json"))).groupId, bAfter.id, "the board keeps its category");
  });

  await step("a board cannot borrow the other room's category", async () => {
    const bGroup = (await listGroups(base, ROOM_B, ADMIN)).find((group) => group.name === "งาน");
    const res = await api(base, "/api/boards/board-a/meta", json("PATCH", { groupId: bGroup.id }, ADMIN));
    assert.ok(res.status >= 400, `expected a refusal, got ${res.status}`);
    const meta = await readJson(join(dir, "board-a", "meta.json"));
    assert.notEqual(meta.groupId, bGroup.id);
  });

  /* ---- the URL names the room ---- */
  await step("/?room=<id> renders that room's boards and categories", async () => {
    const res = await api(base, `/?room=${ROOM_B}`, { headers: ADMIN });
    assert.equal(res.status, 200);
    const html = res.text;
    assert.ok(html.includes("กระดานห้องบี"), "room B's board is on the page");
    assert.ok(html.includes("กระดานส่วนตัวบี"));
    assert.ok(!html.includes("กระดานห้องเอ"), "room A's board is not");
    assert.ok(!html.includes("กระดานก่อนมีห้อง"));
    assert.ok(html.includes(`data-room="${ROOM_B}"`), "the rail knows room B");
    assert.ok(
      new RegExp(`class="room-row[^"]*"[^>]*aria-current="page"[^>]*data-room="${ROOM_B}"|data-room="${ROOM_B}"[^>]*aria-current="page"`).test(html),
      "room B is the active row",
    );
    assert.ok(!html.includes("เอเท่านั้น"), "room A's new category is not offered here");
  });

  await step("the rail lists the viewer's rooms with their board counts", async () => {
    const res = await api(base, "/?room=" + ROOM_B, { headers: ADMIN });
    const html = res.text;
    assert.ok(html.includes('<aside class="side"'));
    assert.ok(html.includes("ทีมดีไซน์") && html.includes("ทั่วไป"));
    const counts = [...html.matchAll(/class="room-row-count"[^>]*>(\d+)</g)].map((match) => Number(match[1]));
    assert.deepEqual(counts.sort(), [2, 2], "room A has board-a + board-old, room B has two");
  });

  await step("a viewer outside a room sees neither it nor its boards and categories", async () => {
    const rooms = await api(base, "/api/rooms", { headers: MALLORY });
    assert.equal(rooms.status, 200);
    const ids = rooms.body.rooms.map((room) => room.id);
    assert.ok(ids.includes(ROOM_A));
    assert.ok(!ids.includes(ROOM_B), "the private room is not offered");

    const groups = await api(base, `/api/groups?room=${ROOM_B}`, { headers: MALLORY });
    assert.equal(groups.status, 404);
    assert.ok(!groups.text.includes("ส่วนตัว"));

    const page = await api(base, `/?room=${ROOM_B}`, { headers: MALLORY });
    assert.equal(page.status, 200);
    assert.ok(!page.text.includes("กระดานห้องบี"), "no board from the private room");
    assert.ok(!page.text.includes("ทีมดีไซน์"), "not even the room's name");
    assert.ok(!page.text.includes("ส่วนตัว"), "and no category from it");
    assert.ok(!page.text.includes(`data-room="${ROOM_B}"`));

    const boards = await api(base, `/api/boards?room=${ROOM_B}`, { headers: MALLORY });
    assert.equal(boards.status, 404, "the board list refuses the room too");
  });

  await step("the room's owner still sees it, and its own categories", async () => {
    const res = await api(base, `/?room=${ROOM_B}`, { headers: BOB });
    assert.equal(res.status, 200);
    assert.ok(res.text.includes("กระดานห้องบี"));
    assert.deepEqual(groupNames(await listGroups(base, ROOM_B, BOB)), ["งาน", "ส่วนตัว"]);
  });

  await step("an unknown room in the URL falls back to a room the viewer can see", async () => {
    const res = await api(base, "/?room=room_deadbeef", { headers: BOB });
    assert.equal(res.status, 200);
    assert.ok(res.text.includes(`data-room="${ROOM_A}"`), "the default room is rendered");
  });

  await boot.stop();
};

main()
  .catch((error) => {
    failures.push({ name: "the suite itself", error });
    process.stdout.write(`  ✗ ${error?.stack || error}\n`);
  })
  .finally(async () => {
    for (const cleanup of cleanups.reverse()) await cleanup().catch(() => {});
    const total = passed + failures.length;
    process.stdout.write(`\n${passed} passed, ${failures.length} failed (${total} checks)\n`);
    if (failures.length) process.exitCode = 1;
  });
