#!/usr/bin/env node
/**
 * scripts/test-groups.mjs — end-to-end tests for the board groups API.
 *
 * Built-in test runner: `node scripts/test-groups.mjs` runs the same tests as
 * `node --test scripts/test-groups.mjs`. The suite spawns app/server.mjs on a
 * random port with a throwaway DATA_DIR/GALLERY_DIR under the system temp
 * folder, so it never touches the live container or gallery/scenes.
 *
 * Uses only Node built-ins (fetch is global since Node 22), so it needs no
 * dependencies and does not read node_modules.
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { after, before, test } from "node:test";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = resolve(fileURLToPath(import.meta.url), "..");
const ROOT = resolve(HERE, "..");
const SERVER = join(ROOT, "app", "server.mjs");

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

async function freePort() {
  return new Promise((ok, no) => {
    const probe = createServer();
    probe.on("error", no);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => ok(port));
    });
  });
}

/* ------------------------------------------------------------------- harness */

let dataDir = "";
let server = null;
let base = "";
let defaultRoom = ""; // the room every board and group lands in without one named
const logs = [];

const groupFile = () => join(dataDir, ".groups.json");
const savedGroups = async () => JSON.parse(await readFile(groupFile(), "utf8")).groups;
const savedMeta = async (id) => JSON.parse(await readFile(join(dataDir, id, "meta.json"), "utf8"));

/** One API call; `body` may be an object (JSON-encoded) or a raw string. */
const call = async (path, { method = "GET", body } = {}) => {
  const res = await fetch(base + path, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  return { status: res.status, body: parsed };
};

const patchMeta = (id, body) => call(`/api/boards/${encodeURIComponent(id)}/meta`, { method: "PATCH", body });

before(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "boards-groups-test-"));
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;

  server = spawn(process.execPath, [SERVER], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      DATA_DIR: dataDir,
      APP_DIR: join(dataDir, "app"),
      GALLERY_DIR: join(dataDir, "gallery"),
      HISTORY_KEEP: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout.on("data", (chunk) => logs.push(chunk.toString()));
  server.stderr.on("data", (chunk) => logs.push(chunk.toString()));

  for (let i = 0; i < 60; i += 1) {
    try {
      if ((await fetch(`${base}/api/health`)).ok) {
        defaultRoom = (await (await fetch(`${base}/api/rooms`)).json()).rooms[0]?.id || "";
        process.stdout.write(`groups API tests — ${base}, DATA_DIR=${dataDir}\n`);
        return;
      }
    } catch {
      /* not listening yet */
    }
    await sleep(100);
  }
  throw new Error(`server did not start:\n${logs.join("")}`);
});

after(async () => {
  if (server && server.exitCode === null) {
    server.kill("SIGTERM");
    await Promise.race([new Promise((ok) => server.once("exit", ok)), sleep(2000)]);
    if (server.exitCode === null) server.kill("SIGKILL");
  }
  if (dataDir) await rm(dataDir, { recursive: true, force: true });
});

/* --------------------------------------------------------------------- tests */

