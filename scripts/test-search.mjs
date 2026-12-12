#!/usr/bin/env node
/**
 * scripts/test-search.mjs — GET /api/search across every room the caller reads.
 *
 * One temp server (AUTH_MODE=header) with five rooms and the whole role matrix:
 *
 *   team      owner, editor, viewer and a legacy "member" row, a tagged group
 *   other     owner only — the editor must never see its boards
 *   everyone  open to any signed-in (and unsigned) caller
 *   secret    the stranger's own private room, to prove the admin still sees all
 *
 * Checks what the catalogue's search box relies on: matches on title, group and
 * inherited tags, the ranking (exact > prefix > middle), % and _ taken
 * literally, the 64-character cap, an empty query, no leak from a room the
 * caller cannot read, a legacy member counted as an editor and an admin seeing
 * everything.
 *
 * Needs app/node_modules (Prisma client and the migration CLI).
 *
 *   node scripts/test-search.mjs
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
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

const TEAM = "room_11110000";
const OTHER = "room_22220000";
const EVERYONE = "room_33330000";
const SECRET = "room_44440000";
const GROUP = "grp_55550000";
const GROUP_OTHER = "grp_66660000";
const STAMP = "2026-01-01T00:00:00.000Z";

const person = (id, roles) => ({
  "x-user-id": id,
  "x-user-name": id,
  ...(roles ? { "x-user-roles": roles } : {}),
});
const OWNER = person("u-owner");
const EDITOR = person("u-editor");
const VIEWER = person("u-viewer");
const LEGACY = person("u-legacy");
const FRIEND = person("u-friend");
const STRANGER = person("u-stranger");
const ADMIN = person("u-admin", "boards-admin");

/* The header mode trusts the proxy in front of the server: a direct request
   without the proxy's marker is answered as nobody, so every call here says it
   came through one (the server reads x-forwarded-for). */
const PROXY = { "x-forwarded-for": "127.0.0.1" };
const api = async (base, path, init = {}) => {
  const { headers, ...rest } = init;
  const res = await fetch(base + path, { ...rest, headers: { ...PROXY, ...(headers || {}) } });
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: res.status, body };
};

const search = async (base, text, headers) => {
  const res = await api(base, "/api/search?q=" + encodeURIComponent(text), { headers });
  assert.equal(res.status, 200, `search "${text}" answered ${res.status}`);
  return res.body;
};

const titles = (body) => body.boards.map((board) => board.title);

function room(id, name, members, everyone = false) {
  return {
    id,
    name,
    color: "blue",
    everyone,
    members: members.map((userId) => ({
      userId,
      role: userId === "u-owner" ? "owner" : userId === "u-legacy" ? "member" : userId === "u-viewer" ? "viewer" : "editor",
      addedAt: STAMP,
    })),
    createdAt: STAMP,
    updatedAt: STAMP,
  };
}

async function board(dataDir, id, meta, when) {
  await mkdir(join(dataDir, id), { recursive: true });
  await writeFile(
    join(dataDir, id, "scene.excalidraw"),
    `${JSON.stringify({ type: "excalidraw", version: 2, elements: [], appState: {}, files: {} }, null, 2)}\n`,
  );
  if (meta.type === "drawdb") {
    // what makes the one-time import read a folder as a drawDB board
    await writeFile(join(dataDir, id, "drawdb.json"), `${JSON.stringify({ version: 1, tables: [], relationships: [] })}\n`);
  }
  await writeFile(join(dataDir, id, "meta.json"), `${JSON.stringify(meta, null, 2)}\n`);
  if (when) await utimes(join(dataDir, id, "scene.excalidraw"), when, when);
}

