#!/usr/bin/env node
/**
 * scripts/dev-all.mjs — the whole local dev environment behind one command.
 *
 * Why this exists: a dev run needs a built SPA, a catalogue with rendered
 * previews and a logo, an API pointed at a data dir, and a vite process whose
 * proxy also covers the live-sync socket — eight environment variables, where
 * one wrong value turns a preview into a placeholder or kills collaboration.
 * The old default was worse: running the API by hand meant editing
 * gallery/scenes, so a dev mistake landed on real boards.
 *
 * So the first run copies gallery/scenes into a cache folder (mtimes preserved,
 * so history keeps its days), renders the catalogue there, then starts both
 * processes and restarts the API when its files change. Source files are only
 * ever read; the copy is what the API writes.
 *
 * Usage
 *   cd app && npm run dev:all
 *   node scripts/dev-all.mjs [--port 5002] [--vite-port 5173] [--fresh] [--real]
 *
 * Flags
 *   --port N        API port (default 5002)
 *   --vite-port N   vite port (default 5173)
 *   --fresh         re-copy the boards over the existing dev copy
 *   --real          use gallery/scenes itself; refused while the container runs
 *   --help          this text
 *
 * Environment
 *   DEV_DATA_HOME   cache root for the dev copy (default ~/.cache/excalidraw-boards-dev)
 *
 * PORT is deliberately ignored: the vite proxy has to agree with the API, so
 * the port comes from --port and is handed to vite as DEV_API_PORT.
 */
import { execFile, spawn } from "node:child_process";
import { existsSync, watch } from "node:fs";
import { cp, mkdir, readdir, rm } from "node:fs/promises";
import { createConnection } from "node:net";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const APP = join(ROOT, "app");
const DIST = join(APP, "dist");
const SERVER = join(APP, "server.mjs");
const VITE_BIN = join(APP, "node_modules", "vite", "bin", "vite.js");
const GALLERY = join(ROOT, "gallery");
const BUILD = join(GALLERY, "build.mjs");
/* DEV_SCENES_DIR lets a checkout without gallery/scenes (a worker worktree)
   still exercise the copy path against a fixture folder. */
const LIVE = process.env.DEV_SCENES_DIR ? resolve(process.env.DEV_SCENES_DIR) : join(GALLERY, "scenes");
const LOGO = join(ROOT, "assets", "logo");
const CONTAINER = "excalidraw-boards";

/* One cache root for the copy and its catalogue: keeping the site next to the
   data means --fresh wipes the previews of the boards it just replaced. */
const DEV_HOME = resolve(process.env.DEV_DATA_HOME || join(homedir(), ".cache", "excalidraw-boards-dev"));
const DEV_DATA = join(DEV_HOME, "data");
const DEV_SITE = join(DEV_HOME, "site");

const stamp = () => new Date().toLocaleTimeString("en-GB", { hour12: false });
const log = (...args) => process.stdout.write(`[dev-all ${stamp()}] ${args.join(" ")}\n`);

function die(message) {
  process.stderr.write(`\n⛔ ${message}\n\n`);
  process.exit(1);
}

const usage = () =>
  [
    "ใช้: node scripts/dev-all.mjs [--port 5002] [--vite-port 5173] [--fresh] [--real]",
    "",
    "  --port N        พอร์ต API (ค่าเริ่มต้น 5002)",
    "  --vite-port N   พอร์ต vite (ค่าเริ่มต้น 5173)",
    "  --fresh         คัดลอก gallery/scenes ใหม่ทับสำเนาที่มีอยู่",
    "  --real          ใช้ gallery/scenes จริง (ปฏิเสธถ้าคอนเทนเนอร์ " + CONTAINER + " รันอยู่)",
    "  --help          แสดงข้อความนี้",
    "",
    "  DEV_DATA_HOME   ที่เก็บสำเนา (ค่าเริ่มต้น ~/.cache/excalidraw-boards-dev)",
    "",
  ].join("\n");

/* ------------------------------------------------------------------- flags */

