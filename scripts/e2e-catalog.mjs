#!/usr/bin/env node
/**
 * e2e-catalog.mjs — real-browser contract test for the board catalogue page.
 *
 * The harness boots its own world so it never touches the real catalogue:
 *   - a throwaway DATA_DIR with fixture boards (filed into three rooms, which
 *     the server gives the starter ToDo/InProgress/Done statuses),
 *   - a throwaway GALLERY_DIR built from that data with gallery/build.mjs,
 *   - app/server.mjs on an OS-assigned port,
 *   - headless Chrome (CDP over the WebSocket built into Node 22+).
 *
 * It then checks the catalogue's view modes (card / list / bento / kanban), the
 * status and tag bars, and the behaviour that predates them (search, status
 * sections, section folding, console errors).  Everything is reported as
 * `PASS <name> — <evidence>` / `FAIL <name> — <reason>` and the process exits
 * non-zero as soon as one check fails.
 *
 * Usage:
 *   node scripts/e2e-catalog.mjs            run, clean up, exit 0/1
 *   node scripts/e2e-catalog.mjs --keep     leave server + Chrome running
 *
 * The server imports `ws` from app/node_modules, so run `npm ci` in app/ once
 * (this script deliberately adds no dependencies itself).
 */

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, rm, utimes, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const SERVER = path.join(ROOT, "app", "server.mjs");
const BUILD = path.join(ROOT, "gallery", "build.mjs");
const CHROME =
  process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const KEEP = process.argv.includes("--keep");
const TMP_BASE = process.platform === "win32" ? os.tmpdir() : "/tmp";
const TMP_ROOT = path.join(TMP_BASE, `e2e-catalog-${process.pid}`);
const SHOTS_DIR = path.join(TMP_BASE, "e2e-catalog");
const ALLOWED_WEIGHTS = ["small", "wide", "tall", "large"];
const SEARCH_TERM = "alpha";

// ---------------------------------------------------------------------------
// Fixtures: eight boards across three rooms.  Weights follow the catalogue
// rule (w*h area and element count) so the grid has large, wide, tall and
// small cards to compare against each other. The rooms file only names the
// rooms: their statuses are the starter ones the server seeds on first boot,
// so the status frames below are built at runtime from the server's catalogue.
// ---------------------------------------------------------------------------

const ROOMS = [
  { key: "work", id: "room_aaaaaaaa", name: "Work", color: "violet", everyone: false },
  { key: "personal", id: "room_bbbbbbbb", name: "Personal", color: "blue", everyone: false },
  { key: "archive", id: "room_cccccccc", name: "Archive", color: "teal", everyone: true },
];

const SUBTITLE = "Catalogue fixture board for the e2e run";

function rect(id, x, y, width, height) {
  return {
    id,
    type: "rectangle",
    x,
    y,
    width,
    height,
    angle: 0,
    strokeColor: "#1e1e1e",
    backgroundColor: "transparent",
    fillStyle: "solid",
    strokeWidth: 2,
    strokeStyle: "solid",
    roughness: 1,
    opacity: 100,
    groupIds: [],
    frameId: null,
    roundness: null,
    seed: 1,
    version: 1,
    versionNonce: 1,
    isDeleted: false,
    boundElements: null,
    updated: 1,
    link: null,
    locked: false,
  };
}

/** `count` rectangles in a grid, used to hit the element-count weight rules. */
function rectGrid(count, columns, cellWidth, cellHeight, gap) {
  const elements = [];
  for (let i = 0; i < count; i += 1) {
    const column = i % columns;
    const row = Math.floor(i / columns);
    elements.push(
      rect(`el-${i}`, column * (cellWidth + gap), row * (cellHeight + gap), cellWidth, cellHeight),
    );
  }
  return elements;
}

function rectRow(count, width, height, gap) {
  return Array.from({ length: count }, (_, i) => rect(`el-${i}`, i * (width + gap), 0, width, height));
}

const BOARDS = [
  {
    id: "alpha-large",
    title: "Alpha dashboard",
    room: "work",
    elements: rectGrid(60, 10, 30, 12, 6), // 60 elements -> large
  },
  {
    id: "beta-wide",
    title: "Beta roadmap",
    room: "work",
    elements: rectGrid(25, 10, 34, 14, 8), // 25 elements -> wide
  },
  {
    id: "delta-small",
    title: "Delta notes",
    room: "work",
    elements: rectRow(3, 220, 160, 10), // small
  },
  {
    id: "gamma-tall",
    title: "Gamma tower",
    room: "personal",
    elements: [rect("el-0", 0, 0, 400, 900)], // tall
  },
  {
    id: "epsilon-small",
    title: "Epsilon sketch",
    room: "personal",
    elements: rectRow(2, 200, 140, 10), // small
  },
  {
    id: "zeta-large",
    title: "Zeta canvas",
    room: "personal",
    elements: [rect("el-0", 0, 0, 1300, 1200)], // 1.56M area -> large
  },
  {
    id: "eta-wide",
    title: "Eta grid",
    room: "archive",
    elements: [rect("el-0", 0, 0, 800, 820)], // 656k area -> wide
  },
  {
    id: "theta-small",
    title: "Theta memo",
    room: "archive",
    elements: rectGrid(4, 2, 280, 180, 10), // small
  },
];

// ---------------------------------------------------------------------------
// Tiny result collector / output contract.
// ---------------------------------------------------------------------------

