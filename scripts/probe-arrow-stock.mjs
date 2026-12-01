#!/usr/bin/env node
/**
 * scripts/probe-arrow-stock.mjs — proves arrow tips behave like stock Excalidraw.
 *
 * Draws a rectangle and an arrow with real mouse drags, checks that a tip
 * dragged 30 px outside the shape stays under the pointer (no magnet pulls it
 * onto the outline), that the release leaves Excalidraw's own binding with the
 * gap it measured, and that moving the shape keeps Excalidraw's default focus
 * binding instead of a fixed point. A board seeded with an old pinned arrow
 * (the removed feature left `customData.arrowPin` behind) must still open and
 * paint, without being migrated, and two idle tabs must push nothing over the
 * socket for 15 s.
 *
 *   node scripts/probe-arrow-stock.mjs
 *
 * Build first (`cd app && npm run build`). Screenshots go to
 * /tmp/probe-arrow-stock (override with ARROW_SHOTS). Chrome is taken from
 * $CHROME or the macOS app. Exits non-zero when a check fails; the run leaves
 * no boards behind.
 */

import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "../app/node_modules/ws/index.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SHOTS = process.env.ARROW_SHOTS || "/tmp/probe-arrow-stock";
const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const BOARD = "arrow-stock-probe";
const LEGACY = "arrow-stock-legacy";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const fails = [];
let passed = 0;

function check(name, ok, detail = "") {
  if (ok) {
    passed += 1;
    console.log(`PASS  ${name}`);
  } else {
    fails.push(name);
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

function record(name, value) {
  console.log(`      ${name}: ${typeof value === "string" ? value : JSON.stringify(value)}`);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.events = new Map();
    ws.on("message", (raw) => {
      const message = JSON.parse(raw.toString());
      if (message.id) {
        const entry = this.pending.get(message.id);
        if (!entry) return;
        this.pending.delete(message.id);
        if (message.error) entry.reject(new Error(`${message.error.code}: ${message.error.message}`));
        else entry.resolve(message.result || {});
        return;
      }
      const handlers = this.events.get(message.method);
      if (handlers) handlers.forEach((fn) => fn(message.params));
    });
  }

  on(method, fn) {
    if (!this.events.has(method)) this.events.set(method, new Set());
    this.events.get(method).add(fn);
  }

  send(method, params = {}) {
    this.id += 1;
    const id = this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression) {
    const result = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture: true });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || "evaluate failed");
    }
    return result.result?.value;
  }

  async waitFor(expression, { timeout = 15000, interval = 100, label = expression } = {}) {
    const deadline = Date.now() + timeout;
    let last = "";
    while (Date.now() < deadline) {
      try {
        if (await this.evaluate(expression)) return true;
      } catch (error) {
        last = error.message;
      }
      await sleep(interval);
    }
    throw new Error(`timeout waiting for ${label} ${last}`);
  }

  async navigate(url) {
    await this.send("Page.navigate", { url });
    await this.waitFor("document.readyState === 'complete'", { label: `load ${url}` });
  }

  viewport(width, height) {
    if (width == null) return this.send("Emulation.clearDeviceMetricsOverride");
    return this.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
  }

  key(key, code, virtualKey) {
    const base = { key, code, windowsVirtualKeyCode: virtualKey, nativeVirtualKeyCode: virtualKey };
    const printable = key.length === 1 ? { text: key, unmodifiedText: key } : {};
    return this.send("Input.dispatchKeyEvent", { type: "keyDown", ...base, ...printable }).then(() =>
      this.send("Input.dispatchKeyEvent", { type: "keyUp", ...base }),
    );
  }

  mouse(type, x, y, extra = {}) {
    return this.send("Input.dispatchMouseEvent", { type, x, y, ...extra });
  }

  async drag(sx, sy, ex, ey, steps = 10) {
    await this.mouse("mouseMoved", sx, sy, { button: "none", buttons: 0 });
    await this.mouse("mousePressed", sx, sy, { button: "left", buttons: 1, clickCount: 1 });
    for (let i = 1; i <= steps; i += 1) {
      await this.mouse("mouseMoved", sx + ((ex - sx) * i) / steps, sy + ((ey - sy) * i) / steps, { button: "left", buttons: 1 });
      await sleep(25);
    }
    await this.mouse("mouseReleased", ex, ey, { button: "left", buttons: 0, clickCount: 1 });
  }

  async screenshot(file) {
    const shot = await this.send("Page.captureScreenshot", { format: "png" });
    await writeFile(file, Buffer.from(shot.data, "base64"));
  }
}

