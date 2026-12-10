import { spawn, execFile } from "node:child_process";
import { Session } from "./session.mjs";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { startIdentityProxy } from "../helpers/proxy.mjs";
import { APP_PORT, APP_URL, REPORT_DIR, ROOT, USERS } from "./runtime.mjs";

const run = promisify(execFile);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForHealth(baseUrl, child, logs) {
  for (let attempt = 0; attempt < 150; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`server exited early (${child.exitCode})\n${logs.join("")}`);
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) return;
    } catch {
      /* not listening yet */
    }
    await sleep(100);
  }
  throw new Error(`server did not become healthy\n${logs.join("")}`);
}

function defaultScene(elements = []) {
  return {
    type: "excalidraw",
    version: 2,
    source: "boards-e2e",
    elements,
    appState: { gridSize: 20, gridStep: 5, gridModeEnabled: false, viewBackgroundColor: "#ffffff" },
    files: {},
  };
}

function shape(id, type, x, y, width, height, extra = {}) {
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

export async function startStack() {
  await mkdir(REPORT_DIR, { recursive: true });
  const dataDir = await mkdtemp(join(tmpdir(), "boards-e2e-data-"));
  const galleryDir = await mkdtemp(join(tmpdir(), "boards-e2e-gallery-"));
  const logs = [];

  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith("OIDC_") || key.startsWith("AUTH_") || ["SESSION_SECRET", "PUBLIC_URL", "DATA_DIR", "GALLERY_DIR"].includes(key)) {
      delete env[key];
    }
  }
  const child = spawn(process.execPath, [join(ROOT, "app", "server.mjs")], {
    cwd: ROOT,
    env: {
      ...env,
      PORT: String(APP_PORT),
      PUBLIC_URL: APP_URL,
      DATA_DIR: dataDir,
      GALLERY_DIR: galleryDir,
      GALLERY_BUILD: join(ROOT, "gallery", "build.mjs"),
      HISTORY_EVERY: "1",
      HISTORY_MIGRATE: "0",
      AUTH_MODE: "header",
      AUTH_REQUIRED: "1",
      AUTH_TRUSTED_PROXIES: "127.0.0.1,::1",
      NODE_ENV: "test",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (chunk) => logs.push(chunk.toString()));
  child.stderr.on("data", (chunk) => logs.push(chunk.toString()));
  await waitForHealth(APP_URL, child, logs);

  const alice = new Session(APP_URL, USERS.alice);
  const bob = new Session(APP_URL, USERS.bob);
  const carol = new Session(APP_URL, USERS.carol);
  const proxies = {};
  for (const [key, user] of Object.entries(USERS)) {
    proxies[key] = await startIdentityProxy({ targetPort: APP_PORT, user });
  }

  // A small deterministic catalogue. Tests that need their own board create one
  // through the API, so these three only anchor the catalog/mobile specs.
  // The boot migration always creates an "everyone" room. Drop it so the
  // outsider account really has no room at all, which is what carol tests.
  const defaultRooms = await alice.rooms();
  const room = await alice.createRoom({ name: "E2E Team", color: "violet" });
  const studioCreated = await alice.json("/api/rooms", { method: "POST", body: { name: "Studio E2E", color: "blue" } });
  const studio = studioCreated.room || studioCreated;
  for (const entry of defaultRooms) {
    if (entry.everyone && entry.id !== room.id && entry.id !== studio.id) {
      await alice.request(`/api/rooms/${entry.id}`, { method: "DELETE" });
    }
  }
  // Bob is a plain member of the first room: he can work in it but may not
  // delete Alice's boards or administer the room.
  await alice.json(`/api/rooms/${room.id}/members`, { method: "POST", body: { userId: "bob", role: "member" } });
  const seeds = [
    { name: "e2e-sprint", title: "Sprint 42", subtitle: "งานประจำวินาทีนี้", scene: defaultScene([
      shape("seed-sprint-a", "rectangle", 80, 80, 240, 120, { backgroundColor: "#a5d8ff" }),
      shape("seed-sprint-b", "ellipse", 400, 120, 160, 160, { backgroundColor: "#b2f2bb" }),
      shape("seed-sprint-c", "arrow", 320, 200, 80, 0),
    ]) },
    { name: "e2e-architecture", title: "Architecture map", subtitle: "ขอบเขตของระบบ", scene: defaultScene([
      shape("seed-arch-a", "rectangle", 100, 100, 200, 100, { backgroundColor: "#ffec99" }),
      shape("seed-arch-b", "rectangle", 380, 100, 200, 100, { backgroundColor: "#d0bfff" }),
      shape("seed-arch-c", "arrow", 300, 150, 80, 0),
    ]) },
    { name: "e2e-notes", title: "Release notes", scene: defaultScene([
      shape("seed-notes-a", "rectangle", 90, 90, 320, 160, { backgroundColor: "#ffd8a8" }),
    ]) },
  ];
  const boards = [];
  {
    const board = await alice.createBoard({ name: "e2e-studio", roomId: studio.id });
    await alice.saveScene(board.id, defaultScene([
      shape("seed-studio-a", "diamond", 120, 120, 180, 120, { backgroundColor: "#d0bfff" }),
    ]));
    await alice.renameBoard(board.id, "Studio board");
    boards.push({ ...board, title: "Studio board", roomId: studio.id });
  }
  for (const seed of seeds) {
    const board = await alice.createBoard({ name: seed.name, roomId: room.id });
    await alice.saveScene(board.id, seed.scene);
    await alice.renameBoard(board.id, seed.title);
    boards.push({ ...board, title: seed.title, roomId: room.id });
  }

  const build = async ({ force = false } = {}) => {
    const args = [join(ROOT, "gallery", "build.mjs")];
    if (force) args.push("--force");
    const { stdout, stderr } = await run(process.execPath, args, {
      cwd: ROOT,
      timeout: 180_000,
      maxBuffer: 10 * 1024 * 1024,
      env: { ...process.env, SCENES_DIR: dataDir, SITE_DIR: galleryDir, EXCALIDRAW_BIN: process.env.EXCALIDRAW_BIN || "excalidraw" },
    });
    logs.push(stdout, stderr);
    return { stdout, stderr };
  };
  await build();

  await writeFile(join(REPORT_DIR, "server.log"), logs.join(""));
  const stop = async () => {
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      await Promise.race([new Promise((resolve) => child.once("exit", resolve)), sleep(3000)]);
      if (child.exitCode === null) child.kill("SIGKILL");
    }
    await Promise.all(Object.values(proxies).map((proxy) => proxy.close()));
    await writeFile(join(REPORT_DIR, "server.log"), logs.join(""));
    if (!process.env.E2E_KEEP_DATA) {
      await rm(dataDir, { recursive: true, force: true });
      await rm(galleryDir, { recursive: true, force: true });
    }
  };
  return {
    child,
    proxies,
    dataDir,
    galleryDir,
    logs,
    alice,
    bob,
    carol,
    room,
    studio,
    boards,
    build,
    stop,
  };
}

export { defaultScene, shape, run, sleep };
