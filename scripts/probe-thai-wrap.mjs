#!/usr/bin/env node
/**
 * scripts/probe-thai-wrap.mjs — proves Thai text wrapping in a real browser.
 *
 * Starts its own server on a free port with a throwaway DATA_DIR, drives a
 * headless Chrome over CDP and checks what the board does with Thai text: a
 * rectangle's bound text and a fixed-width free text break only at word
 * boundaries, every line fits the width Excalidraw wraps at, the saved
 * `originalText` keeps the source, a board that still holds an old note opens
 * as an ordinary rectangle and is not rewritten, and two idle tabs push
 * nothing over the socket.
 *
 *   node scripts/probe-thai-wrap.mjs
 *
 * Build first (`cd app && npm run build`). Screenshots go to
 * /tmp/probe-thai-wrap (override with THAI_SHOTS). Chrome is taken from $CHROME
 * or the macOS app. Exits non-zero when a check fails; the run leaves no boards
 * behind.
 */

import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "../app/node_modules/ws/index.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SHOTS = process.env.THAI_SHOTS || "/tmp/probe-thai-wrap";
const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const BOARD = "thai-wrap-probe";
const LEGACY = "legacy-note-probe";

const THAI =
  "และส่งรายงานสรุปยอดขายประจำเดือนให้หัวหน้าภายในวันศุกร์ก่อนเที่ยง";

/* The customData kind old boards still carry on the rectangle and its text.
   The note tool is gone; these boards must open as plain rectangles, so the
   probe seeds one under this kind and checks it is neither deleted nor
   rewritten. */
const LEGACY_NOTE_KIND = "sticky-note";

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
    ws.on("message", (raw) => {
      const message = JSON.parse(raw.toString());
      const entry = message.id ? this.pending.get(message.id) : null;
      if (!entry) return;
      this.pending.delete(message.id);
      if (message.error) entry.reject(new Error(`${message.error.code}: ${message.error.message}`));
      else entry.resolve(message.result || {});
    });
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

  async key(key, code, virtualKey) {
    const base = { key, code, windowsVirtualKeyCode: virtualKey, nativeVirtualKeyCode: virtualKey };
    await this.send("Input.dispatchKeyEvent", { type: "keyDown", ...base, text: key.length === 1 ? key : undefined });
    await this.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
  }

  async screenshot(file) {
    const shot = await this.send("Page.captureScreenshot", { format: "png" });
    await writeFile(file, Buffer.from(shot.data, "base64"));
  }
}

/* Every WebSocket send is counted so the idle check can prove the rewrap does
   not keep re-saving the board. Installed before the page loads, because the
   editor opens its socket during mount. */
const SEND_COUNTER = `window.__sends = 0; const __send = WebSocket.prototype.send; WebSocket.prototype.send = function (...args) { window.__sends += 1; return __send.apply(this, args); };`;

/* Word-boundary report for one text element: line starts must land on an
   Intl.Segmenter word boundary, no line may open with a combining mark, no line
   may be wider than the box it wraps in, and nothing invisible may be stored. */