/* Every WebSocket send is counted so the idle check can prove the editor is
   not re-saving a board nobody edits. Installed before the page loads, because
   the editor opens its socket during mount. */
const SEND_COUNTER = `window.__sends = 0; const __send = WebSocket.prototype.send; WebSocket.prototype.send = function (...args) { window.__sends += 1; return __send.apply(this, args); };`;

/* Uncaught page exceptions and console errors, reported by the last check. */
const PAGE_ERRORS = [];

/**
 * The scene as the checks need it: the draft arrow while it is dragged, every
 * arrow's world-space ends and binding, the rectangle, and anything that still
 * carries the removed pin.
 */
const SCENE = `(() => {
  const api = window.__boardsApi;
  const state = api.getAppState();
  const elements = api.getSceneElements();
  const draft = state.newElement;
  const world = (el, point) => ({ x: el.x + point[0], y: el.y + point[1] });
  const arrows = elements.filter((el) => el.type === "arrow" && !el.isDeleted);
  const magnets = [...document.querySelectorAll("[class]")].filter((el) => (el.getAttribute("class") || "").includes("arrow-magnet")).length;
  return {
    zoom: state.zoom?.value ?? 1,
    scrollX: state.scrollX ?? 0,
    scrollY: state.scrollY ?? 0,
    offsetLeft: state.offsetLeft ?? 0,
    offsetTop: state.offsetTop ?? 0,
    draft: draft && draft.points?.length ? world(draft, draft.points[draft.points.length - 1]) : null,
    rect: (() => {
      const el = elements.find((entry) => entry.type === "rectangle" && !entry.isDeleted);
      return el && { id: el.id, x: el.x, y: el.y, width: el.width, height: el.height };
    })(),
    arrows: arrows.map((el) => ({
      id: el.id,
      start: world(el, el.points[0]),
      end: world(el, el.points[el.points.length - 1]),
      endBinding: el.endBinding,
      pin: el.customData?.arrowPin ?? null,
    })),
    pins: elements.filter((el) => el.customData?.arrowPin).map((el) => el.id),
    magnets,
  };
})()`;

/** Dark ink inside a scene-space box, read back from the static canvas. */
const inkIn = (box) => `(() => {
  const box = ${JSON.stringify(box)};
  const api = window.__boardsApi;
  const state = api.getAppState();
  const zoom = state.zoom?.value ?? 1;
  const canvas = [...document.querySelectorAll("canvas.excalidraw__canvas")].find((el) => !el.classList.contains("interactive"));
  if (!canvas) return null;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const dpr = canvas.width / canvas.getBoundingClientRect().width;
  const left = Math.round(((box.x + (state.scrollX ?? 0)) * zoom + (state.offsetLeft ?? 0)) * dpr);
  const top = Math.round(((box.y + (state.scrollY ?? 0)) * zoom + (state.offsetTop ?? 0)) * dpr);
  const width = Math.max(1, Math.round(box.width * zoom * dpr));
  const height = Math.max(1, Math.round(box.height * zoom * dpr));
  const data = ctx.getImageData(left, top, width, height).data;
  let dark = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] > 120 && data[i] < 110 && data[i + 1] < 110 && data[i + 2] < 110) dark += 1;
  }
  return { dark, width, height };
})()`;

let server;
let serverProc;
let chromeProc;
let dataDir;
let galleryDir;
let cdp;
let debugPort = 0;

async function startServer() {
  const port = await freePort();
  dataDir = await mkdtemp(path.join(os.tmpdir(), "arrow-stock-data-"));
  galleryDir = await mkdtemp(path.join(os.tmpdir(), "arrow-stock-gallery-"));
  serverProc = spawn(process.execPath, ["app/server.mjs"], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, GALLERY_DIR: galleryDir },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  serverProc.stdout.on("data", (chunk) => (log += chunk));
  serverProc.stderr.on("data", (chunk) => (log += chunk));
  server = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 200; i += 1) {
    try {
      const health = await fetch(`${server}/api/health`);
      if (health.ok) {
        const body = await health.json();
        if (!body.dataDir || !body.dataDir.includes(os.tmpdir())) {
          throw new Error(`server is not on a throwaway DATA_DIR: ${body.dataDir}`);
        }
        return;
      }
    } catch (error) {
      if (String(error.message).includes("throwaway")) throw error;
    }
    await sleep(100);
  }
  throw new Error(`server did not start: ${log.slice(-400)}`);
}