function parseArgs(argv) {
  const opts = { port: 5002, vitePort: 5173, fresh: false, real: false };
  for (let index = 0; index < argv.length; index += 1) {
    const [name, inline] = argv[index].split("=");
    const valueOf = () => {
      if (inline !== undefined) return inline;
      index += 1;
      return argv[index];
    };
    if (name === "--help" || name === "-h") {
      process.stdout.write(usage());
      process.exit(0);
    } else if (name === "--fresh") {
      opts.fresh = true;
    } else if (name === "--real") {
      opts.real = true;
    } else if (name === "--port" || name === "--vite-port") {
      const port = Number(valueOf());
      if (!Number.isInteger(port) || port < 1 || port > 65535) die(`${name} ต้องเป็นเลขพอร์ต 1–65535`);
      if (name === "--port") opts.port = port;
      else opts.vitePort = port;
    } else {
      die(`ไม่รู้จักตัวเลือก ${argv[index]} (ดู --help)`);
    }
  }
  if (opts.port === opts.vitePort) die("API กับ vite ใช้พอร์ตเดียวกันไม่ได้ — เลือกคนละพอร์ต");
  return opts;
}

const opts = parseArgs(process.argv.slice(2));

/* -------------------------------------------------------------------- data */

/* A port is taken when a socket answers on either family. Binding a probe
   socket would lie here: macOS lets a wildcard bind sit next to a specific
   one, so `listen()` succeeds while vite already holds [::1]:5173. */
function portTaken(port) {
  const probe = (host) =>
    new Promise((done) => {
      const socket = createConnection({ host, port });
      socket.unref();
      socket.once("connect", () => {
        socket.destroy();
        done(true);
      });
      socket.once("error", () => done(false));
      socket.setTimeout(700, () => {
        socket.destroy();
        done(false);
      });
    });
  return Promise.all([probe("127.0.0.1"), probe("::1")]).then(([v4, v6]) => v4 || v6);
}

async function countBoards(dir) {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory() && !entry.name.startsWith(".")).length;
  } catch {
    return 0;
  }
}

function warnReal() {
  process.stdout.write(
    [
      "",
      "!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!",
      "  --real: กำลังใช้ข้อมูลจริงที่ gallery/scenes โดยตรง",
      "  การแก้ไข ลบ หรือเปลี่ยนชื่อกระดานในรอบนี้จะกระทบข้อมูลจริงทันที",
      "  ถ้าไม่ได้ตั้งใจ ให้ Ctrl-C แล้วรัน `npm run dev:all` (โหมดสำเนา)",
      "!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!",
      "",
    ].join("\n") + "\n",
  );
}

/**
 * Is the compose container holding the real board folder open? A missing
 * `docker` CLI, or a daemon that cannot answer, means no container can be
 * running here; the check is then reported as skipped instead of blocking the
 * one case --real exists for (a local dev run on a box without Docker).
 */
async function containerRunning() {
  const result = await new Promise((done) => {
    execFile("docker", ["ps", "--format", "{{.Names}}"], { timeout: 10000 }, (error, stdout) => {
      if (error) return done({ error });
      done({ names: String(stdout).split("\n").map((line) => line.trim()).filter(Boolean) });
    });
  });
  if (result.error) {
    if (result.error.code === "ENOENT") return { checked: false };
    return { checked: false, failed: true };
  }
  return { checked: true, running: result.names.includes(CONTAINER) };
}

async function prepareData() {
  if (opts.real) {
    warnReal();
    const docker = await containerRunning();
    if (docker.running) {
      die(`--real ไม่ได้: คอนเทนเนอร์ ${CONTAINER} กำลังรันอยู่ — หยุดก่อนด้วย \`docker compose stop\` แล้วค่อยรันใหม่`);
    }
    if (docker.failed) log("ตรวจ docker ไม่ได้ (daemon ตอบ error) — ข้ามการตรวจคอนเทนเนอร์");
    log(`ใช้ข้อมูลจริง: ${LIVE}`);
    return LIVE;
  }

  if (!opts.fresh && existsSync(DEV_DATA)) {
    log(`ใช้สำเนาเดิม: ${DEV_DATA} (คัดลอกใหม่ด้วย --fresh)`);
    return DEV_DATA;
  }
  const boards = await countBoards(LIVE);
  log(`คัดลอก ${boards} กระดาน → ${DEV_DATA} (รักษา mtime)`);
  await mkdir(DEV_HOME, { recursive: true });
  /* cp with preserveTimestamps, not tar: history assigns snapshots to days by
     file mtime, and a copy that drops it collapses every day into today. */
  await rm(DEV_DATA, { recursive: true, force: true });
  await cp(LIVE, DEV_DATA, { recursive: true, preserveTimestamps: true, force: true });
  return DEV_DATA;
}

