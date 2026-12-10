#!/usr/bin/env node
/**
 * scripts/test-dev-all.mjs — prove `npm run dev:all` brings up the whole stack.
 *
 * What this guards, one assertion at a time: the dev command works on a copy of
 * the boards (never gallery/scenes), keeps history's mtimes through the copy,
 * renders previews the vite port can serve, bridges the live-sync WebSocket,
 * restarts the API when its modules change, refuses --real while the container
 * owns the boards, and stops both children on Ctrl-C.
 *
 * Usage: node scripts/test-dev-all.mjs
 * Needs: node 22+, the `excalidraw` CLI on PATH (the catalogue render drives
 * it). Exits non-zero on failure. Writes only to a temp folder: HOME is
 * redirected, so the dev copy lands under it instead of ~/.cache.
 */
import { spawn } from "node:child_process";
import { gzipSync } from "node:zlib";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEV_ALL = join(ROOT, "scripts", "dev-all.mjs");
/* A worktree has no gallery/scenes, so the suite builds a fixture source and
   hands it to dev:all through DEV_SCENES_DIR; a full checkout uses the real one. */
const REAL_SOURCE = join(ROOT, "gallery", "scenes");
/* resolved in main(): the real folder when it exists, a fixture otherwise */
let SOURCE = process.env.DEV_SCENES_DIR ? resolve(process.env.DEV_SCENES_DIR) : REAL_SOURCE;
const CONTAINER = "excalidraw-boards";
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

const results = [];
let child = null;
let refused = null;
let tmp = null;
const extras = [];

function check(name, ok, detail = "") {
  const pass = Boolean(ok);
  results.push({ name, ok: pass, detail: String(detail || "") });
  process.stdout.write(`  ${pass ? "✓" : "✗"} ${name}${!pass && detail ? ` — ${detail}` : ""}\n`);
}

async function waitFor(predicate, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch {
      /* not ready yet */
    }
    await sleep(150);
  }
  return null;
}

/* Picking is bind-based, then confirmed by a connection: macOS lets a bind
   probe succeed next to a listener on the other family, and a port we hand to
   dev-all has to be genuinely free. */
async function freePort() {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const port = await new Promise((done, no) => {
      const probe = createServer();
      probe.unref();
      probe.once("error", no);
      probe.listen(0, () => {
        const { port: picked } = probe.address();
        probe.close(() => done(picked));
      });
    });
    if (!(await portBusy(port))) return port;
  }
  throw new Error("could not find a free port");
}

async function canConnect(host, port) {
  return new Promise((done) => {
    const socket = connect({ host, port });
    socket.unref();
    socket.once("connect", () => {
      socket.destroy();
      done(true);
    });
    socket.once("error", () => done(false));
    socket.setTimeout(500, () => {
      socket.destroy();
      done(false);
    });
  });
}

async function portBusy(port) {
  return (await canConnect("127.0.0.1", port)) || (await canConnect("::1", port));
}

function collect(target, sink) {
  target.stdout.on("data", (chunk) => sink(chunk));
  target.stderr.on("data", (chunk) => sink(chunk));
}

function exited(target, timeoutMs) {
  return new Promise((done) => {
    const timer = setTimeout(() => done(null), timeoutMs);
    target.once("close", (code, signal) => {
      clearTimeout(timer);
      done({ code, signal });
    });
  });
}

/** Start dev:all on throwaway ports, wait for health, then stop it again. */
async function startStack(home, extra = []) {
  const apiPort = await freePort();
  const vitePort = await freePort();
  let log = "";
  const proc = spawn(process.execPath, [DEV_ALL, "--port", String(apiPort), "--vite-port", String(vitePort), ...extra], {
    cwd: ROOT,
    env: { ...process.env, HOME: home, DEV_SCENES_DIR: SOURCE },
    stdio: ["ignore", "pipe", "pipe"],
  });
  extras.push(proc);
  collect(proc, (chunk) => {
    log += chunk.toString();
  });
  const health = await waitFor(() => readJson(`http://127.0.0.1:${apiPort}/api/health`), 90000);
  proc.kill("SIGINT");
  const stopped = await exited(proc, 20000);
  return { log, health, stopped };
}