async function startChrome() {
  debugPort = await freePort();
  const port = debugPort;
  const profile = await mkdtemp(path.join(os.tmpdir(), "arrow-stock-chrome-"));
  chromeProc = spawn(
    CHROME,
    [
      "--headless=new",
      "--no-sandbox",
      "--disable-gpu",
      "--disable-dev-shm-usage",
      "--hide-scrollbars",
      "--no-first-run",
      "--no-default-browser-check",
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      "--window-size=1440,900",
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  let targets = null;
  for (let i = 0; i < 120; i += 1) {
    try {
      targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      if (targets.some((target) => target.type === "page")) break;
    } catch {
      /* not up yet */
    }
    await sleep(100);
  }
  const page = targets?.find((target) => target.type === "page");
  if (!page) throw new Error("chrome did not offer a page target");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", reject);
  });
  cdp = new CDP(ws);
  cdp.on("Runtime.exceptionThrown", (params) => {
    const detail = params.exceptionDetails;
    const text = detail?.exception?.description || detail?.text || "unknown exception";
    PAGE_ERRORS.push(text.split("\n")[0]);
  });
  cdp.on("Runtime.consoleAPICalled", (params) => {
    if (params.type !== "error") return;
    const text = (params.args || []).map((arg) => arg.value ?? arg.description ?? "").join(" ").slice(0, 200);
    PAGE_ERRORS.push(`console.error: ${text}`);
  });
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: SEND_COUNTER });
  return profile;
}

async function api(pathname, init) {
  const response = await fetch(`${server}${pathname}`, init);
  let body = null;
  try {
    body = await response.json();
  } catch {
    /* not json */
  }
  return { status: response.status, body };
}

async function createBoard(name) {
  const created = await api("/api/boards", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name }),
  });
  if (created.status !== 200 && created.status !== 201) {
    throw new Error(`could not create board ${name}: ${created.status} ${JSON.stringify(created.body)}`);
  }
  return created.body;
}

async function openBoard(id) {
  await cdp.navigate(`${server}/b/${id}`);
  await cdp.waitFor(`document.readyState === "complete" && !!window.__boardsApi`, { label: `board ${id} ready` });
  await cdp.evaluate(`window.__boardsApi.updateScene({ appState: { scrollX: 0, scrollY: 0, zoom: { value: 1 } }, captureUpdate: "NEVER" })`);
  await sleep(900);
}

/* A second tab on the same board, for the idle check: a fresh target keeps its
   own page, so two mounts really do share one socket room. */
async function openTab(url) {
  const response = await fetch(`http://127.0.0.1:${debugPort}/json/new?${encodeURIComponent(url)}`, { method: "PUT" });
  const target = await response.json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", reject);
  });
  const tab = new CDP(ws);
  await tab.send("Page.enable");
  await tab.send("Runtime.enable");
  await tab.send("Page.addScriptToEvaluateOnNewDocument", { source: SEND_COUNTER });
  return tab;
}

/* ---------------------------------------------------------------- helpers */

async function canvasRect() {
  return cdp.evaluate(
    `(() => { const r = document.querySelector(".canvas")?.getBoundingClientRect(); return r && { left: r.left, top: r.top, width: r.width, height: r.height }; })()`,
  );
}

/** Client point -> scene point, using the view the board is currently drawn in. */
function toScene(view, rect, point) {
  return {
    x: (point.x - rect.left - view.offsetLeft) / view.zoom - view.scrollX,
    y: (point.y - rect.top - view.offsetTop) / view.zoom - view.scrollY,
  };
}

const near = (a, b, tolerance = 1.5) => Boolean(a && b) && Math.hypot(a.x - b.x, a.y - b.y) <= tolerance;
const away = (a, b) => Boolean(a && b) && Math.hypot(a.x - b.x, a.y - b.y);