test("groups API", async (t) => {
  const ids = { groupA: "", groupB: "", board: "" };

  await t.test("GET /api/groups — empty list, and a read never creates the file", async () => {
    const res = await call("/api/groups");
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { groups: [] });
    await assert.rejects(stat(groupFile()), "reading groups must not create .groups.json");
  });

  await t.test("POST /api/groups — 201, grp_ id, trimmed name, default colour", async () => {
    const res = await call("/api/groups", { method: "POST", body: { name: "  ลูกค้า  " } });
    assert.equal(res.status, 201);
    const group = res.body.group;
    assert.deepEqual(
      Object.keys(group),
      ["id", "name", "color", "roomId", "createdAt", "updatedAt"],
      "no count on a write",
    );
    assert.equal(group.roomId, defaultRoom);
    assert.match(group.id, /^grp_[0-9a-f]{8}$/);
    assert.equal(group.name, "ลูกค้า");
    assert.equal(group.color, "violet");
    assert.equal(group.createdAt, group.updatedAt);
    assert.ok(!Number.isNaN(Date.parse(group.createdAt)), "createdAt is an ISO date");
    ids.groupA = group.id;

    const saved = JSON.parse(await readFile(groupFile(), "utf8"));
    assert.equal(saved.version, 1);
    assert.deepEqual(saved.groups, [group]);
  });

  await t.test("POST /api/groups — explicit colour is kept, groups append in order", async () => {
    const res = await call("/api/groups", { method: "POST", body: { name: "Design", color: "blue" } });
    assert.equal(res.status, 201);
    assert.equal(res.body.group.color, "blue");
    ids.groupB = res.body.group.id;

    const list = await call("/api/groups");
    assert.deepEqual(
      list.body.groups.map((group) => [group.name, group.color]),
      [
        ["ลูกค้า", "violet"],
        ["Design", "blue"],
      ],
    );
  });

  await t.test("POST /api/groups — duplicate name → 409 (case-insensitive, trimmed)", async () => {
    assert.equal((await call("/api/groups", { method: "POST", body: { name: "ลูกค้า" } })).status, 409);
    assert.equal((await call("/api/groups", { method: "POST", body: { name: "  design " } })).status, 409);
    assert.equal((await savedGroups()).length, 2);
  });

  await t.test("POST /api/groups — bad input → 400", async () => {
    const cases = [
      { name: "Pink group", color: "pink" }, // unknown colour
      { name: "" }, // empty name
      { name: "   " }, // whitespace-only name
      { name: "ก".repeat(41) }, // too long
      { name: 42 }, // not a string
      { color: "blue" }, // no name at all
      "{not json", // not JSON
      "[]", // not an object
    ];
    for (const body of cases) {
      const res = await call("/api/groups", { method: "POST", body });
      assert.equal(res.status, 400, `expected 400 for ${JSON.stringify(body)}`);
    }
    assert.equal((await savedGroups()).length, 2);
  });

  await t.test("POST /api/groups — 40 characters is still fine", async () => {
    const res = await call("/api/groups", { method: "POST", body: { name: "x".repeat(40) } });
    assert.equal(res.status, 201);
    assert.equal([...res.body.group.name].length, 40);
    assert.equal((await call(`/api/groups/${res.body.group.id}`, { method: "DELETE" })).status, 200);
  });

  await t.test("GET /api/groups — count is 0 while no board is filed", async () => {
    const res = await call("/api/groups");
    assert.equal(res.status, 200);
    for (const group of res.body.groups) {
      assert.deepEqual(Object.keys(group), ["id", "name", "color", "roomId", "createdAt", "updatedAt", "count"]);
      assert.equal(group.count, 0);
    }
  });

  await t.test("PATCH /api/groups/:id — rename and recolour", async () => {
    const res = await call(`/api/groups/${ids.groupA}`, {
      method: "PATCH",
      body: { name: "ลูกค้า VIP", color: "amber" },
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.group.name, "ลูกค้า VIP");
    assert.equal(res.body.group.color, "amber");
    assert.ok(!("count" in res.body.group));
    assert.equal((await savedGroups()).find((group) => group.id === ids.groupA).name, "ลูกค้า VIP");
  });

  await t.test("PATCH /api/groups/:id — 409 duplicate, 404 unknown, 400 bad input", async () => {
    assert.equal((await call(`/api/groups/${ids.groupA}`, { method: "PATCH", body: { name: "design" } })).status, 409);
    assert.equal((await call("/api/groups/grp_00000000", { method: "PATCH", body: { name: "Nope" } })).status, 404);
    assert.equal((await call(`/api/groups/${ids.groupA}`, { method: "PATCH", body: { color: "pink" } })).status, 400);
    assert.equal((await call(`/api/groups/${ids.groupA}`, { method: "PATCH", body: { nope: true } })).status, 400);
    assert.equal((await call(`/api/groups/${ids.groupA}`, { method: "PATCH", body: { name: "" } })).status, 400);
  });

  await t.test("PATCH /api/boards/:id/meta — groupId files the board, count becomes 1", async () => {
    const created = await call("/api/boards", { method: "POST", body: { name: "groups-board" } });
    assert.equal(created.status, 201);
    ids.board = created.body.id;
    assert.equal((await patchMeta(ids.board, { title: "Board in a group" })).status, 200);

    const res = await patchMeta(ids.board, { groupId: ids.groupA });
    assert.equal(res.status, 200);
    // the meta response echoes the membership so a card can render without a second call
    assert.deepEqual(res.body, {
      id: ids.board,
      title: "Board in a group",
      subtitle: "",
      tags: [],
      groupId: ids.groupA,
      groupIds: [ids.groupA],
      roomId: defaultRoom,
      type: "excalidraw",
    });
    // one key holds the membership now: no groupIds array on disk
    assert.deepEqual(await savedMeta(ids.board), {
      title: "Board in a group",
      groupId: ids.groupA,
      roomId: defaultRoom,
    });

    // and the board list carries it too, so the catalogue needs one request
    const boards = await call("/api/boards");
    const listed = boards.body.boards.find((board) => board.id === ids.board);
    assert.equal(listed.groupId, ids.groupA);
    assert.deepEqual(listed.groupIds, [ids.groupA]);

    const list = await call("/api/groups");
    assert.equal(list.body.groups.find((group) => group.id === ids.groupA).count, 1);
    assert.equal(list.body.groups.find((group) => group.id === ids.groupB).count, 0);
  });

  await t.test("PATCH /api/boards/:id/meta — a title-only patch keeps the group", async () => {
    const res = await patchMeta(ids.board, { title: "Renamed, still filed" });
    assert.equal(res.status, 200);
    assert.equal(res.body.title, "Renamed, still filed");
    assert.deepEqual(await savedMeta(ids.board), {
      title: "Renamed, still filed",
      groupId: ids.groupA,
      roomId: defaultRoom,
    });
  });

  await t.test("PATCH /api/boards/:id/meta — unknown/malformed groupId is refused", async () => {
    const malformed = await patchMeta(ids.board, { groupId: "not-a-group" });
    assert.equal(malformed.status, 400);
    const unknown = await patchMeta(ids.board, { groupId: "grp_00000000" });
    assert.equal(unknown.status, 404);
    assert.equal((await patchMeta(ids.board, { groupId: 42 })).status, 400);
    // refused writes change nothing
    assert.deepEqual(await savedMeta(ids.board), {
      title: "Renamed, still filed",
      groupId: ids.groupA,
      roomId: defaultRoom,
    });
  });

  await t.test("PATCH /api/boards/:id/meta — null and \"\" ungroup the board", async () => {
    let res = await patchMeta(ids.board, { groupId: null });
    assert.equal(res.status, 200);
    assert.deepEqual(await savedMeta(ids.board), {
      title: "Renamed, still filed",
      groupId: null,
      roomId: defaultRoom,
    });
    assert.equal((await call("/api/groups")).body.groups.find((group) => group.id === ids.groupA).count, 0);

    await patchMeta(ids.board, { groupId: ids.groupA });
    res = await patchMeta(ids.board, { groupId: "" });
    assert.equal(res.status, 200);
    assert.equal((await savedMeta(ids.board)).groupId, null);

    await patchMeta(ids.board, { groupId: ids.groupA });
    res = await patchMeta(ids.board, { groupId: "   " });
    assert.equal(res.status, 200);
    assert.equal((await savedMeta(ids.board)).groupId, null);
  });

  await t.test("DELETE /api/groups/:id — boards go back to ungrouped, moved counts them", async () => {
    assert.equal((await patchMeta(ids.board, { groupId: ids.groupA })).status, 200);

    const res = await call(`/api/groups/${ids.groupA}`, { method: "DELETE" });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { deleted: ids.groupA, moved: 1 });
    // only groupId changes: the title (and any other key) stays untouched
    assert.deepEqual(await savedMeta(ids.board), {
      title: "Renamed, still filed",
      groupId: null,
      roomId: defaultRoom,
    });
    assert.deepEqual(
      (await call("/api/groups")).body.groups.map((group) => group.name),
      ["Design"],
    );
    assert.equal((await call(`/api/groups/${ids.groupA}`, { method: "DELETE" })).status, 404);
  });

  await t.test("a corrupt .groups.json reads as zero groups and the server keeps answering", async () => {
    await writeFile(groupFile(), '{"version":1,"groups":[{"id":"grp_');
    const res = await call("/api/groups");
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { groups: [] });
    assert.equal((await call("/api/health")).status, 200);
    await sleep(100); // let the warning reach the pipe
    assert.match(logs.join(""), /groups file is not valid JSON/);

    // a write heals the file
    const created = await call("/api/groups", { method: "POST", body: { name: "Recovered" } });
    assert.equal(created.status, 201);
    assert.deepEqual(
      (await call("/api/groups")).body.groups.map((group) => group.name),
      ["Recovered"],
    );
  });

  await t.test("other methods → 405", async () => {
    assert.equal((await call("/api/groups", { method: "PUT" })).status, 405);
    assert.equal((await call(`/api/groups/${ids.groupB}`)).status, 405);
  });
});