function readJson(url) {
  return fetch(url).then(async (res) => (res.ok ? res.json() : null));
}

/** A board whose history carries a file we can compare mtimes for. */
async function historySample() {
  const boards = (await readdir(SOURCE, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => entry.name)
    .sort();
  for (const board of boards) {
    const changes = join(SOURCE, board, "history", "changes");
    try {
      const files = (await readdir(changes)).filter((name) => name.endsWith(".excalidraw.gz")).sort();
      if (files.length) return { board, file: join("history", "changes", files[0]) };
    } catch {
      /* no history folder on this board */
    }
    const index = join(SOURCE, board, "history", "index.json");
    if (existsSync(index)) return { board, file: join("history", "index.json") };
  }
  return null;
}

/** The smallest source folder dev:all can copy: two boards, one with history. */
async function buildFixtureSource(base) {
  const scene = (elements) => JSON.stringify({ type: "excalidraw", version: 2, source: "dev-all-test", elements, appState: { viewBackgroundColor: "#ffffff" }, files: {} });
  const rect = (id, x, y, stroke) => ({
    id, type: "rectangle", x, y, width: 200, height: 120, angle: 0, strokeColor: stroke, backgroundColor: "transparent",
    fillStyle: "solid", strokeWidth: 2, strokeStyle: "solid", roughness: 1, opacity: 100, groupIds: [], frameId: null,
    roundness: { type: 3 }, seed: 1, version: 1, versionNonce: 1, isDeleted: false, boundElements: null, updated: 1, link: null, locked: false,
  });
  /* board-alpha carries a history snapshot so the mtime assertion has a file */
  await mkdir(join(base, "board-alpha", "history", "changes"), { recursive: true });
  await writeFile(join(base, "board-alpha", "scene.excalidraw"), scene([rect("alpha-rect", 40, 40, "#1e1e1e")]));
  await writeFile(join(base, "board-alpha", "meta.json"), JSON.stringify({ title: "Board Alpha", updated: "2024-01-01T00:00:00.000Z" }));
  await writeFile(join(base, "board-alpha", "history", "index.json"), JSON.stringify({ current: null, changes: [], daily: [] }));
  const stamp = "2024-01-01T00-00-00-000Z";
  await writeFile(join(base, "board-alpha", "history", "changes", `${stamp}.excalidraw.gz`), gzipSync(scene([rect("alpha-old", 40, 40, "#e03131")])));
  /* board-beta is the plain case, no history folder */
  await mkdir(join(base, "board-beta"), { recursive: true });
  await writeFile(join(base, "board-beta", "scene.excalidraw"), scene([rect("beta-rect", 80, 60, "#1971c2")]));
  return base;
}

async function main() {
  tmp = await mkdtemp(join(tmpdir(), "dev-all-test-"));
  // a fresh worktree has the folder but no boards in it; the fixture keeps the
  // copy/mtime/thumbnail checks runnable there instead of asserting on nothing
  const hasBoards = await readdir(SOURCE, { withFileTypes: true }).then(
    (entries) => entries.some((entry) => entry.isDirectory() && !entry.name.startsWith(".")),
    () => false,
  );
  if (!hasBoards) {
    SOURCE = await buildFixtureSource(join(tmp, "scenes"));
    process.stdout.write(`  · no boards in gallery/scenes here, using a fixture source at ${SOURCE}\n`);
  }
  const home = join(tmp, "home");
  await mkdir(home, { recursive: true });
  const apiPort = await freePort();
  const vitePort = await freePort();
  const apiBase = `http://127.0.0.1:${apiPort}`;
  let viteHost = "localhost";
  const viteUrl = (path) => `http://${viteHost}:${vitePort}${path}`;

  /* Any of the three spellings is a legitimate answer; pick the one that works
     so the assertions do not depend on which family vite happened to bind. */
  const viteFetch = async (path) => {
    for (const host of [viteHost, "127.0.0.1", "[::1]", "localhost"]) {
      try {
        const res = await fetch(`http://${host}:${vitePort}${path}`);
        viteHost = host;
        return res;
      } catch {
        /* try the next spelling */
      }
    }
    return null;
  };

  let output = "";
  child = spawn(process.execPath, [DEV_ALL, "--port", String(apiPort), "--vite-port", String(vitePort)], {
    cwd: ROOT,
    env: { ...process.env, HOME: home, DEV_SCENES_DIR: SOURCE },
    stdio: ["ignore", "pipe", "pipe"],
  });
  collect(child, (chunk) => {
    output += chunk.toString();
  });

  const health = await waitFor(() => readJson(`${apiBase}/api/health`), 150000);
  check("dev:all starts the API (/api/health answers ok)", health?.ok === true, health ? "" : output.split("\n").slice(-8).join(" | "));

  const devData = join(home, ".cache", "excalidraw-boards-dev", "data");
  check(
    "the API runs on the dev copy, not gallery/scenes",
    Boolean(health) && resolve(health.dataDir) === devData && !resolve(health.dataDir).startsWith(REAL_SOURCE),
    health ? `dataDir=${health.dataDir}` : "no health answer",
  );

  const shell = await waitFor(async () => {
    const res = await viteFetch("/");
    if (!res?.ok) return null;
    const html = await res.text();
    return html.includes('id="root"') ? html : null;
  }, 60000);
  check("vite serves the editor shell on its own port", Boolean(shell), `port ${vitePort}`);

  const sample = await historySample();
  const mtimes = sample
    ? await Promise.all([SOURCE, devData].map((base) => stat(join(base, sample.board, sample.file)).then((s) => s.mtimeMs).catch(() => null)))
    : [null, null];
  check(
    "the dev copy preserved a history file's mtime",
    Boolean(sample) && mtimes[0] !== null && mtimes[1] !== null && Math.abs(mtimes[0] - mtimes[1]) <= 2,
    sample ? `${sample.board}/${sample.file} src=${mtimes[0]} copy=${mtimes[1]}` : "no history file found",
  );

  const boards = (await readdir(devData, { withFileTypes: true }).catch(() => []))
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => entry.name)
    .sort();
  let thumbnail = null;
  for (const board of boards) {
    const res = await viteFetch(`/gallery/thumbs/${encodeURIComponent(board)}.png`);
    if (!res?.ok) continue;
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length > 2000 && bytes.subarray(1, 4).toString() === "PNG") {
      thumbnail = board;
      break;
    }
  }
  check("a rendered thumbnail is served through the vite port", Boolean(thumbnail), thumbnail || `boards=${boards.length}`);

  const wsBoard = boards[0] || "board-unknown";
  const wsUrl = `ws://${viteHost}:${vitePort}/ws/board/${encodeURIComponent(wsBoard)}`;
  const opened = await new Promise((done) => {
    let socket = null;
    const timer = setTimeout(() => {
      try {
        socket?.close();
      } catch {
        /* already gone */
      }
      done(false);
    }, 15000);
    try {
      socket = new WebSocket(wsUrl);
    } catch {
      clearTimeout(timer);
      done(false);
      return;
    }
    socket.addEventListener(
      "open",
      () => {
        clearTimeout(timer);
        socket.close();
        done(true);
      },
      { once: true },
    );
    socket.addEventListener("error", () => {
      clearTimeout(timer);
      done(false);
    }, { once: true });
  });
  check("the live-sync WebSocket opens through the vite proxy", opened, wsUrl);

  const starts = () => [...output.matchAll(/\[api\] started \(pid (\d+)\)/g)].map((match) => Number(match[1]));
  const pidBefore = starts().at(-1);
  const mark = output.length;
  const serverFile = join(ROOT, "app", "server.mjs");
  const info = await stat(serverFile);
  await utimes(serverFile, info.atime, new Date());
  const announced = await waitFor(() => (output.slice(mark).includes("restarting") ? true : null), 20000);
  const revived = announced ? await waitFor(() => readJson(`${apiBase}/api/health`), 30000) : null;
  const pidAfter = starts().at(-1);
  check(
    "touching app/server.mjs restarts the API on the same port",
    Boolean(announced) && revived?.ok === true && pidAfter !== pidBefore,
    `pid ${pidBefore} -> ${pidAfter}, health=${revived?.ok}`,
  );

  /* --real must refuse before it touches anything: a docker stub on PATH is
     enough to make the check see the real container. */
  const stubDir = join(tmp, "bin");
  await mkdir(stubDir, { recursive: true });
  const stub = join(stubDir, "docker");
  await writeFile(stub, `#!/bin/sh\nprintf "%s\\n" "${CONTAINER}"\n`);
  await chmod(stub, 0o755);
  const realHome = join(tmp, "home-real");
  const realApiPort = await freePort();
  const realVitePort = await freePort();
  let refusedOut = "";
  refused = spawn(process.execPath, [DEV_ALL, "--real", "--port", String(realApiPort), "--vite-port", String(realVitePort)], {
    cwd: ROOT,
    env: { ...process.env, HOME: realHome, PATH: `${stubDir}:${process.env.PATH}` },
    stdio: ["ignore", "pipe", "pipe"],
  });
  collect(refused, (chunk) => {
    refusedOut += chunk.toString();
  });
  const refusal = await exited(refused, 20000);
  check(
    "--real refuses while the excalidraw-boards container runs",
    Boolean(refusal) && refusal.code !== 0 && /ข้อมูลจริง/.test(refusedOut) && /gallery\/scenes/.test(refusedOut) && new RegExp(CONTAINER).test(refusedOut) && !existsSync(join(realHome, ".cache")) && !(await portBusy(realApiPort)),
    `exit=${refusal?.code} signal=${refusal?.signal} output=${refusedOut.split("\n").filter(Boolean).slice(-2).join(" | ")}`,
  );

  child.kill("SIGINT");
  const stopped = await exited(child, 20000);
  const freed = await waitFor(async () => (!(await portBusy(apiPort)) && !(await portBusy(vitePort)) ? true : null), 10000);
  check(
    "Ctrl-C stops both children and frees their ports",
    Boolean(stopped) && stopped.code === 0 && Boolean(freed),
    `exit=${stopped?.code} signal=${stopped?.signal} apiFree=${!(await portBusy(apiPort))} viteFree=${!(await portBusy(vitePort))}`,
  );

  /* Reuse and --fresh against the copy this run just made: a marker inside the
     dev data survives a reuse and disappears when the copy is made again. */
  const marker = join(devData, ".reuse-marker");
  await writeFile(marker, "keep me").catch(() => {});
  const reuse = await startStack(home);
  const reused = /ใช้สำเนาเดิม/.test(reuse.log);
  const recopied = /คัดลอก \d+ กระดาน/.test(reuse.log);
  check(
    "a later run reuses the existing dev copy",
    reuse.health?.ok === true && reused && !recopied && existsSync(marker),
    `health=${reuse.health?.ok} reuse=${reused} recopied=${recopied} marker=${existsSync(marker)}`,
  );

  const fresh = await startStack(home, ["--fresh"]);
  const freshCopy = /คัดลอก \d+ กระดาน/.test(fresh.log);
  check(
    "--fresh copies the boards again",
    fresh.health?.ok === true && freshCopy && !existsSync(marker),
    `health=${fresh.health?.ok} copied=${freshCopy} marker=${existsSync(marker)} log=${fresh.log.split("\n").filter((line) => line.trim()).slice(-14).join(" | ")}`,
  );
}

try {
  await main();
} catch (error) {
  results.push({ name: "harness", ok: false, detail: error?.stack || String(error) });
  process.stdout.write(`  ✗ harness\n    ${error?.stack || error}\n`);
} finally {
  if (child && child.exitCode === null) child.kill("SIGKILL");
  if (refused && refused.exitCode === null) refused.kill("SIGKILL");
  for (const proc of extras) if (proc.exitCode === null) proc.kill("SIGKILL");
  if (tmp) await rm(tmp, { recursive: true, force: true });
}

const failed = results.filter((result) => !result.ok).length;
process.stdout.write(`\nnode scripts/test-dev-all.mjs — ${results.length - failed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