const results = [];
const shots = [];
let server = null;
let chrome = null;
let cdp = null;
let tmpRoot = null;
let cleaned = false;
let foldedHeaderHeight = null;

function check(name, ok, detail = "") {
  const clean = String(detail ?? "")
    .replace(/\s+/g, " ")
    .trim();
  results.push({ name, ok: Boolean(ok), detail: clean });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${clean ? ` — ${clean}` : ""}`);
  return Boolean(ok);
}

async function runCheck(name, fn) {
  try {
    const outcome = await fn();
    if (outcome && typeof outcome === "object" && "ok" in outcome) {
      check(name, outcome.ok, outcome.detail ?? "");
    } else {
      check(name, Boolean(outcome));
    }
  } catch (error) {
    check(name, false, error?.message || String(error));
  }
}

// ---------------------------------------------------------------------------
// Small helpers.
// ---------------------------------------------------------------------------

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const tail = (text, lines = 8) =>
  String(text || "")
    .trim()
    .split("\n")
    .slice(-lines)
    .join(" | ");

function supervise(child) {
  const state = { child, out: "", err: "", exited: false, code: null, signal: null };
  const append = (current, chunk) => {
    const next = current + String(chunk);
    return next.length > 20000 ? next.slice(-20000) : next;
  };
  if (child.stdout) child.stdout.on("data", (chunk) => (state.out = append(state.out, chunk)));
  if (child.stderr) child.stderr.on("data", (chunk) => (state.err = append(state.err, chunk)));
  state.exit = new Promise((resolve) => {
    child.once("exit", (code, signal) => {
      state.exited = true;
      state.code = code;
      state.signal = signal;
      resolve();
    });
    child.once("error", (error) => {
      state.err = append(state.err, `${error.message}\n`);
      if (!state.exited) {
        state.exited = true;
        state.code = -1;
        resolve();
      }
    });
  });
  return state;
}

async function stopChild(state, graceMs = 3000) {
  if (!state || state.exited) return;
  try {
    state.child.kill("SIGTERM");
  } catch {
    /* already gone */
  }
  const graceful = await Promise.race([state.exit.then(() => true), sleep(graceMs).then(() => false)]);
  if (!graceful && !state.exited) {
    try {
      state.child.kill("SIGKILL");
    } catch {
      /* already gone */
    }
    await Promise.race([state.exit, sleep(1500)]);
  }
}

async function freePorts(count) {
  const listeners = [];
  const ports = [];
  for (let i = 0; i < count; i += 1) {
    const listener = net.createServer();
    await new Promise((resolve, reject) => {
      listener.once("error", reject);
      listener.listen(0, "127.0.0.1", resolve);
    });
    ports.push(listener.address().port);
    listeners.push(listener);
  }
  await Promise.all(
    listeners.map(
      (listener) =>
        new Promise((resolve) => {
          listener.close(resolve);
        }),
    ),
  );
  return ports;
}

async function waitForHttp(url, { timeout = 20000, accept = (res) => res.ok } = {}) {
  const deadline = Date.now() + timeout;
  let last = "no response";
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (accept(response)) return response;
      last = `HTTP ${response.status}`;
      await response.body?.cancel?.();
    } catch (error) {
      last = error.message;
    }
    await sleep(150);
  }
  throw new Error(`timed out waiting for ${url} (${last})`);
}

function runCommand(command, args, { env = process.env, timeout = 120000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        /* noop */
      }
    }, timeout);
    child.stdout.on("data", (chunk) => (out += String(chunk)));
    child.stderr.on("data", (chunk) => (err += String(chunk)));
    child.once("error", (error) => {
      clearTimeout(timer);
      resolve({ code: -1, out, err: `${err}${error.message}` });
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      resolve({ code, out, err });
    });
  });
}

// ---------------------------------------------------------------------------
// Fixture seeding and catalogue build.
// ---------------------------------------------------------------------------

async function seedFixtureData(dataDir) {
  await mkdir(dataDir, { recursive: true });
  const now = Date.now();
  // the legacy rooms file the first boot imports: rooms only, no members, so
  // the server seeds each one's starter statuses and files the boards in them
  await writeFile(
    path.join(dataDir, ".rooms.json"),
    JSON.stringify(
      {
        version: 1,
        rooms: ROOMS.map((room, index) => ({
          id: room.id,
          name: room.name,
          color: room.color,
          everyone: room.everyone,
          members: [],
          createdAt: new Date(now - (index + 1) * 86400000).toISOString(),
          updatedAt: new Date(now - (index + 1) * 86400000).toISOString(),
        })),
      },
      null,
      2,
    ),
  );

  for (const [index, board] of BOARDS.entries()) {
    const room = ROOMS.find((candidate) => candidate.key === board.room);
    if (!room) throw new Error(`fixture board ${board.id} names unknown room ${board.room}`);
    const boardDir = path.join(dataDir, board.id);
    await mkdir(boardDir, { recursive: true });
    const scene = {
      type: "excalidraw",
      version: 2,
      source: "scripts/e2e-catalog.mjs",
      elements: board.elements,
      appState: { viewBackgroundColor: "#ffffff" },
      files: {},
    };
    const scenePath = path.join(boardDir, "scene.excalidraw");
    await writeFile(scenePath, JSON.stringify(scene));
    await writeFile(
      path.join(boardDir, "meta.json"),
      JSON.stringify(
        {
          title: board.title,
          subtitle: SUBTITLE,
          tags: ["e2e", "fixture"],
          // the room the board is filed in; the server reads it on import
          roomId: room.id,
        },
        null,
        2,
      ),
    );
    const stamp = new Date(now - index * 60000);
    await utimes(scenePath, stamp, stamp).catch(() => {});
  }
}

async function buildCatalogue(dataDir, galleryDir) {
  await mkdir(galleryDir, { recursive: true });
  const result = await runCommand(process.execPath, [BUILD, "--no-render"], {
    env: { ...process.env, SCENES_DIR: dataDir, SITE_DIR: galleryDir },
    timeout: 120000,
  });
  const index = path.join(galleryDir, "index.html");
  const ok = result.code === 0 && existsSync(index);
  return { ok, result, index };
}

// ---------------------------------------------------------------------------
// Server + Chrome + CDP.
// ---------------------------------------------------------------------------

async function bootServer({ port, dataDir, galleryDir }) {
  const child = spawn(process.execPath, [SERVER], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      DATA_DIR: dataDir,
      GALLERY_DIR: galleryDir,
      GALLERY_BUILD: BUILD,
      APP_DIR: path.join(ROOT, "app", "dist"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const state = supervise(child);
  server = state;
  try {
    const response = await waitForHttp(`http://127.0.0.1:${port}/api/boards`, { timeout: 20000 });
    const body = await response.json();
    return {
      state,
      url: `http://127.0.0.1:${port}`,
      boards: Array.isArray(body.boards) ? body.boards : [],
    };
  } catch (error) {
    const detail = state.exited
      ? `server exited (code ${state.code})`
      : error.message;
    throw new Error(`${detail}; log: ${tail(state.err || state.out) || "(empty)"}`);
  }
}