async function seed(dataDir) {
  await writeFile(
    join(dataDir, ".rooms.json"),
    `${JSON.stringify(
      {
        version: 1,
        rooms: [
          room(TEAM, "ทีมดีไซน์", ["u-owner", "u-editor", "u-viewer", "u-legacy"]),
          room(OTHER, "ห้องบัญชี", ["u-owner"]),
          room(EVERYONE, "ทุกคน", [], true),
          room(SECRET, "ส่วนตัว", ["u-stranger"]),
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
          { id: GROUP, name: "Onboarding 2026", color: "violet", roomId: TEAM, createdAt: STAMP, updatedAt: STAMP },
          { id: GROUP_OTHER, name: "Onboarding บัญชี", color: "rose", roomId: OTHER, createdAt: STAMP, updatedAt: STAMP },
        ],
      },
      null,
      2,
    )}\n`,
  );
  const old = new Date("2026-01-02T00:00:00.000Z");
  const mid = new Date("2026-02-02T00:00:00.000Z");
  const fresh = new Date("2026-03-02T00:00:00.000Z");
  // team room
  await board(dataDir, "aa-exact", { title: "Roadmap", roomId: TEAM, groupId: GROUP }, mid);
  await board(dataDir, "ab-prefix", { title: "Roadmap 2026", roomId: TEAM, groupId: GROUP }, fresh);
  await board(dataDir, "ac-middle", { title: "ทีม Roadmap รายไตรมาส", roomId: TEAM }, old);
  await board(dataDir, "ad-group", { title: "สกรัม", roomId: TEAM, groupId: GROUP }, fresh);
  await board(dataDir, "ae-percent", { title: "ยอด 100% Q1", roomId: TEAM }, fresh);
  await board(dataDir, "af-under", { title: "snake_case map", roomId: TEAM }, fresh);
  await board(dataDir, "ag-underscore", { title: "snakeXcase map", roomId: TEAM }, fresh);
  await board(dataDir, "ah-drawdb", { title: "ERD Roadmap", roomId: TEAM, type: "drawdb" }, fresh);
  // the other room: same word in the title, behind a wall
  await board(dataDir, "ba-secret", { title: "Roadmap ลับ", roomId: OTHER, groupId: GROUP_OTHER }, fresh);
  await board(dataDir, "bb-secrete-group", { title: "งบประมาณ", roomId: OTHER, groupId: GROUP_OTHER }, fresh);
  // the room of everybody and the stranger's own room
  await board(dataDir, "ca-open", { title: "Roadmap กลาง", roomId: EVERYONE }, old);
  await board(dataDir, "sa-mine", { title: "Roadmap ส่วนตัว", roomId: SECRET }, fresh);
}

/** Point the database rows of `ids` at `roomId` (the folder store alone has no room column). */
async function putBoardsInRoom(dataDir, ids, roomId) {
  const script = `
    const { PrismaClient } = require(${JSON.stringify(join(ROOT, "app", "node_modules", "@prisma", "client"))});
    const db = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
    const ids = JSON.parse(process.env.IDS);
    const stamp = new Date(process.env.STAMP);
    db.$transaction(async (tx) => {
      for (const id of ids) {
        await tx.board.upsert({ where: { id }, update: { roomId: process.env.ROOM }, create: { id, title: id, roomId: process.env.ROOM, createdAt: stamp } });
      }
    }).then(() => db.$disconnect(), (error) => { console.error(error); process.exit(1); });
  `;
  const child = spawn(process.execPath, ["-e", script], {
    cwd: ROOT,
    env: {
      ...process.env,
      DATABASE_URL: `file:${join(dataDir, "boards.db")}`,
      IDS: JSON.stringify(ids),
      ROOM: roomId,
      STAMP: "2026-05-01T00:00:00.000Z",
    },
    stdio: ["ignore", "inherit", "inherit"],
  });
  const code = await new Promise((ok) => child.once("exit", ok));
  assert.equal(code, 0, "could not place the bulk boards in the team room");
}

const root = await mkdtemp(join(tmpdir(), "boards-search-"));
const cleanups = [];
async function start(extraEnv = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), "boards-search-data-"));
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
      ...extraEnv,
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
  for (let i = 0; i < 240; i += 1) {
    try {
      if ((await fetch(`${base}/api/health`)).ok) return { base, dataDir, logs };
    } catch {
      /* booting */
    }
    await sleep(100);
  }
  throw new Error(`server did not boot:\n${logs.join("")}`);
}