/* ------------------------------------------------------------ single group */

/*
 * One board, one หมวดหมู่. Every check below drives the real HTTP API; the
 * sidecar and the list endpoint are re-read each time so a shape change cannot
 * hide behind a cached response.
 */
test("a board lives in one group", async (t) => {
  const ids = { a: "", b: "", one: "", two: "" };

  /** Board as `/api/boards` reports it (the shape the catalogue renders). */
  const listed = async (boardId) => (await call("/api/boards")).body.boards.find((board) => board.id === boardId);
  const countOf = async (groupId) =>
    (await call("/api/groups")).body.groups.find((group) => group.id === groupId)?.count;
  const newBoard = async (name) => {
    const res = await call("/api/boards", { method: "POST", body: { name } });
    assert.equal(res.status, 201);
    return res.body.id;
  };

  await t.test("setup — two groups, two boards", async () => {
    ids.a = (await call("/api/groups", { method: "POST", body: { name: "Single A" } })).body.group.id;
    ids.b = (await call("/api/groups", { method: "POST", body: { name: "Single B", color: "teal" } })).body.group.id;
    ids.one = await newBoard("single-one");
    ids.two = await newBoard("single-two");
    assert.match(ids.a, /^grp_[0-9a-f]{8}$/);
    assert.notEqual(ids.a, ids.b);
  });

  await t.test("a fresh board has groupId: null and groupIds: []", async () => {
    const board = await listed(ids.one);
    assert.deepEqual(board.groupIds, []);
    assert.equal(board.groupId, null);
    // the scene stays a pure Excalidraw document — membership rides on the list
    // and the meta endpoint, never inside the file a client saves back
    const scene = await call(`/api/boards/${encodeURIComponent(ids.one)}`);
    assert.equal(scene.status, 200);
    assert.equal("groupIds" in scene.body, false);
    assert.equal("groupId" in scene.body, false);
    assert.deepEqual(scene.body.elements, []);
    assert.equal(scene.body.type, "excalidraw");
  });

  await t.test("PATCH { groupId } files the board in exactly that group", async () => {
    const res = await patchMeta(ids.one, { groupId: ids.a });
    assert.equal(res.status, 200);
    assert.equal(res.body.groupId, ids.a);
    assert.deepEqual(res.body.groupIds, [ids.a], "groupIds mirrors the one membership for older cards");

    const board = await listed(ids.one);
    assert.equal(board.groupId, ids.a);
    assert.deepEqual(board.groupIds, [ids.a]);
    assert.equal(await countOf(ids.a), 1);
    assert.equal(await countOf(ids.b), 0);

    // the meta endpoint carries it too (the scene document does not)
    assert.equal((await call(`/api/boards/${encodeURIComponent(ids.one)}/meta`)).body.groupId, ids.a);
    assert.equal("groupIds" in (await call(`/api/boards/${encodeURIComponent(ids.one)}`)).body, false);

    // on disk a single key, no array left behind
    assert.deepEqual(await savedMeta(ids.one), { groupId: ids.a, roomId: defaultRoom });
  });

  await t.test("PATCH { groupId: B } replaces A — a board never holds two", async () => {
    const res = await patchMeta(ids.one, { groupId: ids.b });
    assert.equal(res.status, 200);
    assert.equal(res.body.groupId, ids.b);
    assert.deepEqual(res.body.groupIds, [ids.b], "A must be gone, not kept next to B");
    assert.equal(await countOf(ids.a), 0);
    assert.equal(await countOf(ids.b), 1);
    assert.deepEqual(await savedMeta(ids.one), { groupId: ids.b, roomId: defaultRoom });
  });

  await t.test("the older { groupIds: [id] } shape still works", async () => {
    const res = await patchMeta(ids.two, { groupIds: [ids.a] });
    assert.equal(res.status, 200);
    assert.equal(res.body.groupId, ids.a);
    assert.deepEqual(await savedMeta(ids.two), { groupId: ids.a, roomId: defaultRoom });
    assert.equal(await countOf(ids.a), 1);
    assert.equal(await countOf(ids.b), 1);
  });

  await t.test("two ids are refused — 400 and nothing changes", async () => {
    const res = await patchMeta(ids.one, { groupIds: [ids.a, ids.b] });
    assert.equal(res.status, 400);
    assert.equal(res.body.error, 'a board holds one group: send at most one id in "groupIds"');
    assert.equal((await listed(ids.one)).groupId, ids.b, "B is still the board's group");
    assert.deepEqual(await savedMeta(ids.one), { groupId: ids.b, roomId: defaultRoom });
    // the duplicate spelling of one id is still one id
    const dup = await patchMeta(ids.one, { groupIds: [ids.a, ids.a] });
    assert.equal(dup.status, 400);
  });

  await t.test("PATCH { groupIds: [] } and { groupId: null } both clear it", async () => {
    let res = await patchMeta(ids.two, { groupIds: [] });
    assert.equal(res.status, 200);
    assert.equal(res.body.groupId, null);
    assert.deepEqual(res.body.groupIds, []);
    assert.equal((await listed(ids.two)).groupId, null);
    assert.deepEqual(await savedMeta(ids.two), { groupId: null, roomId: defaultRoom });

    assert.equal((await patchMeta(ids.two, { groupId: ids.a })).status, 200);
    res = await patchMeta(ids.two, { groupId: null });
    assert.equal(res.status, 200);
    assert.equal(res.body.groupId, null);
    assert.equal(await countOf(ids.a), 0, "neither board is in A any more");
  });

  await t.test("an unknown id is a 404 and changes nothing", async () => {
    const res = await patchMeta(ids.two, { groupId: "grp_nope" });
    assert.equal(res.status, 400, "not a well-formed id: refused before it is looked up");
    const unknown = await patchMeta(ids.two, { groupId: "grp_deadbeef" });
    assert.equal(unknown.status, 404);
    assert.equal(unknown.body.error, "group not found: grp_deadbeef");
    const arrayUnknown = await patchMeta(ids.two, { groupIds: ["grp_deadbeef"] });
    assert.equal(arrayUnknown.status, 404);
    assert.equal((await listed(ids.two)).groupId, null);
  });

  await t.test("bad bodies are 400 and change nothing", async () => {
    assert.equal((await patchMeta(ids.one, { groupIds: "A" })).status, 400);
    assert.equal((await patchMeta(ids.one, { groupIds: [42] })).status, 400);
    assert.equal((await patchMeta(ids.one, { groupId: 42 })).status, 400);

    const both = await patchMeta(ids.one, { groupIds: [ids.a], groupId: ids.b });
    assert.equal(both.status, 400);
    assert.equal(both.body.error, "send either groupIds or groupId");

    const arrayMessage = await patchMeta(ids.one, { groupIds: "A" });
    assert.equal(arrayMessage.body.error, 'expected "groupIds" to be an array of strings');

    assert.equal((await listed(ids.one)).groupId, ids.b);
    assert.deepEqual(await savedMeta(ids.one), { groupId: ids.b, roomId: defaultRoom });
  });

  await t.test("deleting a group moves its boards to ไม่มีหมวดหมู่", async () => {
    assert.equal((await patchMeta(ids.one, { groupId: ids.b })).status, 200);
    assert.equal((await patchMeta(ids.two, { groupId: ids.b })).status, 200);

    const res = await call(`/api/groups/${ids.b}`, { method: "DELETE" });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { deleted: ids.b, moved: 2 }, "both boards were filed under B");

    for (const id of [ids.one, ids.two]) {
      const board = await listed(id);
      assert.equal(board.groupId, null);
      assert.deepEqual(board.groupIds, []);
      const saved = await savedMeta(id);
      assert.deepEqual(saved, { groupId: null, roomId: defaultRoom });
      assert.ok(!JSON.stringify(saved).includes(ids.b), "the dead id must not stay in the sidecar");
    }

    // nothing anywhere still mentions the dead group
    const listedIds = (await call("/api/boards")).body.boards.flatMap((entry) => entry.groupIds);
    assert.ok(!listedIds.includes(ids.b), `dead id leaked into /api/boards: ${JSON.stringify(listedIds)}`);
    assert.ok(!(await call("/api/groups")).body.groups.some((group) => group.id === ids.b));
  });

  await t.test("a hand-written { groupId } sidecar is read and kept as is", async () => {
    const id = await newBoard("hand-written");
    await writeFile(join(dataDir, id, "meta.json"), `${JSON.stringify({ groupId: ids.a }, null, 2)}\n`);

    const board = await listed(id);
    assert.equal(board.groupId, ids.a);
    assert.deepEqual(board.groupIds, [ids.a]);

    const res = await patchMeta(id, { title: "Legacy sidecar" });
    assert.equal(res.status, 200);
    assert.equal(res.body.groupId, ids.a);
    assert.deepEqual(await savedMeta(id), { title: "Legacy sidecar", groupId: ids.a, roomId: defaultRoom });
  });

  await t.test("a hand-written { groupIds: [...] } sidecar keeps its first live id", async () => {
    const id = await newBoard("array-sidecar");
    await writeFile(
      join(dataDir, id, "meta.json"),
      `${JSON.stringify({ title: "Array", groupIds: ["grp_deadbeef", ids.a] }, null, 2)}\n`,
    );

    const board = await listed(id);
    assert.equal(board.groupId, ids.a, "the first id that still exists wins");
    assert.deepEqual(board.groupIds, [ids.a]);

    // the next write rewrites the sidecar in the one-group shape
    assert.equal((await patchMeta(id, { title: "Array, rewritten" })).status, 200);
    const saved = await savedMeta(id);
    assert.deepEqual(saved, { title: "Array, rewritten", groupId: ids.a, roomId: defaultRoom });
    assert.ok(!JSON.stringify(saved).includes("grp_deadbeef"), "the stale id must not come back on disk");
    assert.ok(!JSON.stringify(saved).includes("groupIds"), "the array shape is gone after a write");
  });

  await t.test("a sidecar of only dead ids reads as no group", async () => {
    const id = await newBoard("stale-sidecar");
    await writeFile(
      join(dataDir, id, "meta.json"),
      `${JSON.stringify({ title: "Stale", groupIds: ["grp_deadbeef"], groupId: "grp_feedface" }, null, 2)}\n`,
    );

    const board = await listed(id);
    assert.equal(board.groupId, null);
    assert.deepEqual(board.groupIds, []);

    assert.equal((await patchMeta(id, { title: "Stale, rewritten" })).status, 200);
    const saved = await savedMeta(id);
    assert.deepEqual(saved, { title: "Stale, rewritten", roomId: defaultRoom });
  });
});