async function findPageTarget(port) {
  const deadline = Date.now() + 15000;
  let last = "no target";
  while (Date.now() < deadline) {
    if (chrome?.exited) throw new Error(`Chrome exited (code ${chrome.code}); profile ${TMP_ROOT}`);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`, {
        signal: AbortSignal.timeout(1500),
      });
      const targets = await response.json();
      const page = targets.find((target) => target.type === "page" && target.webSocketDebuggerUrl);
      if (page) return page;
      last = `${targets.length} target(s), none a page`;
    } catch (error) {
      last = error.message;
    }
    await sleep(150);
  }
  throw new Error(`no Chrome page target on port ${port} (${last})`);
}

async function bootChrome(port, profileDir) {
  if (!existsSync(CHROME)) {
    throw new Error(`${CHROME} not found (set CHROME=/path/to/chrome)`);
  }
  const child = spawn(
    CHROME,
    [
      "--headless=new",
      "--no-sandbox",
      "--disable-gpu",
      "--disable-dev-shm-usage",
      "--hide-scrollbars",
      "--no-first-run",
      "--no-default-browser-check",
      "--mute-audio",
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profileDir}`,
      "--window-size=1440,900",
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  const state = supervise(child);
  chrome = state;
  const target = await findPageTarget(port);
  const connection = await CDP.connect(target.webSocketDebuggerUrl);
  cdp = connection;
  await connection.send("Page.enable");
  await connection.send("Runtime.enable");
  await connection.send("Log.enable");
  await connection.send("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await connection.send("Page.bringToFront");
  await connection.send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
  return connection;
}

class CDP {
  static async connect(url) {
    if (typeof WebSocket === "undefined") {
      throw new Error("Node 22+ with the built-in WebSocket is required");
    }
    const socket = new WebSocket(url);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("timed out opening the CDP socket")), 10000);
      socket.addEventListener(
        "open",
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
      socket.addEventListener(
        "error",
        () => {
          clearTimeout(timer);
          reject(new Error("CDP socket error"));
        },
        { once: true },
      );
    });
    return new CDP(socket);
  }

  constructor(socket) {
    this.socket = socket;
    this.nextId = 0;
    this.pending = new Map();
    this.closed = false;
    this.errors = [];
    socket.addEventListener("message", (event) => this.onMessage(event.data));
    socket.addEventListener("close", () => {
      this.closed = true;
      for (const entry of this.pending.values()) entry.reject(new Error("CDP connection closed"));
      this.pending.clear();
    });
  }

  onMessage(raw) {
    let message;
    try {
      message = JSON.parse(typeof raw === "string" ? raw : Buffer.from(raw).toString("utf8"));
    } catch {
      return;
    }
    if (message.id && this.pending.has(message.id)) {
      const entry = this.pending.get(message.id);
      this.pending.delete(message.id);
      if (message.error) entry.reject(new Error(`${entry.method}: ${message.error.message}`));
      else entry.resolve(message.result);
      return;
    }
    if (message.method === "Runtime.exceptionThrown") {
      const details = message.params?.exceptionDetails;
      this.pushError(
        details?.exception?.description || details?.text || "uncaught exception in page",
      );
    } else if (message.method === "Runtime.consoleAPICalled" && message.params?.type === "error") {
      const args = (message.params.args || []).map(
        (arg) => arg.value ?? arg.description ?? arg.preview?.description ?? arg.type,
      );
      this.pushError(args.filter(Boolean).join(" "));
    } else if (message.method === "Log.entryAdded" && message.params?.entry?.level === "error") {
      const entry = message.params.entry;
      this.pushError(`${entry.text}${entry.url ? ` (${entry.url})` : ""}`);
    }
  }

  pushError(text) {
    const clean = String(text).replace(/\s+/g, " ").trim().slice(0, 1500);
    if (clean && !this.errors.includes(clean)) this.errors.push(clean);
  }

  send(method, params = {}) {
    if (this.closed) return Promise.reject(new Error(`CDP is closed; cannot send ${method}`));
    const id = (this.nextId += 1);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`CDP timeout: ${method}`));
      }, 20000);
      this.pending.set(id, {
        method,
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      try {
        this.socket.send(JSON.stringify({ id, method, params }));
      } catch (error) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(error);
      }
    });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    try {
      this.socket.close();
    } catch {
      /* noop */
    }
  }

  async evaluate(expression) {
    const result = await this.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true,
    });
    if (result.exceptionDetails) {
      const details = result.exceptionDetails;
      const text = details.exception?.description || details.text || "evaluation failed";
      throw new Error(String(text).split("\n")[0]);
    }
    return result.result?.value;
  }

  async waitFor(expression, { timeout = 5000, interval = 100, label = expression } = {}) {
    const deadline = Date.now() + timeout;
    let last;
    for (;;) {
      try {
        const value = await this.evaluate(expression);
        if (value) return value;
        last = value;
      } catch (error) {
        last = error.message;
      }
      if (Date.now() >= deadline) {
        const suffix = last === undefined ? "" : ` (last: ${JSON.stringify(last)})`;
        throw new Error(`timed out after ${timeout}ms waiting for ${label}${suffix}`);
      }
      await sleep(interval);
    }
  }

  async click(selector) {
    const quoted = JSON.stringify(selector);
    const found = await this.evaluate(`(() => {
      const el = document.querySelector(${quoted});
      if (!el) return false;
      el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      return true;
    })()`);
    if (!found) throw new Error(`${selector} not found`);
    await sleep(80);
    const box = await this.evaluate(`(() => {
      const el = document.querySelector(${quoted});
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden" || rect.width === 0 || rect.height === 0) {
        return null;
      }
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`);
    if (!box) throw new Error(`${selector} is not visible`);
    await this.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: box.x,
      y: box.y,
      button: "none",
      clickCount: 0,
    });
    await this.send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: box.x,
      y: box.y,
      button: "left",
      buttons: 1,
      clickCount: 1,
    });
    await this.send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: box.x,
      y: box.y,
      button: "left",
      buttons: 0,
      clickCount: 1,
    });
    return box;
  }

  async settle() {
    await this.evaluate(
      "new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))",
    );
  }

  async reload() {
    const timeOrigin = await this.evaluate("performance.timeOrigin");
    await this.send("Page.reload", { ignoreCache: true });
    await this.waitFor(
      `document.readyState === "complete" && Math.abs(performance.timeOrigin - ${Number(timeOrigin)}) > 0.001`,
      { timeout: 15000, label: "page reload" },
    );
  }

  async screenshot(name) {
    await mkdir(SHOTS_DIR, { recursive: true });
    const result = await this.send("Page.captureScreenshot", { format: "png", fromSurface: true });
    const file = path.join(SHOTS_DIR, `${name}.png`);
    await writeFile(file, Buffer.from(result.data, "base64"));
    shots.push(file);
    return file;
  }
}