const REPORT = `(() => {
  const els = window.__boardsApi.getSceneElements();
  const byId = new Map(els.map((el) => [el.id, el]));
  const ctx = document.createElement("canvas").getContext("2d");
  const families = { 1: "Virgil", 2: "Helvetica", 3: "Cascadia", 4: "Virgil", 5: "Excalifont", 6: "Nunito", 7: "Lilita One", 8: "Comic Shanns", 9: "Liberation Sans" };
  const mark = /^[\\u0e31\\u0e34-\\u0e3a\\u0e47-\\u0e4e]/;
  const invisible = /[\\u200b-\\u200d\\u2060\\ufeff]/;
  const report = (id) => {
    const el = byId.get(id);
    if (!el) return null;
    ctx.font = el.fontSize + "px " + (families[el.fontFamily] || "Virgil") + ", Segoe UI Emoji";
    const source = el.originalText ?? "";
    const boundaries = new Set([0]);
    let at = 0;
    for (const part of new Intl.Segmenter("th", { granularity: "word" }).segment(source)) {
      at += part.segment.length;
      boundaries.add(at);
    }
    const lines = el.text.split("\\n");
    let offset = 0;
    const starts = [];
    for (const line of lines) {
      while (offset < source.length && source[offset] === " ") offset += 1;
      starts.push({ start: offset, ok: boundaries.has(offset), line });
      offset += line.length;
    }
    return {
      value: el.text,
      original: el.originalText,
      width: el.width,
      height: el.height,
      containerId: el.containerId || null,
      autoResize: el.autoResize,
      lines,
      starts,
      covered: offset === source.length,
      widths: lines.map((line) => Math.round(ctx.measureText(line).width * 10) / 10),
      markFree: lines.every((line) => !mark.test(line)),
      invisible: invisible.test(el.text) || invisible.test(source),
    };
  };
  return {
    count: els.length,
    rect: report("probe-rect-text"),
    free: report("probe-free"),
    auto: report("probe-auto"),
    ellipse: report("probe-ellipse-text"),
    noteSource: report("probe-note-src-text"),
  };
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
  dataDir = await mkdtemp(path.join(os.tmpdir(), "thai-probe-data-"));
  galleryDir = await mkdtemp(path.join(os.tmpdir(), "thai-probe-gallery-"));
  serverProc = spawn(process.execPath, ["app/server.mjs"], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, GALLERY_DIR: galleryDir, SKIP_MIGRATE: "1" },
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
  const profile = await mkdtemp(path.join(os.tmpdir(), "thai-probe-chrome-"));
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

async function openBoard(id, ready = 'document.readyState === "complete" && !!window.__boardsApi') {
  await cdp.navigate(`${server}/b/${id}`);
  await cdp.waitFor(ready, { label: `board ${id} ready` });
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
  return { cdp: tab, target };
}

/* ---------------------------------------------------------------- fixtures */

const INK = { strokeColor: "#1e1e1e", backgroundColor: "transparent", fillStyle: "solid", strokeWidth: 2, strokeStyle: "solid", roughness: 1, opacity: 100, angle: 0, groupIds: [], frameId: null, seed: 11, version: 1, versionNonce: 11, isDeleted: false, updated: 1, link: null, locked: false };

const textElement = (extra) => ({
  type: "text",
  height: 25,
  roundness: null,
  boundElements: null,
  fontSize: 20,
  fontFamily: 1,
  textAlign: "left",
  verticalAlign: "top",
  lineHeight: 1.25,
  baseline: 18,
  ...INK,
  ...extra,
});

const rectElement = (extra) => ({
  type: "rectangle",
  height: 160,
  roundness: { type: 3 },
  backgroundColor: "#ffec99",
  ...INK,
  ...extra,
});

/* Six elements on an empty board: a rectangle with bound Thai text, a
   fixed-width free text, free text that grows by itself, and an ellipse whose
   bound text Excalidraw wraps at half its width (left alone by the repair).
   The scratch rectangle carries a note-sized text box (168 px, 16 px margin),
   so the app itself produces the wrapped text an old note would hold. */
function fixture() {
  const bound = THAI;
  return [
    rectElement({
      id: "probe-rect",
      x: 80,
      y: 80,
      width: 260,
      height: 160,
      seed: 12,
      versionNonce: 12,
      boundElements: [{ type: "text", id: "probe-rect-text" }],
    }),
    textElement({
      id: "probe-rect-text",
      x: 85,
      y: 85,
      width: 250,
      height: 25,
      seed: 13,
      versionNonce: 13,
      text: bound,
      originalText: bound,
      containerId: "probe-rect",
    }),
    textElement({
      id: "probe-free",
      x: 80,
      y: 300,
      width: 210,
      height: 25,
      autoResize: false,
      seed: 14,
      versionNonce: 14,
      text: bound,
      originalText: bound,
    }),
    textElement({
      id: "probe-auto",
      x: 80,
      y: 430,
      width: 900,
      height: 25,
      seed: 15,
      versionNonce: 15,
      text: bound,
      originalText: bound,
    }),
    {
      ...rectElement({
        id: "probe-ellipse",
        x: 620,
        y: 80,
        type: "ellipse",
        width: 300,
        height: 200,
        roundness: { type: 2 },
        backgroundColor: "#d0ebff",
        seed: 16,
        versionNonce: 16,
        boundElements: [{ type: "text", id: "probe-ellipse-text" }],
      }),
    },
    textElement({
      id: "probe-ellipse-text",
      x: 690,
      y: 130,
      width: 145,
      height: 25,
      seed: 17,
      versionNonce: 17,
      text: bound,
      originalText: bound,
      containerId: "probe-ellipse",
    }),
    rectElement({
      id: "probe-note-src",
      x: 620,
      y: 420,
      width: 200,
      height: 200,
      seed: 18,
      versionNonce: 18,
      boundElements: [{ type: "text", id: "probe-note-src-text" }],
    }),
    textElement({
      id: "probe-note-src-text",
      x: 636,
      y: 436,
      width: 168,
      height: 25,
      seed: 19,
      versionNonce: 19,
      text: THAI,
      originalText: THAI,
      containerId: "probe-note-src",
    }),
  ];
}

/* The paint proof: count dark ink inside a paper the canvas draws, so "renders
   as an ordinary rectangle with text" is checked on pixels, not only in data. */
const INK_PIXELS = (id) => `(() => {
  const scene = window.__boardsApi.getSceneElements();
  const paper = scene.find((el) => el.id === ${JSON.stringify(id)});
  if (!paper) return null;
  const state = window.__boardsApi.getAppState();
  const zoom = typeof state.zoom === "number" ? state.zoom : state.zoom.value;
  const canvas = [...document.querySelectorAll("canvas.excalidraw__canvas")].find((el) => !el.classList.contains("interactive"));
  if (!canvas) return null;
  const dpr = canvas.width / canvas.getBoundingClientRect().width;
  const left = Math.round((paper.x + state.scrollX) * zoom * dpr);
  const top = Math.round((paper.y + state.scrollY) * zoom * dpr);
  const width = Math.round(paper.width * zoom * dpr);
  const height = Math.round(paper.height * zoom * dpr);
  const box = canvas.getContext("2d", { willReadFrequently: true }).getImageData(left, top, width, height).data;
  let dark = 0;
  let paperFill = 0;
  for (let i = 0; i < box.length; i += 4) {
    const [r, g, b, a] = [box[i], box[i + 1], box[i + 2], box[i + 3]];
    if (a < 140) continue;
    if (r < 100 && g < 100 && b < 100) dark += 1;
    if (r > 235 && g > 210 && b < 225) paperFill += 1;
  }
  const point = canvas.getContext("2d", { willReadFrequently: true }).getImageData(
    left + Math.round(width * 0.08),
    top + Math.round(height * 0.5),
    1,
    1,
  ).data;
  return { dark, paperFill, sample: [point[0], point[1], point[2], point[3]] };
})()`;

async function run() {
  await mkdir(SHOTS, { recursive: true });
  await startServer();
  await startChrome();

  const board = await createBoard(BOARD);
  check("a fresh board for the probe", board.id === BOARD, JSON.stringify(board.id));

  await cdp.viewport(1400, 900);
  await openBoard(BOARD);

  /* -------------------------------------------- the tool row has no note */
  const desktopRow = await cdp.evaluate(`(() => {
    const toolbar = document.querySelector(".App-toolbar");
    const more = document.querySelector(".App-toolbar .tools-more");
    return {
      noteButton: Boolean(document.querySelector(".tools-note, .tools-note-slot")),
      popover: Boolean(document.querySelector(".note-colors, .note-swatch, .note-hint")),
      more: Boolean(more),
      rowFits: toolbar ? toolbar.scrollWidth <= toolbar.clientWidth + 1 : false,
      pageFits: document.documentElement.scrollWidth <= window.innerWidth,
    };
  })()`);
  check(
    "the drawing tools carry no note button, colour picker or hint",
    !desktopRow.noteButton && !desktopRow.popover && desktopRow.more && desktopRow.rowFits && desktopRow.pageFits,
    JSON.stringify(desktopRow),
  );
  const toolBefore = await cdp.evaluate(`window.__boardsApi.getAppState().activeTool.type`);
  await cdp.key("n", "KeyN", 78);
  await sleep(300);
  const toolAfter = await cdp.evaluate(`window.__boardsApi.getAppState().activeTool.type`);
  check("N no longer selects any tool", toolBefore === "selection" && toolAfter === "selection", `${toolBefore} -> ${toolAfter}`);

  /* ---------------------------------------------------- Thai text wrapping */
  await cdp.evaluate(`window.__boardsApi.updateScene({ elements: ${JSON.stringify(fixture())}, captureUpdate: "NEVER" })`);
  await cdp.waitFor(
    `(() => { const t = window.__boardsApi.getSceneElements().find((el) => el.id === "probe-rect-text"); return !!t && t.text.includes("\\n"); })()`,
    { label: "bound Thai text wrapped" },
  );
  await sleep(1200);
  const state = await cdp.evaluate(REPORT);
  const { rect, free, auto, ellipse, noteSource } = state;

  check(
    "bound text breaks only at Intl.Segmenter word boundaries",
    Boolean(rect) && rect.lines.length > 1 && rect.covered && rect.starts.every((line) => line.ok) && rect.markFree,
    JSON.stringify(rect && { lines: rect.lines, starts: rect.starts }),
  );
  check(
    "every bound line fits the 250 px box Excalidraw wraps at",
    Boolean(rect) && rect.width === 250 && rect.widths.every((width) => width <= rect.width + 0.5),
    JSON.stringify(rect && { width: rect.width, widths: rect.widths }),
  );
  check(
    "the bound element keeps the source in originalText and no invisible characters",
    Boolean(rect) && rect.original === THAI && !rect.invisible && rect.containerId === "probe-rect",
    JSON.stringify(rect && { original: rect.original, invisible: rect.invisible }),
  );
  check(
    "fixed-width free text wraps the same way",
    Boolean(free) && free.lines.length > 1 && free.covered && free.starts.every((line) => line.ok) &&
      free.markFree && free.width === 210 && free.widths.every((width) => width <= free.width + 0.5),
    JSON.stringify(free && { width: free.width, widths: free.widths, starts: free.starts }),
  );
  check(
    "free text that grows by itself is left untouched",
    Boolean(auto) && auto.value === THAI && auto.height === 25,
    JSON.stringify(auto && { value: auto.value, height: auto.height }),
  );
  check(
    "an ellipse's bound text is left to Excalidraw",
    Boolean(ellipse) && ellipse.value === THAI && ellipse.height === 25,
    JSON.stringify(ellipse && { value: ellipse.value, height: ellipse.height }),
  );
  check(
    "a note-sized box (168 px) wraps into the text an old note held",
    Boolean(noteSource) && noteSource.lines.length > 1 && noteSource.covered && noteSource.starts.every((line) => line.ok),
    JSON.stringify(noteSource && { lines: noteSource.lines }),
  );
  await cdp.screenshot(path.join(SHOTS, "thai-wrap-desktop.png"));

  /* ----------------------------------- the old note survives as a rectangle */
  const legacyScene = {
    type: "excalidraw",
    version: 2,
    source: "probe-thai-wrap",
    elements: [
      rectElement({
        id: "legacy-paper",
        x: 120,
        y: 120,
        width: 200,
        height: Math.max(200, noteSource.lines.length * 25 + 32),
        backgroundColor: "#fff3bf",
        strokeColor: "#f08c00",
        customData: { kind: LEGACY_NOTE_KIND },
        boundElements: [{ type: "text", id: "legacy-text" }],
        seed: 31,
        versionNonce: 31,
      }),
      textElement({
        id: "legacy-text",
        x: 136,
        y: 136,
        width: 168,
        height: noteSource.lines.length * 25,
        text: noteSource.value,
        originalText: THAI,
        containerId: "legacy-paper",
        seed: 32,
        versionNonce: 32,
      }),
    ],
    appState: { viewBackgroundColor: "#ffffff" },
    files: {},
  };
  const seeded = await api(`/api/boards/${LEGACY}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(legacyScene),
  });
  // PUT only writes an existing board, so the board has to exist first
  if (seeded.status === 404) {
    await createBoard("Legacy note probe");
    await api(`/api/boards/${LEGACY}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(legacyScene),
    });
  }
  const storedLegacy = await api(`/api/boards/${LEGACY}`);
  check(
    "a board holding an old note is ready for the probe",
    storedLegacy.status === 200 && storedLegacy.body.elements?.length === 2,
    JSON.stringify(storedLegacy.status),
  );

  await openBoard(LEGACY);
  await sleep(1200);
  const legacy = await cdp.evaluate(`(() => {
    const els = window.__boardsApi.getSceneElements();
    const paper = els.find((el) => el.id === "legacy-paper");
    const text = els.find((el) => el.id === "legacy-text");
    return {
      count: els.length,
      paper: paper && { deleted: paper.isDeleted, kind: paper.customData?.kind, fill: paper.backgroundColor, stroke: paper.strokeColor },
      text: text && { value: text.text, original: text.originalText, height: text.height, width: text.width },
      bound: paper?.boundElements?.some((entry) => entry.id === "legacy-text"),
    };
  })()`);
  check(
    "an old note still opens as one rectangle with its bound text",
    legacy.count === 2 && legacy.paper && !legacy.paper.deleted && legacy.paper.kind === LEGACY_NOTE_KIND &&
      legacy.paper.fill === "#fff3bf" && legacy.paper.stroke === "#f08c00" && legacy.bound &&
      legacy.text && legacy.text.value === noteSource.value && legacy.text.original === THAI,
    JSON.stringify(legacy),
  );
  const ink = await cdp.evaluate(INK_PIXELS("legacy-paper"));
  check(
    "the old note paints its paper and its text, not a blank shape",
    Boolean(ink) && ink.dark > 100 && ink.paperFill > 200 &&
      ink.sample[3] > 200 && ink.sample[0] > 235 && ink.sample[1] > 210 && ink.sample[2] < 225,
    JSON.stringify(ink),
  );
  await cdp.screenshot(path.join(SHOTS, "legacy-note.png"));

  await sleep(2500);
  const legacyAfter = await api(`/api/boards/${LEGACY}`);
  const legacyTextAfter = legacyAfter.body.elements?.find((el) => el.id === "legacy-text");
  check(
    "opening it does not rewrite the note",
    legacyTextAfter?.text === noteSource.value && legacyTextAfter?.originalText === THAI &&
      legacyAfter.body.elements?.find((el) => el.id === "legacy-paper")?.customData?.kind === LEGACY_NOTE_KIND,
    JSON.stringify(legacyTextAfter && { text: legacyTextAfter.text, original: legacyTextAfter.originalText }),
  );

  /* --------------------------------------------------------------- phones */
  await cdp.viewport(393, 852);
  await sleep(1600);
  const phone = await cdp.evaluate(`(() => {
    /* The phone row is docked to the bottom edge in 0.18 next and has no
       .App-toolbar--mobile marker, so measure the one visible App-toolbar. */
    const rows = [...document.querySelectorAll(".App-toolbar")].filter((el) => el.getBoundingClientRect().width > 0);
    const row = rows[0] ?? null;
    const box = row?.getBoundingClientRect();
    return {
      row: Boolean(row),
      noteButton: Boolean(document.querySelector(".tools-note, .tools-note-slot")),
      popover: Boolean(document.querySelector(".note-colors, .note-swatch, .note-hint")),
      inside: box ? box.left >= 0 && box.right <= document.documentElement.clientWidth + 1 : false,
      docked: box ? box.bottom >= window.innerHeight - 90 : false,
      pageFits: document.documentElement.scrollWidth <= window.innerWidth,
      width: box && Math.round(box.width),
      rows: rows.length,
    };
  })()`);
  check(
    "at 393 px the docked tool row has no note button and does not overflow",
    phone.row && phone.rows === 1 && phone.docked && !phone.noteButton && !phone.popover && phone.inside && phone.pageFits,
    JSON.stringify(phone),
  );
  await cdp.screenshot(path.join(SHOTS, "thai-wrap-phone.png"));

  /* ------------------------------------------------ idle: two tabs, no loop */
  await cdp.viewport(1400, 900);
  await sleep(900);
  await openBoard(BOARD);
  await sleep(2500); // let the last edit's debounce land
  const watcher = await openTab(`${server}/b/${BOARD}`);
  await watcher.cdp.waitFor(
    `!!window.__boardsApi && document.readyState === "complete"`,
    { label: "second tab on the board" },
  );
  await sleep(2500);
  await cdp.evaluate("window.__sends = 0");
  await watcher.cdp.evaluate("window.__sends = 0");
  await sleep(15000);
  const idle = {
    first: await cdp.evaluate("window.__sends"),
    second: await watcher.cdp.evaluate("window.__sends"),
  };
  check("an idle board pushes nothing over the socket, in either tab", idle.first === 0 && idle.second === 0, JSON.stringify(idle));
  watcher.cdp.ws.close();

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
