import { spawn, execFile } from "node:child_process";
import { createServer } from "node:net";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  APP_PORT,
  APP_URL,
  ARTIFACTS_DIR,
  OIDC_CLIENT_ID,
  OIDC_CLIENT_SECRET,
  OIDC_PORT,
  OIDC_URL,
  ROOT,
  RUNTIME_FILE,
  SERVER_LOG,
  TEST_SECRET,
  USERS,
  identityHeaders,
} from "./env.mjs";
import { startMockOidc } from "./mock-oidc.mjs";

const run = promisify(execFile);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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

export function defaultScene(elements = []) {
  return {
    type: "excalidraw",
    version: 2,
    source: "boards-e2e",
    elements,
    appState: { gridSize: 20, gridStep: 5, gridModeEnabled: false, viewBackgroundColor: "#ffffff" },
    files: {},
  };
}

export function shape(id, type, x, y, width, height, extra = {}) {
  return {
    id,
    type,
    x,
    y,
    width,
    height,
    angle: 0,
    strokeColor: "#1e1e1e",
    backgroundColor: type === "rectangle" ? "#a5d8ff" : "transparent",
    fillStyle: "solid",
    strokeWidth: 2,
    strokeStyle: "solid",
    roughness: 1,
    opacity: 100,
    groupIds: [],
    frameId: null,
    roundness: type === "rectangle" ? { type: 3 } : null,
    seed: 1000 + id.length,
    version: 1,
    versionNonce: 1000 + id.length,
    isDeleted: false,
    boundElements: [],
    ...(type === "arrow"
      ? {
          points: [
            [0, 0],
            [width, height],
          ],
          lastCommittedPoint: null,
          startBinding: null,
          endBinding: null,
          startArrowhead: null,
          endArrowhead: "arrow",
        }
      : {}),
    updated: 1,
    link: null,
    locked: false,
    ...extra,
  };
}

async function waitForHealth(baseUrl, child, logs) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`server exited early (${child.exitCode})\n${logs.join("")}`);
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) return;
    } catch {
      /* not listening yet */
    }
    await sleep(100);
  }
  throw new Error(`server did not become healthy at ${baseUrl}\n${logs.join("")}`);
}

function cleanEnv() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith("OIDC_") || key.startsWith("AUTH_") || ["SESSION_SECRET", "PUBLIC_URL", "DATA_DIR", "GALLERY_DIR", "PORT"].includes(key)) {
      delete env[key];
    }
  }
  return env;
}

function startServer({ port, baseUrl, dataDir, galleryDir, extraEnv = {}, logs }) {
  return spawn(process.execPath, [join(ROOT, "app", "server.mjs")], {
    cwd: ROOT,
    env: {
      ...cleanEnv(),
      NODE_ENV: "test",
      PORT: String(port),
      PUBLIC_URL: baseUrl,
      DATA_DIR: dataDir,
      GALLERY_DIR: galleryDir,
      HISTORY_EVERY: "1",
      HISTORY_MIGRATE: "0",
      ...extraEnv,
    },
    stdio: ["ignore", "pipe", "pipe"],
  }).on("spawn", function () {
    this.stdout.on("data", (chunk) => logs.push(chunk.toString()));
    this.stderr.on("data", (chunk) => logs.push(chunk.toString()));
  });
}