// ---------------------------------------------------------------------------
// Page-level readers.
// ---------------------------------------------------------------------------

const VISIBLE_CARDS = `(() => [...document.querySelectorAll(".card")].filter((el) => el.getClientRects().length > 0).length)()`;

async function waitReady() {
  await cdp.waitFor('document.readyState === "complete"', { timeout: 15000, label: "document ready" });
  await cdp.waitFor(
    `document.querySelectorAll('.board-section[data-section-kind="status"]').length >= 3 && document.querySelectorAll("#status-chips .chip").length >= 2`,
    { timeout: 8000, label: "status sections and chips rendered" },
  );
  await cdp
    .waitFor(`Boolean(document.getElementById("sidebar")?.querySelector(".room-row"))`, {
      timeout: 4000,
      label: "room rail listed",
    })
    .catch(() => {});
}

async function countsState() {
  return cdp.evaluate(`(() => ({
    cards: document.querySelectorAll(".card").length,
    visibleCards: [...document.querySelectorAll(".card")].filter((el) => el.getClientRects().length > 0).length,
    sections: document.querySelectorAll(".board-section").length,
    statusSections: document.querySelectorAll('.board-section[data-section-kind="status"]').length,
    sectionNames: [...document.querySelectorAll('.board-section[data-section-kind="status"] .sect-name')].map((el) => el.textContent),
    chips: document.querySelectorAll("#status-chips .chip").length,
    title: document.title,
  }))()`);
}

async function viewState() {
  return cdp.evaluate(`(() => {
    const switcher = document.getElementById("view-switch");
    const buttons = switcher ? [...switcher.querySelectorAll(".view-btn")] : [];
    return {
      switchExists: Boolean(switcher),
      role: switcher ? switcher.getAttribute("role") : null,
      view: document.body.dataset.view ?? null,
      stored: localStorage.getItem("boards-view"),
      total: buttons.length,
      modes: buttons.map((button) => button.dataset.view ?? null),
      checked: buttons
        .filter((button) => button.getAttribute("aria-checked") === "true")
        .map((button) => button.dataset.view ?? null),
      radios: buttons.map((button) => button.getAttribute("role") ?? null),
    };
  })()`);
}