/** Distance from a scene point to a rectangle's outline; inside counts too. */
function distanceToRect(point, rect) {
  const dx = Math.max(rect.x - point.x, 0, point.x - (rect.x + rect.width));
  const dy = Math.max(rect.y - point.y, 0, point.y - (rect.y + rect.height));
  if (dx === 0 && dy === 0) {
    return Math.min(point.x - rect.x, rect.x + rect.width - point.x, point.y - rect.y, rect.y + rect.height - point.y);
  }
  return Math.hypot(dx, dy);
}

/** Perpendicular distance from a point to the line through two points. */
function pointLineDistance(point, a, b) {
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  if (!length) return Math.hypot(point.x - a.x, point.y - a.y);
  return Math.abs((point.x - a.x) * (b.y - a.y) - (point.y - a.y) * (b.x - a.x)) / length;
}

async function pressAt(x, y) {
  await cdp.mouse("mouseMoved", x, y, { button: "none", buttons: 0 });
  await cdp.mouse("mousePressed", x, y, { button: "left", buttons: 1, clickCount: 1 });
}

/** A real mouse drag that stops short of the release, so the draft can be read. */
async function dragAndHold(from, to, steps = 10) {
  await pressAt(from.x, from.y);
  for (let i = 1; i <= steps; i += 1) {
    await cdp.mouse("mouseMoved", from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps, {
      button: "left",
      buttons: 1,
    });
    await sleep(25);
  }
  await sleep(200);
}

async function releaseAt(point) {
  await cdp.mouse("mouseReleased", point.x, point.y, { button: "left", buttons: 0, clickCount: 1 });
  await sleep(700);
}

/* ---------------------------------------------------------------- fixtures */

/* The rectangle is 220x160, so Excalidraw's own binding gap (max 32 px for
   this size) accepts a tip dropped 30 px outside the edge — which is exactly
   where the removed magnet used to pull the tip onto the outline. */
const RECT_BOX = { x: 300, y: 260, width: 220, height: 160 };
const OUTSIDE_GAP = 30;

const INK = {
  strokeColor: "#1e1e1e",
  backgroundColor: "transparent",
  fillStyle: "solid",
  strokeWidth: 2,
  strokeStyle: "solid",
  roughness: 1,
  opacity: 100,
  angle: 0,
  groupIds: [],
  frameId: null,
  link: null,
  locked: false,
};

/* A board written by the removed feature: the arrow carries the pin the old
   heal pass stored, and the scene must open untouched. Stock Excalidraw
   ignores `customData.arrowPin`, so the fixture is the legacy data check. */
function legacyScene() {
  const rect = {
    id: "legacy-rect",
    type: "rectangle",
    x: 120,
    y: 120,
    width: 220,
    height: 160,
    roundness: { type: 3 },
    ...INK,
    seed: 31,
    version: 1,
    versionNonce: 31,
    isDeleted: false,
    updated: 1,
    index: "a1",
    boundElements: [{ id: "legacy-arrow", type: "arrow" }],
  };
  const arrow = {
    id: "legacy-arrow",
    type: "arrow",
    x: 500,
    y: 200,
    width: 160,
    height: 0,
    ...INK,
    roundness: { type: 2 },
    seed: 32,
    version: 1,
    versionNonce: 32,
    isDeleted: false,
    updated: 1,
    index: "a2",
    boundElements: [],
    points: [
      [0, 0],
      [-160, 0],
    ],
    lastCommittedPoint: null,
    startBinding: null,
    endBinding: { elementId: "legacy-rect", focus: 0, gap: 0 },
    startArrowhead: null,
    endArrowhead: "arrow",
    elbowed: false,
    customData: {
      arrowPin: {
        end: {
          u: 1,
          v: 0.5,
          elementId: "legacy-rect",
          shape: { x: 120, y: 120, width: 220, height: 160, angle: 0, type: "rectangle" },
          other: [500, 200],
        },
      },
    },
  };
  return {
    type: "excalidraw",
    version: 2,
    source: "probe-arrow-stock",
    elements: [rect, arrow],
    appState: { viewBackgroundColor: "#ffffff" },
    files: {},
  };
}

/* -------------------------------------------------------------------- run */