/* --------------------------------------------------------------- processes */

function run(command, args, options = {}) {
  return new Promise((done) => {
    let settled = false;
    const finish = (code) => {
      if (settled) return;
      settled = true;
      done(code);
    };
    const child = spawn(command, args, { stdio: "inherit", ...options });
    child.on("error", (error) => {
      process.stderr.write(`   ${command}: ${error.message}\n`);
      finish(1);
    });
    child.on("exit", (code, signal) => finish(code ?? (signal ? 1 : 0)));
  });
}

async function ensureDist() {
  if (existsSync(join(DIST, "index.html"))) return;
  log("ยังไม่มี app/dist — build ครั้งแรก (ใช้เวลาสักครู่)");
  const code = await run("npm", ["run", "build"], { cwd: APP });
  if (code !== 0) die("build app/dist ไม่สำเร็จ — แก้ error แล้วรัน npm run dev:all ใหม่");
}

async function renderCatalogue(dataDir) {
  if (!existsSync(BUILD)) die(`ไม่พบ ${BUILD}`);
  log(`เรนเดอร์พรีวิว + catalog → ${DEV_SITE}`);
  const code = await run(process.execPath, [BUILD], {
    env: { ...process.env, SCENES_DIR: dataDir, SITE_DIR: DEV_SITE, LOGO_DIR: LOGO },
  });
  /* A missing `excalidraw` CLI is not a reason to lose the dev loop: the
     editor still works, only the previews stay placeholders. */
  if (code !== 0) process.stderr.write("   พรีวิวอาจขึ้นเป็น placeholder (gallery/build.mjs ไม่สำเร็จ)\n");
}

let stopping = false;
let api = null;
let vite = null;
let watchers = [];

function startApi(dataDir) {
  const child = spawn(process.execPath, [SERVER], {
    cwd: ROOT,
    stdio: "inherit",
    env: {
      ...process.env,
      PORT: String(opts.port),
      DATA_DIR: dataDir,
      SCENES_DIR: dataDir,
      GALLERY_DIR: DEV_SITE,
      SITE_DIR: DEV_SITE,
      APP_DIR: DIST,
      GALLERY_BUILD: BUILD,
      LOGO_DIR: LOGO,
    },
  });
  child.on("error", (error) => process.stderr.write(`[api] spawn failed: ${error.message}\n`));
  child.on("exit", (code, signal) => {
    if (api === child) api = null;
    /* A restart kills this child on purpose; only an unexpected exit is news. */
    if (!stopping && !restarting) log(`[api] exited (code=${code}${signal ? `, signal=${signal}` : ""})`);
  });
  log(`[api] started (pid ${child.pid})`);
  return child;
}

function startVite() {
  const child = spawn(process.execPath, [VITE_BIN, "--port", String(opts.vitePort), "--strictPort"], {
    cwd: APP,
    stdio: "inherit",
    env: { ...process.env, DEV_API_PORT: String(opts.port) },
  });
  child.on("error", (error) => process.stderr.write(`[vite] spawn failed: ${error.message}\n`));
  child.on("exit", (code, signal) => {
    if (vite === child) vite = null;
    if (!stopping) log(`[vite] exited (code=${code}${signal ? `, signal=${signal}` : ""})`);
  });
  log(`[vite] started (pid ${child.pid})`);
  return child;
}

function stop(child) {
  return new Promise((done) => {
    if (!child || child.exitCode !== null || child.signalCode) return done();
    const exited = new Promise((ok) => child.once("exit", ok));
    child.kill("SIGTERM");
    /* SIGKILL only as a last resort: a hung child must not keep the port. */
    const hard = setTimeout(() => {
      if (child.exitCode === null && !child.signalCode) child.kill("SIGKILL");
    }, 3000);
    hard.unref?.();
    exited.then(() => {
      clearTimeout(hard);
      done();
    });
  });
}