/* ---------------------------------------------------------------- migration */

/*
 * The many-to-many release wrote `groupIds: [...]` into sidecars. Booting the
 * single-group server must trim each board to the one group it keeps, say so in
 * one line, and touch nothing on the second boot.
 */
test("boot migration trims many-to-many sidecars", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "boards-groups-migrate-"));
  const groupA = "grp_aaaaaaaa";
  const groupB = "grp_bbbbbbbb";
  const written = {};

  const start = async () => {
    const port = await freePort();
    const logs = [];
    const child = spawn(process.execPath, [SERVER], {
      cwd: ROOT,
      env: {
        ...process.env,
        PORT: String(port),
        DATA_DIR: dir,
        APP_DIR: join(dir, "app"),
        GALLERY_DIR: join(dir, "gallery"),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.on("data", (chunk) => logs.push(chunk.toString()));
    child.stderr.on("data", (chunk) => logs.push(chunk.toString()));
    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 80; i += 1) {
      try {
        if ((await fetch(`${base}/api/health`)).ok) return { child, base, logs };
      } catch {
        /* not listening yet */
      }
      await sleep(100);
    }
    throw new Error(`server did not start:\n${logs.join("")}`);
  };

  const stop = async (child) => {
    if (!child || child.exitCode !== null) return;
    child.kill("SIGTERM");
    await Promise.race([new Promise((ok) => child.once("exit", ok)), sleep(2000)]);
    if (child.exitCode === null) child.kill("SIGKILL");
  };

  try {
    // two boards written by the many-to-many release, one already canonical
    await mkdir(join(dir, "alpha"), { recursive: true });
    await writeFile(join(dir, "alpha", "scene.excalidraw"), '{"type":"excalidraw","elements":[]}');
    await writeFile(
      join(dir, "alpha", "meta.json"),
      `${JSON.stringify({ title: "Alpha", subtitle: "many", tags: ["t"], groupIds: [groupA, groupB] }, null, 2)}\n`,
    );
    await mkdir(join(dir, "beta"), { recursive: true });
    await writeFile(join(dir, "beta", "scene.excalidraw"), '{"type":"excalidraw","elements":[]}');
    await writeFile(
      join(dir, "beta", "meta.json"),
      `${JSON.stringify({ title: "Beta", groupIds: ["grp_deadbeef", groupB] }, null, 2)}\n`,
    );
    await mkdir(join(dir, "gamma"), { recursive: true });
    await writeFile(join(dir, "gamma", "scene.excalidraw"), '{"type":"excalidraw","elements":[]}');
    await writeFile(join(dir, "gamma", "meta.json"), `${JSON.stringify({ title: "Gamma", groupId: groupA }, null, 2)}\n`);
    await writeFile(
      join(dir, ".groups.json"),
      `${JSON.stringify(
        {
          version: 1,
          groups: [
            { id: groupA, name: "Migrate A", color: "violet", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" },
            { id: groupB, name: "Migrate B", color: "blue", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" },
          ],
        },
        null,
        2,
      )}\n`,
    );

    const first = await start();
    try {
      const rooms = await (await fetch(`${first.base}/api/rooms`)).json();
      const roomId = rooms.rooms[0]?.id || null;
      assert.ok(roomId, "the default room exists");

      const alpha = JSON.parse(await readFile(join(dir, "alpha", "meta.json"), "utf8"));
      assert.deepEqual(alpha, { title: "Alpha", subtitle: "many", tags: ["t"], roomId, groupId: groupA });
      assert.ok(!("groupIds" in alpha), "the array is gone");

      const beta = JSON.parse(await readFile(join(dir, "beta", "meta.json"), "utf8"));
      assert.deepEqual(beta, { title: "Beta", roomId, groupId: groupB }, "the dead id is dropped");

      // a sidecar that was already canonical keeps its group (only the room
      // migration, which runs first, adds the room to it)
      const gamma = JSON.parse(await readFile(join(dir, "gamma", "meta.json"), "utf8"));
      assert.deepEqual(gamma, { title: "Gamma", groupId: groupA, roomId });

      // what the API reports agrees with the files
      const boards = (await (await fetch(`${first.base}/api/boards`)).json()).boards;
      assert.equal(boards.find((board) => board.id === "alpha").groupId, groupA);
      assert.equal(boards.find((board) => board.id === "beta").groupId, groupB);
      assert.equal(boards.find((board) => board.id === "gamma").groupId, groupA);
      const counts = (await (await fetch(`${first.base}/api/groups`)).json()).groups;
      assert.equal(counts.find((group) => group.id === groupA).count, 2);
      assert.equal(counts.find((group) => group.id === groupB).count, 1);

      await sleep(150); // let the log line reach the pipe
      const firstLog = first.logs.join("");
      assert.match(firstLog, /groups: one group per board — trimmed 2 board\(s\)/);

      written.alpha = await readFile(join(dir, "alpha", "meta.json"), "utf8");
      written.beta = await readFile(join(dir, "beta", "meta.json"), "utf8");
      written.gamma = await readFile(join(dir, "gamma", "meta.json"), "utf8");
    } finally {
      await stop(first.child);
    }

    // second boot: nothing left to trim, so nothing is written and nothing is logged
    const second = await start();
    try {
      assert.equal(await readFile(join(dir, "alpha", "meta.json"), "utf8"), written.alpha);
      assert.equal(await readFile(join(dir, "beta", "meta.json"), "utf8"), written.beta);
      assert.equal(await readFile(join(dir, "gamma", "meta.json"), "utf8"), written.gamma);
      await sleep(150);
      assert.doesNotMatch(second.logs.join(""), /one group per board/);
    } finally {
      await stop(second.child);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