try {
  await mkdir(root, { recursive: true });
  const { base, dataDir } = await start();

  // the room tags are seeded by the server on first read; tag one board and
  // one group so a search can land on each
  const post = async (path, body) => {
    const res = await api(base, path, {
      method: "POST",
      headers: { "content-type": "application/json", ...OWNER },
      body: JSON.stringify(body),
    });
    assert.ok(res.status === 200 || res.status === 201, `POST ${path} answered ${res.status} ${JSON.stringify(res.body)}`);
    return res.body;
  };
  await step("fixture: a board tag and an inherited group tag exist", async () => {
    const { tag: money } = await post(`/api/rooms/${TEAM}/tags`, { name: "การเงิน", color: "amber" });
    const { tag: notice } = await post(`/api/rooms/${TEAM}/tags`, { name: "ประกาศ", color: "teal" });
    await post(`/api/boards/ae-percent/tags`, { tagId: money.id });
    await post(`/api/groups/${GROUP}/tags`, { tagId: notice.id });
    const effective = await api(base, "/api/boards/ad-group/tags", { headers: OWNER });
    assert.deepEqual(effective.body.tags.map((tag) => tag.name), ["ประกาศ"]);
  });

  await step("search: an empty query answers no boards", async () => {
    for (const text of ["", "   "]) {
      const body = await search(base, text, OWNER);
      assert.deepEqual(body.boards, [], `q="${text}" must answer []`);
      assert.equal(body.total, 0);
    }
  });

  await step("search: an owner finds a board of their own room by title", async () => {
    const body = await search(base, "roadmap", OWNER);
    assert.deepEqual(titles(body).slice(0, 2), ["Roadmap", "Roadmap 2026"]);
    const hit = body.boards.find((board) => board.id === "aa-exact");
    assert.equal(hit.id, "aa-exact");
    assert.equal(hit.type, "excalidraw");
    assert.equal(hit.roomId, TEAM);
    assert.equal(hit.roomName, "ทีมดีไซน์");
    assert.equal(hit.groupId, GROUP);
    assert.equal(hit.groupName, "Onboarding 2026");
    assert.deepEqual(hit.tags.map((tag) => tag.name), ["ประกาศ"]);
    assert.equal(hit.tags[0].source, "group");
    assert.equal(hit.match.field, "title");
    assert.equal(hit.match.at, 0);
    assert.equal(hit.match.length, 7);
    assert.equal(hit.match.text, "roadmap", "the match carries the folded needle so the panel can mark it");
    assert.equal(hit.status ?? "ok", "ok");
    assert.ok(Date.parse(hit.updatedAt) > 0, "updatedAt is an ISO date");
  });

  await step("search: ranking is exact, then prefix, then a middle hit, then dates", async () => {
    const body = await search(base, "roadmap", EDITOR);
    // only the boards of the team room mention the word, so their order is the
    // ranking the caller sees: exact, prefix, middle, then the fresher first
    assert.deepEqual(
      body.boards.filter((hit) => hit.roomId === "room_11110000").map((hit) => hit.id),
      ["aa-exact", "ab-prefix", "ah-drawdb", "ac-middle"],
    );
    assert.deepEqual(
      body.boards.filter((hit) => hit.roomId === "room_11110000").map((hit) => hit.match.at),
      [0, 0, 4, 4],
      "every hit points at where the match starts",
    );
  });

  await step("search: the group name is matched and says so", async () => {
    const body = await search(base, "onboarding", OWNER);
    const ids = body.boards.map((hit) => hit.id);
    assert.ok(ids.includes("ad-group"), "a board without the word in its title is found by its group");
    const hit = body.boards.find((board) => board.id === "ad-group");
    assert.equal(hit.match.field, "group");
    assert.equal(hit.match.at, 0);
    assert.equal(hit.groupName, "Onboarding 2026");
  });

  await step("search: a tag inherited from the group matches every board of it", async () => {
    const body = await search(base, "ประกาศ", EDITOR);
    assert.deepEqual(body.boards.map((hit) => hit.id).sort(), ["aa-exact", "ab-prefix", "ad-group"]);
    for (const hit of body.boards) {
      assert.equal(hit.match.field, "tag");
      assert.ok(hit.tags.some((tag) => tag.name === "ประกาศ" && tag.source === "group"));
    }
  });

  await step("search: a tag of the board itself matches too", async () => {
    const body = await search(base, "การเงิน", EDITOR);
    assert.deepEqual(body.boards.map((hit) => hit.id), ["ae-percent"]);
    assert.equal(body.boards[0].match.field, "tag");
    assert.equal(body.boards[0].match.at, 0);
  });

  await step("search: % and _ are literal, not wildcards", async () => {
    const percent = await search(base, "%", EDITOR);
    assert.deepEqual(percent.boards.map((hit) => hit.id), ["ae-percent"]);
    const under = await search(base, "_", EDITOR);
    assert.deepEqual(under.boards.map((hit) => hit.id), ["af-under"]);
    assert.deepEqual((await search(base, "100%", EDITOR)).boards.map((hit) => hit.id), ["ae-percent"]);
    assert.deepEqual((await search(base, "snake_c", EDITOR)).boards.map((hit) => hit.id), ["af-under"]);
    assert.deepEqual((await search(base, "snakeXc", EDITOR)).boards.map((hit) => hit.id), ["ag-underscore"]);
  });

  await step("search: the query is capped at 64 characters", async () => {
    const ok = await api(base, "/api/search?q=" + encodeURIComponent("a".repeat(64)), { headers: OWNER });
    assert.equal(ok.status, 200);
    const tooLong = await api(base, "/api/search?q=" + encodeURIComponent("a".repeat(65)), { headers: OWNER });
    assert.equal(tooLong.status, 400);
    assert.match(String(tooLong.body?.error || ""), /64/);
    // the cap counts characters, not UTF-16 units: Thai is one unit but this
    // one emoji is two, so 64 of them would be 128 units
    const emoji = await api(base, "/api/search?q=" + encodeURIComponent("😀".repeat(64)), { headers: OWNER });
    assert.equal(emoji.status, 200);
  });

  await step("search: lowercase and uppercase answer the same", async () => {
    const lower = await search(base, "erd roadmap", EDITOR);
    const upper = await search(base, "ERD ROADMAP", EDITOR);
    assert.deepEqual(lower.boards.map((hit) => hit.id), ["ah-drawdb"]);
    assert.deepEqual(titles(upper), titles(lower));
    assert.equal(lower.boards[0].type, "drawdb");
  });

  await step("search: over 50 matches the page stops at 50 and the total still counts", async () => {
    const when = new Date("2026-05-01T00:00:00.000Z");
    const many = Array.from({ length: 55 }, (_, i) => `bulk-${String(i).padStart(2, "0")}`);
    for (const id of many) await board(dataDir, id, { title: `ลำดับชุดใหญ่ ${id.slice(5)}`, roomId: TEAM }, when);
    // a folder written after start is not imported as the team room (the import
    // alone files new folders under the default everyone room), so the rows are
    // placed here: these boards exist to count, not to exercise rooms
    await putBoardsInRoom(dataDir, many, TEAM);
    const listed = await api(base, "/api/boards?room=" + TEAM, { headers: OWNER });
    assert.equal(listed.body.boards.filter((entry) => many.includes(entry.id)).length, 55, "the server lists all 55");
    const body = await search(base, "bulk", OWNER);
    assert.equal(body.boards.length, 50, "a page of 50");
    assert.equal(body.total, 55, "the total counts every match");
    assert.equal(body.limit, 50);
    const ids = body.boards.map((hit) => hit.id);
    for (let i = 1; i < ids.length; i += 1) {
      const before = body.boards[i - 1];
      const after = body.boards[i];
      assert.ok(
        before.match.at < after.match.at || (before.match.at === after.match.at && before.updatedAt >= after.updatedAt),
        `${before.id} is ordered before ${after.id}`,
      );
    }
    const freshest = body.boards[0];
    assert.equal(freshest.updatedAt, when.toISOString(), "all 50 of the page are the freshest ones available");
  });

  await step("search: an editor reads the team room like its owner", async () => {
    const owner = await search(base, "roadmap", OWNER);
    const editor = await search(base, "roadmap", EDITOR);
    const inTeam = (body) => body.boards.filter((hit) => hit.roomId === TEAM).map((hit) => hit.id);
    assert.deepEqual(inTeam(editor), inTeam(owner));
    assert.ok(inTeam(editor).length >= 4);
  });

  await step("search: a viewer reads the room too", async () => {
    const viewer = await search(base, "roadmap", VIEWER);
    assert.ok(viewer.boards.some((hit) => hit.id === "aa-exact"));
    assert.ok(!viewer.boards.some((hit) => hit.id === "ba-secret"), "and nothing behind the wall");
  });

  await step("search: a legacy member row counts as an editor", async () => {
    const body = await search(base, "roadmap", LEGACY);
    assert.ok(body.boards.some((hit) => hit.id === "aa-exact"));
  });

  await step("search: a stranger sees only the everyone room", async () => {
    const signed = await search(base, "roadmap", STRANGER);
    const ids = signed.boards.map((hit) => hit.id).sort();
    assert.deepEqual(ids, ["ca-open", "sa-mine"], "the everyone room and their own, nothing else");
    const anon = await api(base, "/api/search?q=roadmap");
    assert.equal(anon.status, 200);
    assert.deepEqual(anon.body.boards.map((hit) => hit.id), ["ca-open"], "no identity: only the everyone room");
  });

  await step("search: a room the caller cannot read never leaks — by title, group or tag", async () => {
    for (const text of ["roadmap", "onboarding", "งบประมาณ", "ลับ", "บัญชี", "roadmap ลับ"]) {
      const body = await search(base, text, EDITOR);
      const leaked = body.boards.filter((hit) => hit.roomId === OTHER);
      assert.deepEqual(leaked, [], `"${text}" leaked ${JSON.stringify(leaked.map((hit) => hit.id))}`);
    }
    const group = await search(base, "บัญชี", EDITOR);
    assert.deepEqual(group.boards, [], "the other room's group answers nothing for an editor");
  });

  await step("search: an admin sees every room", async () => {
    const body = await search(base, "roadmap", ADMIN);
    const byRoom = new Map(body.boards.map((hit) => [hit.id, hit.roomId]));
    for (const [want, wantRoom] of [["aa-exact", TEAM], ["ba-secret", OTHER], ["ca-open", EVERYONE], ["sa-mine", SECRET]]) {
      assert.equal(byRoom.get(want), wantRoom, `an admin should find ${want} in ${wantRoom}`);
    }
    const names = new Map(body.boards.map((hit) => [hit.id, hit.roomName]));
    assert.equal(names.get("ba-secret"), "ห้องบัญชี");
    assert.equal(names.get("sa-mine"), "ส่วนตัว");
  });

  await step("search: the room name of every hit is the one the rail shows", async () => {
    const rooms = (await api(base, "/api/rooms", { headers: ADMIN })).body.rooms;
    const byId = new Map(rooms.map((entry) => [entry.id, entry.name]));
    const body = await search(base, "roadmap", ADMIN);
    for (const hit of body.boards) assert.equal(hit.roomName, byId.get(hit.roomId) || hit.roomName);
  });

  await step("search: a method other than GET is refused", async () => {
    const res = await api(base, "/api/search?q=roadmap", { method: "POST", headers: OWNER });
    assert.equal(res.status, 405);
  });
} catch (error) {
  failures.push({ name: "fatal", error });
  process.stdout.write(`  ✗ fatal: ${error?.stack || error}\n`);
} finally {
  for (const stop of cleanups) await stop();
  await rm(root, { recursive: true, force: true });
}

const total = passed + failures.length;
if (failures.length) {
  process.stdout.write(`\n${passed}/${total} checks passed, ${failures.length} failed\n`);
  process.exit(1);
}
process.stdout.write(`\n${passed}/${total} checks passed\n`);