async function api(baseUrl, user, path, { method = "GET", body, headers = {} } = {}) {
  const response = await fetch(new URL(path, baseUrl), {
    method,
    headers: {
      origin: baseUrl,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...identityHeaders(user),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  const data = text ? JSON.parse(text) : null;
  if (!response.ok) throw new Error(`${method} ${path} → ${response.status}: ${text}`);
  return data;
}

export async function startStack() {
  await rm(ARTIFACTS_DIR, { recursive: true, force: true });
  await mkdir(ARTIFACTS_DIR, { recursive: true });
  const dataDir = await mkdtemp(join(tmpdir(), "boards-pw-data-"));
  const galleryDir = await mkdtemp(join(tmpdir(), "boards-pw-gallery-"));
  const oidcDataDir = await mkdtemp(join(tmpdir(), "boards-pw-oidc-data-"));
  const oidcGalleryDir = await mkdtemp(join(tmpdir(), "boards-pw-oidc-gallery-"));
  const noneDataDir = await mkdtemp(join(tmpdir(), "boards-pw-none-data-"));
  const noneGalleryDir = await mkdtemp(join(tmpdir(), "boards-pw-none-gallery-"));
  const nonePort = await freePort();
  const logs = [];
  const children = [];

  const main = startServer({
    port: APP_PORT,
    baseUrl: APP_URL,
    dataDir,
    galleryDir,
    logs,
    extraEnv: {
      GALLERY_BUILD: join(ROOT, "gallery", "build.mjs"),
      AUTH_MODE: "header",
      AUTH_REQUIRED: "1",
      AUTH_TRUSTED_PROXIES: "127.0.0.1,::1",
    },
  });
  children.push(main);
  await waitForHealth(APP_URL, main, logs);

  // The pre-login deployment mode still has to behave exactly as before: one
  // shared room, no member list, no people search.
  const noneBaseUrl = `http://127.0.0.1:${nonePort}`;
  const none = startServer({
    port: nonePort,
    baseUrl: noneBaseUrl,
    dataDir: noneDataDir,
    galleryDir: noneGalleryDir,
    logs,
    extraEnv: {
      AUTH_MODE: "none",
      GALLERY_BUILD: join(ROOT, "gallery", "build.mjs"),
    },
  });
  children.push(none);
  await waitForHealth(noneBaseUrl, none, logs);

  const alice = USERS.alice;
  const bob = USERS.bob;
  const defaultRooms = (await api(APP_URL, alice, "/api/rooms")).rooms;
  const room = (await api(APP_URL, alice, "/api/rooms", { method: "POST", body: { name: "E2E Team", color: "violet" } })).room;
  const studio = (await api(APP_URL, alice, "/api/rooms", { method: "POST", body: { name: "Studio E2E", color: "blue" } })).room;
  for (const entry of defaultRooms) {
    if (entry.everyone && entry.id !== room.id && entry.id !== studio.id) {
      await api(APP_URL, alice, `/api/rooms/${entry.id}`, { method: "DELETE" });
    }
  }
  await api(APP_URL, alice, `/api/rooms/${room.id}/members`, { method: "POST", body: { userId: bob.id, role: "member" } });

  const createBoard = async ({ name, roomId, title, scene }) => {
    const board = await api(APP_URL, alice, "/api/boards", { method: "POST", body: { name, roomId } });
    await api(APP_URL, alice, `/api/boards/${board.id}`, { method: "PUT", body: scene, headers: { "x-board-epoch": "0" } });
    await api(APP_URL, alice, `/api/boards/${board.id}/meta`, { method: "PATCH", body: { title } });
    return { ...board, title, roomId };
  };

  const boards = [];
  boards.push(await createBoard({
    name: "e2e-studio",
    roomId: studio.id,
    title: "Studio board",
    scene: defaultScene([shape("seed-studio-a", "diamond", 120, 120, 180, 120, { backgroundColor: "#d0bfff" })]),
  }));
  boards.push(await createBoard({
    name: "e2e-sprint",
    roomId: room.id,
    title: "Sprint 42",
    scene: defaultScene([
      shape("seed-sprint-a", "rectangle", 80, 80, 240, 120, { backgroundColor: "#a5d8ff" }),
      shape("seed-sprint-b", "ellipse", 400, 120, 160, 160, { backgroundColor: "#b2f2bb" }),
      shape("seed-sprint-c", "arrow", 320, 200, 80, 0),
    ]),
  }));
  boards.push(await createBoard({
    name: "e2e-architecture",
    roomId: room.id,
    title: "Architecture map",
    scene: defaultScene([
      shape("seed-arch-a", "rectangle", 100, 100, 200, 100, { backgroundColor: "#ffec99" }),
      shape("seed-arch-b", "rectangle", 380, 100, 200, 100, { backgroundColor: "#d0bfff" }),
      shape("seed-arch-c", "arrow", 300, 150, 80, 0),
    ]),
  }));
  boards.push(await createBoard({
    name: "e2e-notes",
    roomId: room.id,
    title: "Release notes",
    scene: defaultScene([shape("seed-notes-a", "rectangle", 90, 90, 320, 160, { backgroundColor: "#ffd8a8" })]),
  }));

  const { stdout, stderr } = await run(process.execPath, [join(ROOT, "gallery", "build.mjs")], {
    cwd: ROOT,
    timeout: 180_000,
    maxBuffer: 10 * 1024 * 1024,
    env: {
      ...process.env,
      SCENES_DIR: dataDir,
      SITE_DIR: galleryDir,
      EXCALIDRAW_BIN: process.env.EXCALIDRAW_BIN || "excalidraw",
    },
  });
  logs.push(stdout, stderr);

  // The tenant id in the path is what makes this issuer Entra-shaped: discovery,
  // authorize, token, jwks and logout all live under /<tenant>/v2.0.
  const idp = await startMockOidc({
    users: USERS,
    issuerPath: "/11111111-1111-1111-1111-111111111111/v2.0",
  });
  const oidc = startServer({
    port: OIDC_PORT,
    baseUrl: OIDC_URL,
    dataDir: oidcDataDir,
    galleryDir: oidcGalleryDir,
    logs,
    extraEnv: {
      AUTH_MODE: "oidc",
      AUTH_REQUIRED: "1",
      OIDC_ISSUER: idp.issuer,
      OIDC_CLIENT_ID,
      OIDC_CLIENT_SECRET,
      OIDC_ROLES_CLAIM: "roles",
      OIDC_NAME_CLAIM: "name",
      SESSION_SECRET: TEST_SECRET,
    },
  });
  children.push(oidc);
  await waitForHealth(OIDC_URL, oidc, logs);

  const runtime = {
    appUrl: APP_URL,
    noneUrl: noneBaseUrl,
    oidcUrl: OIDC_URL,
    idpOrigin: idp.issuer,
    idpBaseUrl: idp.origin,
    idpPort: Number(new URL(idp.origin).port),
    pids: { main: main.pid, none: none.pid, oidc: oidc.pid },
    dataDir,
    galleryDir,
    room,
    studio,
    boards,
    users: USERS,
  };
  await writeFile(RUNTIME_FILE, `${JSON.stringify(runtime, null, 2)}\n`);
  await writeFile(SERVER_LOG, logs.join(""));

  const stop = async () => {
    for (const child of children) {
      if (child.exitCode === null) {
        child.kill("SIGTERM");
        await Promise.race([new Promise((resolve) => child.once("exit", resolve)), sleep(2500)]);
        if (child.exitCode === null) child.kill("SIGKILL");
      }
    }
    await idp.close();
    await writeFile(SERVER_LOG, logs.join(""));
    if (!process.env.E2E_KEEP_DATA) {
      await Promise.all([dataDir, galleryDir, noneDataDir, noneGalleryDir, oidcDataDir, oidcGalleryDir].map((dir) => rm(dir, { recursive: true, force: true })));
    }
  };
  return { runtime, logs, stop };
}

export async function readRuntime() {
  return JSON.parse(await readFile(RUNTIME_FILE, "utf8"));
}

export async function stopStack() {
  if (!existsSync(RUNTIME_FILE)) return;
  const runtime = await readRuntime();
  // The server processes are children of the setup process; teardown runs in a
  // fresh process, so find them by the temp DATA_DIR they were started with.
  const pids = new Set(Object.values(runtime.pids || {}));
  for (const port of [new URL(runtime.appUrl).port, new URL(runtime.oidcUrl).port, String(runtime.idpPort)]) {
    try {
      const { stdout } = await run("lsof", ["-ti", `tcp:${port}`], { timeout: 3000 });
      for (const pid of stdout.split(/\s+/).filter(Boolean)) pids.add(Number(pid));
    } catch {
      /* nothing listening */
    }
  }
  for (const pid of pids) {
    if (!pid || pid === process.pid) continue;
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      /* already gone */
    }
  }
}