/* ---------------------------------------------------------------- restarts */

let restartTimer = null;
let restarting = false;
let restartQueued = "";

async function restartApi(reason, dataDir) {
  if (stopping) return;
  if (restarting) {
    restartQueued = reason;
    return;
  }
  restarting = true;
  log(`[api] ${reason} changed — restarting`);
  await stop(api);
  if (!stopping) api = startApi(dataDir);
  restarting = false;
  const queued = restartQueued;
  restartQueued = "";
  if (queued && !stopping) await restartApi(queued, dataDir);
}

/**
 * Watch the folders, not the files: editors save by renaming a temp file over
 * the target, which detaches a fs.watch on the inode. Only the three modules
 * the API imports at start are interesting; app/src belongs to vite.
 */
function watchForRestarts(dataDir) {
  const watched = new Map([
    [APP, new Set(["server.mjs", "identity.mjs"])],
    [GALLERY, new Set(["page.mjs"])],
  ]);
  for (const [dir, names] of watched) {
    try {
      watchers.push(
        watch(dir, (event, name) => {
          if (!name || !names.has(name)) return;
          const file = relative(ROOT, join(dir, name));
          /* One save of a file can produce several events (write, rename,
             chmod); the debounce turns them into a single restart. */
          if (restartTimer) clearTimeout(restartTimer);
          restartTimer = setTimeout(() => {
            restartTimer = null;
            restartApi(file, dataDir).catch((error) => log(`[api] restart failed: ${error.message}`));
          }, 250);
        }),
      );
    } catch (error) {
      log(`watch ${relative(ROOT, dir)} ไม่ได้: ${error.message}`);
    }
  }
}

async function banner(dataDir) {
  const boards = await countBoards(dataDir);
  const where = opts.real ? "ข้อมูลจริง — ระวัง!" : "สำเนาสำหรับพัฒนา (ไม่แตะ gallery/scenes)";
  process.stdout.write(
    [
      "",
      "──────────────────────────────────────────────────────────────────",
      "  Excalidraw Boards · โหมดพัฒนา",
      `  แก้ไขกระดาน   http://localhost:${opts.vitePort}          (vite + proxy — live sync ใช้ได้)`,
      `  หน้ารวม        http://localhost:${opts.vitePort}/gallery`,
      `  API ตรง        http://localhost:${opts.port}`,
      `  ข้อมูล         ${dataDir}`,
      `                 ${where}`,
      `  กระดาน         ${boards} ใบ`,
      "  หยุด            Ctrl-C",
      "──────────────────────────────────────────────────────────────────",
      "",
    ].join("\n") + "\n",
  );
}

async function shutdown(code) {
  if (stopping) return;
  stopping = true;
  if (restartTimer) clearTimeout(restartTimer);
  for (const watcher of watchers) watcher.close();
  log("หยุดทั้งชุด…");
  await Promise.all([stop(api), stop(vite)]);
  process.exit(code);
}

process.on("SIGINT", () => void shutdown(0));
process.on("SIGTERM", () => void shutdown(0));

/* -------------------------------------------------------------------- main */

async function main() {
  for (const [label, port] of [["API", opts.port], ["vite", opts.vitePort]]) {
    if (await portTaken(port)) {
      die(`พอร์ต ${port} (${label}) ถูกใช้อยู่ — เลือกพอร์ตอื่นด้วย ${label === "API" ? "--port" : "--vite-port"}`);
    }
  }
  if (!existsSync(VITE_BIN)) die("ยังไม่ได้ติดตั้ง dependencies ของ app — รัน `cd app && npm install --include=dev` ก่อน");

  const dataDir = await prepareData();
  await ensureDist();
  await renderCatalogue(dataDir);

  api = startApi(dataDir);
  vite = startVite();
  watchForRestarts(dataDir);
  await banner(dataDir);
}

main().catch((error) => die(error?.stack || String(error)));