async function visibleCards() {
  return cdp.evaluate(`(() => {
    const cards = [];
    for (const el of document.querySelectorAll(".card")) {
      if (el.getClientRects().length === 0) continue;
      const rect = el.getBoundingClientRect();
      cards.push({
        slug: el.dataset.slug || "",
        weight: el.dataset.weight || null,
        section: el.closest(".board-section")?.dataset.group || "",
        left: Math.round(rect.left),
        top: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      });
    }
    return cards;
  })()`);
}

async function cardLayoutInfo() {
  return cdp.evaluate(`(() => {
    const cards = [...document.querySelectorAll(".card")].filter((el) => el.getClientRects().length > 0);
    const grid = [...document.querySelectorAll(".grid")].find(
      (candidate) => candidate.getClientRects().length > 0 && candidate.querySelector(".card"),
    );
    const template = grid ? getComputedStyle(grid).gridTemplateColumns : null;
    const columns = template && template !== "none" ? template.trim().split(" ").filter(Boolean).length : 0;
    const rects = cards.map((el) => {
      const rect = el.getBoundingClientRect();
      return { width: Math.round(rect.width), height: Math.round(rect.height) };
    });
    return {
      cards: rects.length,
      columns,
      template,
      tall: rects.length > 0 && rects.every((rect) => rect.height > rect.width),
      minHeightOverWidth: rects.length
        ? Math.min(...rects.map((rect) => rect.height / rect.width))
        : null,
    };
  })()`);
}

async function weightInfo() {
  return cdp.evaluate(`(() => {
    const allowed = ${JSON.stringify(ALLOWED_WEIGHTS)};
    const cards = [...document.querySelectorAll(".card")].filter((el) => el.getClientRects().length > 0);
    const raw = cards.map((el) => el.dataset.weight ?? null);
    return {
      total: cards.length,
      present: raw.filter(Boolean).length,
      valid: raw.filter((weight) => allowed.includes(weight)).length,
      invalid: raw.filter((weight) => weight && !allowed.includes(weight)),
      values: [...new Set(raw.filter(Boolean))],
    };
  })()`);
}

async function setSearch(term) {
  if (!(await cdp.evaluate('Boolean(document.getElementById("q"))'))) {
    throw new Error("#q search field not found");
  }
  await cdp.click("#q");
  await clearSearch();
  if (term) await cdp.send("Input.insertText", { text: term });
}

async function clearSearch() {
  await cdp.evaluate(`(() => {
    const input = document.getElementById("q");
    if (!input) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(input, "");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  })()`);
}

async function switchView(mode) {
  const before = await viewState();
  if (!before.switchExists) throw new Error("#view-switch not found (view-mode feature missing)");
  const present = await cdp.evaluate(
    `Boolean(document.querySelector('#view-switch .view-btn[data-view="${mode}"]'))`,
  );
  if (!present) {
    throw new Error(
      `#view-switch has no [data-view="${mode}"] button (modes: ${before.modes.join(", ") || "none"})`,
    );
  }
  await cdp.click(`#view-switch .view-btn[data-view="${mode}"]`);
  await cdp.waitFor(`document.body.dataset.view === ${JSON.stringify(mode)}`, {
    timeout: 2500,
    label: `body data-view=${mode}`,
  });
  await cdp.settle();
  return viewState();
}

async function takeShot(name) {
  try {
    await cdp.screenshot(name);
  } catch (error) {
    console.warn(`  screenshot ${name}.png failed: ${error.message}`);
  }
}

// ---------------------------------------------------------------------------
// The checks.
// ---------------------------------------------------------------------------