async function run() {
  await mkdir(SHOTS, { recursive: true });
  await startServer();
  await startChrome();
  await cdp.viewport(1400, 900);

  await createBoard(BOARD);
  await openBoard(BOARD);
  const rect = await canvasRect();
  check("the editor is open on a fresh board", Boolean(rect) && rect.width > 1000, JSON.stringify(rect));

  const overlay = await cdp.evaluate(
    `[...document.querySelectorAll("[class]")].filter((el) => (el.getAttribute("class") || "").includes("arrow-magnet")).length`,
  );
  check("the removed magnet overlay is not mounted", overlay === 0, String(overlay));

  /* focus the canvas so tool shortcuts are read */
  await cdp.mouse("mouseMoved", rect.left + 900, rect.top + 120, { button: "none", buttons: 0 });
  await cdp.mouse("mousePressed", rect.left + 900, rect.top + 120, { button: "left", buttons: 1, clickCount: 1 });
  await cdp.mouse("mouseReleased", rect.left + 900, rect.top + 120, { button: "left", buttons: 0, clickCount: 1 });
  await sleep(200);

  /* ------------------------------------------------- draw the rectangle */
  await cdp.key("r", "KeyR", 82);
  await cdp.drag(
    rect.left + RECT_BOX.x,
    rect.top + RECT_BOX.y,
    rect.left + RECT_BOX.x + RECT_BOX.width,
    rect.top + RECT_BOX.y + RECT_BOX.height,
    12,
  );
  await sleep(500);
  const drawn = await cdp.evaluate(SCENE);
  check(
    "a rectangle is drawn where the mouse dragged",
    Boolean(drawn.rect) &&
      Math.abs(drawn.rect.x - RECT_BOX.x) <= 2 &&
      Math.abs(drawn.rect.y - RECT_BOX.y) <= 2 &&
      Math.abs(drawn.rect.width - RECT_BOX.width) <= 2 &&
      Math.abs(drawn.rect.height - RECT_BOX.height) <= 2,
    JSON.stringify(drawn.rect),
  );
  const shape = drawn.rect;

  /* ------------------------------------ arrow tip 30 px outside the edge */
  await cdp.key("a", "KeyA", 65);
  await sleep(160);
  const arrowStart = { x: rect.left + 700, y: rect.top + 340 };
  const arrowEnd = { x: rect.left + shape.x + shape.width + OUTSIDE_GAP, y: rect.top + 340 };
  await dragAndHold(arrowStart, arrowEnd);
  const held = await cdp.evaluate(SCENE);
  const pointer = toScene(held, rect, arrowEnd);
  check(
    "while the tip is dragged 30 px outside the edge it stays under the pointer",
    near(held.draft, pointer, 1.5),
    JSON.stringify({ draft: held.draft, pointer }),
  );
  check("no magnet mark appears while the tip is near the shape", held.magnets === 0, String(held.magnets));
  check("dragging writes no customData.arrowPin", held.pins.length === 0, JSON.stringify(held.pins));
  await cdp.screenshot(path.join(SHOTS, "arrow-held-outside.png"));

  await releaseAt(arrowEnd);
  await cdp.key("Escape", "Escape", 27);
  await sleep(400);
  const released = await cdp.evaluate(SCENE);
  const outside = released.arrows.at(-1);
  const gap = outside ? distanceToRect(outside.end, released.rect) : NaN;
  record("released endBinding", outside?.endBinding ?? null);
  record("released tip gap to the outline", Number.isFinite(gap) ? gap.toFixed(2) : "n/a");
  check(
    "the released tip stays where the pointer left it, 30 px outside the edge",
    Boolean(outside) && near(outside.end, pointer, 2) && Math.abs(gap - OUTSIDE_GAP) <= 3,
    JSON.stringify({ end: outside?.end, pointer, gap }),
  );
  check(
    "stock Excalidraw binds the dropped tip and records the gap it measured",
    Boolean(outside?.endBinding) &&
      outside.endBinding.elementId === shape.id &&
      outside.endBinding.gap >= OUTSIDE_GAP - 5,
    JSON.stringify(outside?.endBinding),
  );
  check("the release writes no customData.arrowPin", released.pins.length === 0, JSON.stringify(released.pins));
  await cdp.screenshot(path.join(SHOTS, "arrow-released-outside.png"));

  /* --------------------------------- arrow released inside the edge binds */
  await cdp.key("a", "KeyA", 65);
  await sleep(160);
  const innerStart = { x: rect.left + 700, y: rect.top + 380 };
  const innerEnd = { x: rect.left + shape.x + shape.width - 5, y: rect.top + 380 };
  await dragAndHold(innerStart, innerEnd, 10);
  await releaseAt(innerEnd);
  await cdp.key("Escape", "Escape", 27);
  await sleep(500);
  const boundScene = await cdp.evaluate(SCENE);
  const inner = boundScene.arrows.at(-1);
  record("inside-drop endBinding", inner?.endBinding ?? null);
  check(
    "an arrow dropped inside the edge binds to the shape",
    Boolean(inner?.endBinding) && inner.endBinding.elementId === shape.id,
    JSON.stringify(inner?.endBinding),
  );
  check("the second release writes no customData.arrowPin", boundScene.pins.length === 0, JSON.stringify(boundScene.pins));

  /* --------------------------------------- move the shape: tips follow */
  const beforeMove = await cdp.evaluate(SCENE);
  /* an unfilled shape is only hit on its outline, so grab the top edge */
  const grab = {
    x: rect.left + beforeMove.rect.x + beforeMove.rect.width / 2,
    y: rect.top + beforeMove.rect.y,
  };
  await cdp.drag(grab.x, grab.y, grab.x + 140, grab.y + 90, 12);
  await sleep(900);
  const moved = await cdp.evaluate(SCENE);
  check(
    "the rectangle moved with the drag",
    Math.abs(moved.rect.x - (RECT_BOX.x + 140)) <= 3 && Math.abs(moved.rect.y - (RECT_BOX.y + 90)) <= 3,
    JSON.stringify(moved.rect),
  );

  const afterOutside = moved.arrows.find((arrow) => arrow.id === outside.id);
  const afterInner = moved.arrows.find((arrow) => arrow.id === inner.id);
  const movedCentre = { x: moved.rect.x + moved.rect.width / 2, y: moved.rect.y + moved.rect.height / 2 };
  const gapAfter = afterOutside ? distanceToRect(afterOutside.end, moved.rect) : NaN;
  const gapAfterInner = afterInner ? distanceToRect(afterInner.end, moved.rect) : NaN;
  record("moved tip of the outside arrow", afterOutside?.end ?? null);
  record("moved gap of the outside arrow", Number.isFinite(gapAfter) ? gapAfter.toFixed(2) : "n/a");
  record("moved tip of the inside arrow", afterInner?.end ?? null);
  record("moved gap of the inside arrow", Number.isFinite(gapAfterInner) ? gapAfterInner.toFixed(2) : "n/a");
  check(
    "moving the shape keeps the binding record and its gap, not a fixed pin",
    Boolean(afterOutside?.endBinding) &&
      afterOutside.endBinding.elementId === moved.rect.id &&
      afterOutside.endBinding.focus === outside.endBinding.focus &&
      afterOutside.endBinding.gap === outside.endBinding.gap &&
      away(afterOutside.end, outside.end) > 20 &&
      gapAfter >= 8 &&
      gapAfter <= 40,
    JSON.stringify({ binding: afterOutside?.endBinding, gapAfter, end: afterOutside?.end }),
  );
  check(
    "the followed tip sits on Excalidraw's focus ray from the other end through the shape centre",
    pointLineDistance(afterOutside.end, afterOutside.start, movedCentre) <= 1.5,
    JSON.stringify({ end: afterOutside?.end, start: afterOutside?.start, centre: movedCentre }),
  );
  check(
    "a tip dropped inside the edge keeps its small gap on the moved outline",
    Boolean(afterInner?.endBinding) &&
      afterInner.endBinding.elementId === moved.rect.id &&
      away(afterInner.end, inner.end) > 20 &&
      gapAfterInner > 1 &&
      gapAfterInner <= (inner.endBinding?.gap ?? 5) + 3,
    JSON.stringify({ binding: afterInner?.endBinding, end: afterInner?.end, gapAfterInner }),
  );
  check("moving the shape writes no customData.arrowPin", moved.pins.length === 0, JSON.stringify(moved.pins));
  await cdp.screenshot(path.join(SHOTS, "arrow-moved-shape.png"));

  /* ------------------------------------------------------- idle: two tabs */
  await openBoard(BOARD);
  await sleep(2500); // let the last edit's debounce land
  const watcher = await openTab(`${server}/b/${BOARD}`);
  await watcher.waitFor(`!!window.__boardsApi && document.readyState === "complete"`, { label: "second tab on the board" });
  await sleep(2500);
  await cdp.evaluate("window.__sends = 0");
  await watcher.evaluate("window.__sends = 0");
  await sleep(15000);
  const idle = {
    first: await cdp.evaluate("window.__sends"),
    second: await watcher.evaluate("window.__sends"),
  };
  check("an idle board pushes nothing over the socket, in either tab", idle.first === 0 && idle.second === 0, JSON.stringify(idle));
  watcher.ws.close();

  /* --------------------------------------- an old pinned arrow still opens */
  await createBoard(LEGACY);
  const seeded = legacyScene();
  const stored = await api(`/api/boards/${LEGACY}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(seeded),
  });
  check("a board with an old pinned arrow is stored", stored.status === 200, String(stored.status));

  await openBoard(LEGACY);
  await sleep(1200);
  const legacy = await cdp.evaluate(`(() => {
    const api = window.__boardsApi;
    const elements = api.getSceneElements();
    const rect = elements.find((el) => el.id === "legacy-rect");
    const arrow = elements.find((el) => el.id === "legacy-arrow");
    return {
      count: elements.length,
      rect: rect && { deleted: rect.isDeleted, width: rect.width, height: rect.height },
      arrow: arrow && {
        deleted: arrow.isDeleted,
        endBinding: arrow.endBinding,
        pin: arrow.customData?.arrowPin ?? null,
      },
    };
  })()`);
  check(
    "the old board opens with both elements, the binding and the legacy pin intact",
    legacy.count === 2 &&
      legacy.rect && !legacy.rect.deleted &&
      legacy.arrow && !legacy.arrow.deleted &&
      legacy.arrow.endBinding?.elementId === "legacy-rect" &&
      legacy.arrow.pin?.end?.u === 1 &&
      legacy.arrow.pin?.end?.v === 0.5,
    JSON.stringify(legacy),
  );
  const legacyInk = {
    rect: await cdp.evaluate(inkIn({ x: 120, y: 120, width: 220, height: 160 })),
    arrow: await cdp.evaluate(inkIn({ x: 340, y: 186, width: 160, height: 28 })),
  };
  check(
    "the old board paints its rectangle and its arrow, not a blank scene",
    Boolean(legacyInk.rect?.dark > 80 && legacyInk.arrow?.dark > 20),
    JSON.stringify(legacyInk),
  );
  await cdp.screenshot(path.join(SHOTS, "legacy-pinned-arrow.png"));

  await sleep(2500);
  const reread = await api(`/api/boards/${LEGACY}`);
  const storedArrow = reread.body?.elements?.find((el) => el.id === "legacy-arrow");
  check(
    "opening it neither migrates nor rewrites the legacy pin",
    reread.status === 200 &&
      storedArrow?.customData?.arrowPin?.end?.u === 1 &&
      storedArrow?.customData?.arrowPin?.end?.v === 0.5 &&
      storedArrow?.endBinding?.elementId === "legacy-rect",
    JSON.stringify(storedArrow?.customData ?? null),
  );

  /* ------------------------------------------------------------ page errors */
  check("the page raises no errors", PAGE_ERRORS.length === 0, PAGE_ERRORS.slice(0, 4).join(" | "));

  await cdp.viewport(null);
}

try {
  await run();
} catch (error) {
  fails.push(error.message);
  console.log(`FAIL  probe crashed — ${error.message}`);
} finally {
  chromeProc?.kill("SIGTERM");
  serverProc?.kill("SIGTERM");
  await sleep(300);
  for (const dir of [dataDir, galleryDir]) {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

console.log(`\n${passed}/${passed + fails.length} checks passed`);
if (fails.length) {
  console.log("\nFailures:");
  for (const name of fails) console.log(`- ${name}`);
  process.exitCode = 1;
} else {
  console.log(`Screenshots: ${SHOTS}`);
}