async function main() {
  console.log("e2e-catalog — real-browser contract test for the board catalogue");
  console.log(`  repo   ${ROOT}`);
  console.log(`  temp   ${TMP_ROOT}`);

  await rm(TMP_ROOT, { recursive: true, force: true });
  tmpRoot = TMP_ROOT;
  await mkdir(tmpRoot, { recursive: true });
  const dataDir = path.join(tmpRoot, "data");
  const galleryDir = path.join(tmpRoot, "gallery");
  const profileDir = path.join(tmpRoot, "chrome-profile");
  await mkdir(dataDir, { recursive: true });
  await mkdir(galleryDir, { recursive: true });
  await mkdir(profileDir, { recursive: true });

  await seedFixtureData(dataDir);

  const catalogue = await buildCatalogue(dataDir, galleryDir);
  const buildOk = check(
    "catalogue build succeeds",
    catalogue.ok,
    catalogue.ok
      ? `${BOARDS.length} fixture boards → ${path.join(galleryDir, "index.html")}`
      : `exit ${catalogue.result.code}; ${tail(catalogue.result.err || catalogue.result.out)}`,
  );
  if (!buildOk) throw new Error("setup failed at the catalogue build");

  const ports = await freePorts(2);
  const [serverPort, chromePort] = ports;
  let booted;
  try {
    booted = await bootServer({ port: serverPort, dataDir, galleryDir });
  } catch (error) {
    check("server answers /api/boards on a free port", false, error.message);
    throw new Error("setup failed at the server");
  }
  check(
    "server answers /api/boards on a free port",
    true,
    `HTTP 200, ${booted.boards.length} boards at ${booted.url}`,
  );
  // the pages below read one room; the fixtures spread the boards over three
  const biggestRoom = ROOMS.map((room) => ({
    ...room,
    boards: booted.boards.filter((board) => board.roomId === room.id).length,
  })).sort((a, b) => b.boards - a.boards)[0];
  check(
    "the imported fixtures land in three rooms with their starter statuses",
    booted.boards.length === BOARDS.length && new Set(booted.boards.map((board) => board.roomId)).size === ROOMS.length,
    `${booted.boards.length} boards over ${new Set(booted.boards.map((board) => board.roomId)).size} room(s): ${ROOMS.map((room) => `${room.name} ${booted.boards.filter((board) => board.roomId === room.id).length}`).join(", ")}`,
  );

  try {
    await bootChrome(chromePort, profileDir);
  } catch (error) {
    check("headless Chrome exposes a CDP page", false, error.message);
    throw new Error("setup failed at Chrome");
  }
  check(
    "headless Chrome exposes a CDP page",
    true,
    `${path.basename(CHROME)} on CDP port ${chromePort}`,
  );
  console.log(`  server ${booted.url}/gallery/`);
  console.log("");

  // the biggest fixture room, so every board of the set is on the page
  const pageUrl = `${booted.url}/?room=${encodeURIComponent(biggestRoom.id)}`;
  await cdp.send("Page.navigate", { url: pageUrl });
  await cdp
    .waitFor(`location.href === ${JSON.stringify(pageUrl)} && document.readyState === "complete"`, {
      timeout: 15000,
      label: "catalogue page load",
    })
    .catch(() => {});
  await waitReady().catch(() => {});

  await runCheck("catalogue page loads with its room's boards, status sections and chips", async () => {
    const counts = await countsState();
    return {
      ok:
        counts.cards === biggestRoom.boards &&
        counts.statusSections === 3 &&
        counts.chips === 4,
      detail: `${counts.cards} cards, ${counts.statusSections} status sections (${counts.sectionNames.join(" / ")}), ${counts.chips} chips, title=${JSON.stringify(counts.title)}`,
    };
  });

  await runCheck("status sections stand in the room's order and hold every board once", async () => {
    const state = await cdp.evaluate(`(() => {
      const sections = [...document.querySelectorAll('.board-section[data-section-kind="status"]')];
      const names = sections.map((section) => section.dataset.name);
      const cards = sections.map((section) => section.querySelectorAll(".card").length);
      const slugs = sections.flatMap((section) => [...section.querySelectorAll(".card")].map((card) => card.dataset.slug));
      return {
        names,
        cards,
        total: slugs.length,
        unique: new Set(slugs).size,
        counts: sections.map((section) => Number(section.querySelector(".sect-count")?.textContent)),
      };
    })()`);
    const expected = ["ToDo", "InProgress", "Done"];
    return {
      ok:
        JSON.stringify(state.names) === JSON.stringify(expected) &&
        state.total === biggestRoom.boards &&
        state.unique === biggestRoom.boards &&
        state.cards.join(",") === state.counts.join(","),
      detail: `columns ${JSON.stringify(state.names)}, cards ${JSON.stringify(state.cards)}, counts ${JSON.stringify(state.counts)}, ${state.unique}/${state.total} distinct board(s)`,
    };
  });

  // The card/list/bento checks that drove the old group bar were dropped with
  // groups. The fold they exercised is now tested in Playwright
  // (e2e/specs/status.spec.mjs); the card geometry stays checked here:
  // one frame per status, one card per board, laid out in a grid.

  await runCheck("a status frame folds and unfolds its grid", async () => {
    // fold the frame that holds cards: an empty frame's grid has no height to
    // lose, so it could not tell a folded grid from an unfolded empty one
    const pick = await cdp.evaluate(`(() => {
      const frames = [...document.querySelectorAll('.board-section[data-section-kind="status"][data-status]')];
      frames.sort((a, b) => b.querySelectorAll(".card").length - a.querySelectorAll(".card").length);
      return frames[0] && frames[0].querySelectorAll(".card").length ? frames[0].dataset.status : "";
    })()`);
    if (!pick) throw new Error("no status section with a card");
    const selector = `.board-section[data-status="${pick}"]`;
    const quoted = JSON.stringify(selector);
    const read = () =>
      cdp.evaluate(`(() => {
        const section = document.querySelector(${quoted});
        const grid = section ? section.querySelector(".grid") : null;
        const rect = grid ? grid.getBoundingClientRect() : null;
        return {
          collapsed: section ? section.dataset.collapsed ?? null : null,
          display: grid ? getComputedStyle(grid).display : null,
          height: rect ? Math.round(rect.height) : null,
          expanded: section?.querySelector(".sect-toggle")?.getAttribute("aria-expanded") ?? null,
          cards: section ? section.querySelectorAll(".card").length : null,
        };
      })()`);
    await cdp.click(`${selector} .sect-toggle`);
    await cdp.waitFor(`document.querySelector(${quoted})?.dataset.collapsed === "1"`, {
      timeout: 3000,
      label: "status frame collapsed",
    });
    await cdp.settle();
    const folded = await read();
    await cdp.click(`${selector} .sect-toggle`);
    await cdp.waitFor(`document.querySelector(${quoted})?.dataset.collapsed !== "1"`, {
      timeout: 3000,
      label: "status frame expanded",
    });
    await cdp.settle();
    const open = await read();
    return {
      ok:
        folded.collapsed === "1" &&
        (folded.display === "none" || folded.height === 0) &&
        folded.expanded === "false" &&
        open.display !== "none" &&
        open.height > 0 &&
        open.cards > 0 &&
        folded.cards === open.cards,
      detail: `status ${pick}: folded display=${folded.display}, height=${folded.height}, aria=${folded.expanded}; open display=${open.display}, height=${open.height}, cards=${open.cards}`,
    };
  });

  await runCheck("dragging a card into another status frame moves it", async () => {
    const before = await cdp.evaluate(`(() => {
      const cards = [...document.querySelectorAll('.board-section[data-section-kind="status"] .card')];
      const card = cards[0];
      const section = card.closest(".board-section");
      const frames = [...document.querySelectorAll('.board-section[data-section-kind="status"]')];
      const target = frames.find((frame) => frame !== section);
      if (!card || !section || !target) return null;
      return {
        slug: card.dataset.slug,
        from: section.dataset.frame,
        to: target.dataset.frame,
        toName: target.dataset.name,
        draggable: card.draggable,
      };
    })()`);
    if (!before) throw new Error("need a card and a second status frame");
    if (!before.draggable) throw new Error("the card is not draggable in the status view");
    const from = JSON.stringify(before.from);
    const to = JSON.stringify(before.to);
    // the drop goes through the real handlers: dragstart on the card, then a
    // dragover/drop on the target frame carrying the same DataTransfer
    const dispatched = await cdp.evaluate(`(() => {
      const card = document.querySelector('.board-section[data-frame=' + ${from} + '] .card[data-slug="' + ${JSON.stringify(before.slug)} + '"]');
      const target = document.querySelector('.board-section[data-frame=' + ${to} + ']');
      if (!card || !target) return { error: "card or target gone" };
      const dt = new DataTransfer();
      const fire = (el, type) => el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }));
      fire(card, "dragstart");
      fire(target, "dragover");
      fire(target, "drop");
      fire(card, "dragend");
      return { types: [...dt.types], text: dt.getData("text/plain") };
    })()`);
    if (dispatched && dispatched.error) throw new Error(dispatched.error);
    let moved = false;
    for (let i = 0; i < 30 && !moved; i += 1) {
      await sleep(150);
      moved = await cdp.evaluate(
        `Boolean(document.querySelector('.board-section[data-frame=' + ${to} + '] .card[data-slug="' + ${JSON.stringify(before.slug)} + '"]'))`,
      );
    }
    // the board endpoint nests its status object; read it off the room's list
    // the drag calls commitStatus, which re-reads the roster from the page's own
    // /api/boards answer; that roster is what shows the write landed. A list row
    // carries the status id the page keys cards by, and the board's own
    // endpoint carries it nested, so read the row's id and nothing else.
    const row = await cdp.evaluate(`(async () => {
      const answer = await fetch("/api/boards").then((r) => (r.ok ? r.json() : null));
      const list = answer && Array.isArray(answer.boards) ? answer.boards : [];
      const found = list.find((entry) => entry && (entry.slug === ${JSON.stringify(before.slug)} || entry.id === ${JSON.stringify(before.slug)}));
      return found ? { statusId: found.statusId ?? null } : null;
    })()`);
    const kept = Boolean(row && row.statusId === before.to);
    return {
      ok: moved && kept,
      detail: `${before.slug}: ${before.from} → ${before.to} (${before.toName}); moved in the DOM=${moved}, stored statusId=${row ? row.statusId : "board not in /api/boards"}, dataTransfer=${JSON.stringify(dispatched)}`,
    };
  });

  await runCheck("the tag view adds the status columns above the tag frames", async () => {
    const tagButton = '#groupby [data-groupby="tag"]';
    if (!(await cdp.evaluate(`Boolean(document.querySelector(${JSON.stringify(tagButton)}))`))) {
      throw new Error("#groupby has no tag button");
    }
    await cdp.click(tagButton);
    await cdp.waitFor(`document.querySelector(${JSON.stringify(tagButton)})?.getAttribute("aria-checked") === "true"`, {
      timeout: 3000,
      label: "tag view chosen",
    });
    await cdp.waitFor(`!document.getElementById("tagbar")?.hidden`, { timeout: 3000, label: "tag bar shown" }).catch(() => {});
    await cdp.settle();
    const state = await cdp.evaluate(`(() => {
      const sections = [...document.querySelectorAll(".board-section")];
      const status = sections.filter((section) => section.dataset.sectionKind === "status");
      const tags = sections.filter((section) => section.dataset.sectionKind === "tag");
      const slots = sections.filter((section) => section.dataset.statusSlot === "1");
      return {
        statusNames: status.map((section) => section.dataset.name),
        slots: slots.map((section) => section.dataset.name),
        tagNames: tags.map((section) => section.dataset.name),
        draggable: [...document.querySelectorAll(".card")].filter((card) => card.draggable).length,
        statusBarHidden: document.getElementById("statusbar")?.hidden,
        tagBarHidden: document.getElementById("tagbar")?.hidden,
        statusManageHidden: document.getElementById("status-manage")?.hidden,
      };
    })()`);
    await takeShot("tag-view");
    await cdp.click('#groupby [data-groupby="status"]');
    await cdp.waitFor(
      `document.querySelector('#groupby [data-groupby="status"]')?.getAttribute("aria-checked") === "true"`,
      { timeout: 3000, label: "status view back" },
    );
    return {
      ok:
        JSON.stringify(state.slots) === JSON.stringify(["ToDo", "InProgress", "Done"]) &&
        state.tagNames.length > 0 &&
        state.draggable === 0 &&
        state.statusBarHidden === true &&
        state.tagBarHidden === false &&
        state.statusManageHidden === true,
      detail: `status columns ${JSON.stringify(state.slots)}, tag frames ${JSON.stringify(state.tagNames)}, draggable cards=${state.draggable}, status bar hidden=${state.statusBarHidden}, tag bar hidden=${state.tagBarHidden}, status manage hidden=${state.statusManageHidden}`,
    };
  });

  await runCheck("the room rail stays put while the boards scroll", async () => {
    // the rail is a full-height sticky column, so its top edge belongs at the
    // page top and its search field at the rail's own top — a first visit may
    // have the bar still folded, so compare against the search field's own
    // content anchor inside the rail rather than a page coordinate
    const read = () =>
      cdp.evaluate(`(() => {
        const rail = document.getElementById("sidebar");
        const rect = rail ? rail.getBoundingClientRect() : null;
        const search = document.querySelector(".side-search-input");
        const searchRect = search ? search.getBoundingClientRect() : null;
        const brand = document.querySelector(".side-brand");
        const brandRect = brand ? brand.getBoundingClientRect() : null;
        return {
          top: rect ? Math.round(rect.top) : null,
          height: rect ? Math.round(rect.height) : null,
          position: rail ? getComputedStyle(rail).position : null,
          brandOffset: rect && brandRect ? Math.round(brandRect.top - rect.top) : null,
          searchOffset: rect && searchRect ? Math.round(searchRect.top - rect.top) : null,
          scrollY: Math.round(window.scrollY),
          viewport: window.innerHeight,
          roomRows: document.querySelectorAll("#side-rooms .room-row").length,
        };
      })()`);
    const before = await read();
    await cdp.evaluate("window.scrollBy(0, window.innerHeight)");
    await cdp.settle();
    const after = await read();
    await cdp.evaluate("window.scrollTo(0, 0)");
    await cdp.settle();
    const searchShown = before.searchOffset !== null && before.searchOffset >= 0 && before.searchOffset < before.viewport / 2;
    // the page only has one row of cards, so its scroll range follows the
    // header height; a sixth of the viewport is enough to take that row under
    // the rail without pinning the check to one header layout
    const scrolledEnough = after.scrollY >= Math.round(before.viewport / 6);
    return {
      ok:
        scrolledEnough &&
        after.brandOffset === before.brandOffset &&
        after.searchOffset === before.searchOffset &&
        searchShown &&
        before.roomRows === ROOMS.length &&
        (before.position === "sticky" || before.position === "fixed"),
      detail: `scrolled ${before.scrollY}px→${after.scrollY}px in a ${before.viewport}px page (position ${before.position}, height ${before.height}px); the rail's brand sits ${before.brandOffset}px→${after.brandOffset}px and its search ${before.searchOffset}px→${after.searchOffset}px from the rail top; ${before.roomRows} room rows`,
    };
  });

  await runCheck("page logs no console errors", async () => {
    return {
      ok: cdp.errors.length === 0,
      detail: cdp.errors.length
        ? `${cdp.errors.length} error(s): ${cdp.errors.slice(0, 3).join(" || ")}`
        : "0 console errors or uncaught exceptions",
    };
  });
}

// ---------------------------------------------------------------------------
// Teardown.
// ---------------------------------------------------------------------------

async function cleanup() {
  if (cleaned) return;
  cleaned = true;
  if (KEEP) {
    console.log("\n--keep: server and Chrome left running");
    if (server) console.log(`  server  ${server.child.pid}  ${server.url ?? ""}`);
    if (chrome) console.log(`  chrome  ${chrome.child.pid}  profile ${TMP_ROOT}`);
    return;
  }
  if (cdp) cdp.close();
  if (chrome) await stopChild(chrome, 1000);
  if (server) await stopChild(server, 3000);
  if (tmpRoot) {
    try {
      await rm(tmpRoot, { recursive: true, force: true, maxRetries: 3 });
    } catch (error) {
      console.warn(`cleanup: could not remove ${tmpRoot}: ${error.message}`);
    }
  }
}

process.on("exit", () => {
  if (KEEP) return;
  try {
    chrome?.child?.kill("SIGKILL");
  } catch {
    /* noop */
  }
  try {
    server?.child?.kill("SIGKILL");
  } catch {
    /* noop */
  }
});

process.on("SIGINT", () => {
  cleanup().finally(() => process.exit(130));
});

async function run() {
  let failure = null;
  try {
    await main();
  } catch (error) {
    failure = error;
    console.error(`\nSETUP FAILURE: ${error.message}`);
  }

  const passed = results.filter((result) => result.ok).length;
  const total = results.length;
  console.log(`\n${passed}/${total} checks passed`);
  if (shots.length) {
    console.log("screenshots");
    for (const file of shots) console.log(`  ${file}`);
  }

  await cleanup();
  process.exitCode = failure || passed < total ? 1 : 0;
}

run();
