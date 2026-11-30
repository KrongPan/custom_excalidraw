#!/usr/bin/env node
/**
 * scripts/probe-sticky.mjs — proves the sticky-note tool in a real browser.
 *
 * Starts its own server on a free port with a throwaway DATA_DIR, drives a
 * headless Chrome over CDP and checks the whole note flow: the button in the
 * drawing tools, N to arm it, a click to place a note centred on that point,
 * typing straight into it, the paper growing for long text, the board saving,
 * the reload, the remembered colour and the phone row.
 *
 *   node scripts/probe-sticky.mjs
 *
 * Build first (`cd app && npm run build`). Screenshots go to /tmp/fix-sticky
 * (override with STICKY_SHOTS). Chrome is taken from $CHROME or the macOS app.
 * Exits non-zero when a check fails; the run leaves no boards behind.
 */

import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "../app/node_modules/ws/index.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SHOTS = process.env.STICKY_SHOTS || "/tmp/fix-sticky";
const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const BOARD = "sticky-probe";
const INK = "#1e1e1e";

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

  async clickPoint(x, y) {
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
      await this.send("Input.dispatchMouseEvent", {
        type,
        x,
        y,
        button: type === "mouseMoved" ? "none" : "left",
        buttons: type === "mousePressed" ? 1 : 0,
        clickCount: 1,
      });
    }
  }

  async click(selector) {
    const box = await this.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return r.width && r.height ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
    })()`);
    if (!box) throw new Error(`nothing to click for ${selector}`);
    await this.clickPoint(box.x, box.y);
    return box;
  }

  type(text) {
    return this.send("Input.insertText", { text });
  }

  async screenshot(file) {
    const shot = await this.send("Page.captureScreenshot", { format: "png" });
    await writeFile(file, Buffer.from(shot.data, "base64"));
  }
}

/* Scene state the probe asserts on: every note with its bound text. */
const NOTE_STATE = `(() => {
  const scene = window.__boardsApi.getSceneElements().filter((el) => !el.isDeleted);
  const families = { 1: "Virgil", 2: "Helvetica", 3: "Cascadia", 4: "Virgil", 5: "Excalifont", 6: "Nunito", 7: "\\"Lilita One\\"", 8: "\\"Comic Shanns\\"", 9: "\\"Liberation Sans\\"" };
  const ctx = document.createElement("canvas").getContext("2d");
  return scene
    .filter((el) => el.customData?.kind === "sticky-note")
    .map((paper) => {
      const text = scene.find((el) => el.type === "text" && el.containerId === paper.id) || null;
      const padX = text ? Math.round(text.x - paper.x) : null;
      const available = text ? Math.round(paper.width - padX * 2) : null;
      let widths = null;
      if (text) {
        ctx.font = text.fontSize + "px " + (families[text.fontFamily] || "Virgil") + ", Segoe UI Emoji";
        widths = text.text.split("\\n").map((line) => Math.round(ctx.measureText(line).width * 10) / 10);
      }
      return {
        id: paper.id,
        x: paper.x, y: paper.y, width: paper.width, height: paper.height,
        fill: paper.backgroundColor, stroke: paper.strokeColor,
        roundness: paper.roundness && paper.roundness.type,
        fillStyle: paper.fillStyle,
        bound: (paper.boundElements || []).filter((entry) => entry.type === "text").map((entry) => entry.id),
        text: text && {
          id: text.id, value: text.text, original: text.originalText, height: text.height, width: text.width,
          padX, padY: Math.round(text.y - paper.y),
          fontSize: text.fontSize, fontFamily: text.fontFamily, ink: text.strokeColor,
          available, widths,
          fits: widths.every((width) => width <= available + 0.5),
        },
      };
    });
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
  dataDir = await mkdtemp(path.join(os.tmpdir(), "sticky-probe-data-"));
  galleryDir = await mkdtemp(path.join(os.tmpdir(), "sticky-probe-gallery-"));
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
  const profile = await mkdtemp(path.join(os.tmpdir(), "sticky-probe-chrome-"));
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

/* Word-boundary report for a raw text element: every line start must land on an
   Intl.Segmenter word boundary, no line may open with a combining mark, and no
   line may be wider than the width the element wraps at. */
function thaiLineReport(expression) {
  return `(() => {
    const element = ${expression};
    if (!element) return null;
    const source = element.originalText || "";
    const ctx = document.createElement("canvas").getContext("2d");
    ctx.font = element.fontSize + "px Virgil, Segoe UI Emoji";
    const lines = element.text.split("\\n");
    const boundaries = new Set([0]);
    let at = 0;
    for (const part of new Intl.Segmenter("th", { granularity: "word" }).segment(source)) {
      at += part.segment.length;
      boundaries.add(at);
    }
    let offset = 0;
    const starts = [];
    for (const line of lines) {
      while (offset < source.length && source[offset] === " ") offset += 1;
      starts.push({ start: offset, ok: boundaries.has(offset), line });
      offset += line.length;
    }
    const mark = /^[\\u0e31\\u0e34-\\u0e3a\\u0e47-\\u0e4e]/;
    return {
      lines,
      starts,
      covered: offset === source.length,
      widths: lines.map((line) => Math.round(ctx.measureText(line).width * 10) / 10),
      boundary: element.width,
      markFree: lines.every((line) => !mark.test(line)),
      tooShort: lines.filter((line) => line.trim().length < 2).length,
      value: element.text,
      original: element.originalText,
    };
  })()`;
}

async function openBoard() {
  await cdp.navigate(`${server}/b/${BOARD}`);
  await cdp.waitFor(
    `!!window.__boardsApi && !!document.querySelector(".App-toolbar .tools-note") && window.__boardsApi.getSceneElements().length >= 0 && document.readyState === "complete"`,
    { label: "board editor with the note button" },
  );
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

/* Where the next click lands, and the scene point that click means. */
async function planPoint(fx = 0.46, fy = 0.44) {
  return cdp.evaluate(`(() => {
    const canvas = document.querySelector("canvas.excalidraw__canvas.interactive");
    const box = canvas.getBoundingClientRect();
    const state = window.__boardsApi.getAppState();
    const zoom = typeof state.zoom === "number" ? state.zoom : state.zoom.value;
    const x = box.left + box.width * ${fx};
    const y = box.top + box.height * ${fy};
    return { x, y, scene: { x: (x - box.left) / zoom - state.scrollX, y: (y - box.top) / zoom - state.scrollY } };
  })()`);
}

async function armTool() {
  await cdp.key("n", "KeyN", 78);
  await cdp.waitFor(`document.querySelector(".tools-note")?.getAttribute("aria-pressed") === "true"`, { label: "note tool armed" });
  await sleep(250);
}

async function placeNote(point) {
  const before = await cdp.evaluate(`window.__boardsApi.getSceneElements().filter((el) => el.customData?.kind === "sticky-note").map((el) => el.id)`);
  await cdp.clickPoint(point.x, point.y);
  await cdp.waitFor(`!!document.querySelector("textarea.excalidraw-wysiwyg")`, { label: "note text editor" });
  await sleep(300);
  const notes = await cdp.evaluate(NOTE_STATE);
  const fresh = notes.filter((note) => !before.includes(note.id));
  return { added: notes.length - before.length, notes, fresh, editor: await cdp.evaluate(`document.activeElement?.tagName`) };
}

async function readEditor() {
  return cdp.evaluate(`(() => {
    const area = document.querySelector("textarea.excalidraw-wysiwyg");
    return area ? { value: area.value, focused: document.activeElement === area } : null;
  })()`);
}

async function finishEdit() {
  await cdp.key("Escape", "Escape", 27);
  await sleep(700);
}

async function saveState() {
  return cdp.evaluate(`(() => {
    const pill = document.querySelector(".save-pill");
    return { cls: pill.className, text: pill.innerText.replace(/\\n/g, " ") };
  })()`);
}

/* Line breaks move when Excalidraw wraps a container text, so compare the
   characters and let the wrapping fall where it falls. */
const squeeze = (value) => String(value || "").replace(/\s+/g, "");

async function sceneNotes() {
  return cdp.evaluate(NOTE_STATE);
}

/* Every WebSocket send is counted so the idle check can prove the repair pass
   does not keep re-saving the board. Installed before the page loads, because
   the editor opens its socket during mount. */
const SEND_COUNTER = `window.__sends = 0; const __send = WebSocket.prototype.send; WebSocket.prototype.send = function (...args) { window.__sends += 1; return __send.apply(this, args); };`;

const THAI_TEXT =
  "และส่งรายงานสรุปยอดขายประจำเดือนให้หัวหน้าภายในวันศุกร์ก่อนเที่ยง ตรวจตัวเลขกับฝ่ายบัญชีอีกรอบ";
const ENGLISH_TEXT = "one two three four five six seven eight nine ten eleven twelve";
const MIXED_TEXT = "ประชุม meeting กับทีม design วันจันทร์";
const URL_TEXT = "ลิงก์รายงาน https://example.com/boards/2026/november/weekly-summary-of-the-quarter";

const LONG_LINES = [
  "การจัดระเบียบความคิดด้วยกระดาษโน้ตช่วยให้เห็นภาพรวมของงานได้เร็วขึ้นมาก",
  "บรรทัดที่สองเขียนต่อเนื่องเพื่อบังคับให้ข้อความตัดบรรทัดภายในความกว้างของโน้ต",
  "บรรทัดที่สามสั้นลงเล็กน้อยแต่ยังต้องตัดบรรทัดอยู่ดีเพราะความยาวเกินความกว้าง",
  "บรรทัดที่สี่เติมคำภาษาไทยและคำภาษาอังกฤษ mixed words in the same line",
  "บรรทัดที่ห้ายังคงยาวมากเพื่อทดสอบว่าความสูงเพิ่มขึ้นจริงตามจำนวนบรรทัด",
  "บรรทัดที่หกเกือบจะสุดท้ายแล้วแต่ยังต้องนับให้ครบแปดบรรทัดตามที่ต้องการ",
  "บรรทัดที่เจ็ดสั้น",
  "บรรทัดที่แปดสุดท้ายของโน้ตนี้",
].join("\n");

async function run() {
  await mkdir(SHOTS, { recursive: true });
  await startServer();
  await startChrome();

  const created = await api("/api/boards", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: BOARD }),
  });
  check("a fresh board for the probe", created.status === 200 || created.status === 201, JSON.stringify(created.status));

  await cdp.viewport(1400, 900);
  await openBoard();

  /* ------------------------------------------------- the button in the row */
  const row = await cdp.evaluate(`(() => {
    const button = document.querySelector(".App-toolbar .tools-note");
    const slot = document.querySelector(".tools-note-slot");
    const more = document.querySelector(".App-toolbar .tools-more");
    const toolbar = document.querySelector(".App-toolbar");
    const stack = toolbar?.querySelector(".Stack.Stack_horizontal");
    if (!button || !more || !stack) return { button: !!button, more: !!more, stack: !!stack };
    const b = button.getBoundingClientRect();
    const t = toolbar.getBoundingClientRect();
    const m = more.getBoundingClientRect();
    const children = [...stack.children];
    const tableSlot = document.querySelector(".tools-table-slot");
    return {
      button: true, more: true,
      visible: getComputedStyle(button).display !== "none" && b.width > 20 && b.height > 20,
      inside: b.left >= t.left - 1 && b.right <= t.right + 1 && b.top >= t.top - 1 && b.bottom <= t.bottom + 1,
      order:
        children.indexOf(slot) >= 0 &&
        children.indexOf(tableSlot) === children.indexOf(slot) + 1 &&
        slot.querySelector(".tools-note") === button &&
        tableSlot.contains(more),
      beforeMore: b.left < m.left,
      label: button.getAttribute("aria-label"),
      rowFits: toolbar.scrollWidth <= toolbar.clientWidth + 1,
      native: (() => { const n = document.querySelector(".App-toolbar .ToolIcon__icon")?.getBoundingClientRect(); return n ? [Math.round(n.width), Math.round(b.width)] : null; })(),
    };
  })()`);
  check(
    "the note button sits in the drawing tools just before the overflow button",
    row.button && row.visible && row.inside && row.order && row.beforeMore && row.rowFits,
    JSON.stringify(row),
  );
  check("the note button carries its Thai label", row.label === "โน้ต (N)", JSON.stringify(row.label));

  /* ------------------------------------------------------------- arming it */
  await armTool();
  const armed = await cdp.evaluate(`(() => {
    const button = document.querySelector(".tools-note");
    const pop = document.querySelector(".note-colors");
    const box = pop?.getBoundingClientRect();
    const trigger = button.getBoundingClientRect();
    return {
      pressed: button.getAttribute("aria-pressed"),
      overlay: !!document.querySelector(".note-overlay"),
      swatches: [...document.querySelectorAll(".note-swatch")].map((el) => el.getAttribute("aria-label")),
      inside: box ? box.left >= 0 && box.top >= 0 && box.right <= innerWidth + 1 && box.bottom <= innerHeight + 1 : false,
      under: box ? box.top >= trigger.bottom - 1 : false,
      tool: window.__boardsApi.getAppState().activeTool.type,
    };
  })()`);
  check(
    "N arms the tool and opens the colour picker under its button",
    armed.pressed === "true" && armed.overlay && armed.swatches.length === 5 && armed.inside && armed.under,
    JSON.stringify(armed),
  );
  await cdp.screenshot(path.join(SHOTS, "sticky-arm.png"));

  /* ------------------------------------------------------ placing the note */
  const first = await planPoint(0.46, 0.44);
  const placed = await placeNote(first);
  const note1 = placed.fresh[0];
  const centre1 = note1 ? { x: note1.x + note1.width / 2, y: note1.y + note1.height / 2 } : null;
  check(
    "one click places exactly one note, centred on the click point",
    placed.added === 1 && note1 && note1.roundness === 3 && note1.fillStyle === "solid" &&
      note1.width === 200 && note1.height === 200 &&
      Math.abs(centre1.x - first.scene.x) <= 4 && Math.abs(centre1.y - first.scene.y) <= 4 &&
      note1.fill === "#fff3bf" && note1.stroke === "#f08c00",
    JSON.stringify({ added: placed.added, note: note1, centre: centre1, scene: first.scene }),
  );
  check(
    "the note holds one text element bound to it both ways",
    Boolean(note1) && note1.bound.length === 1 && note1.text?.id === note1.bound[0] &&
      note1.text.fontSize === 20 && note1.text.width === 168,
    JSON.stringify({ bound: note1?.bound, text: note1?.text && { id: note1.text.id, w: note1.text.width, font: note1.text.fontSize } }),
  );
  check(
    "the note opens for typing as soon as it lands and the tool goes back to selecting",
    placed.editor === "TEXTAREA" &&
      (await cdp.evaluate(`window.__boardsApi.getAppState().activeTool.type`)) === "selection" &&
      (await cdp.evaluate(`document.querySelector(".tools-note").getAttribute("aria-pressed")`)) === "false",
    JSON.stringify(placed.editor),
  );

  await cdp.type("สวัสดี hello");
  await sleep(400);
  const typed = await readEditor();
  check("typing lands in the note that just opened", typed?.value === "สวัสดี hello" && typed.focused, JSON.stringify(typed));
  await finishEdit();
  const afterType = (await sceneNotes()).find((note) => note.id === note1.id);
  check(
    "the note keeps its 16 px margin and its ink after the edit",
    afterType?.text?.value === "สวัสดี hello" && afterType.text.padX === 16 && afterType.text.padY === 16 &&
      afterType.text.ink === INK && afterType.height >= 200,
    JSON.stringify(afterType),
  );
  /* The 16 px margin is a promise about what the board shows, not only about
     the element's data, so read the painted pixels: the note's ink has to start
     about one note padding inside its border. */
  const painted = await cdp.evaluate(`(() => {
    const scene = window.__boardsApi.getSceneElements();
    const paper = scene.find((el) => el.id === ${JSON.stringify(note1.id)});
    const state = window.__boardsApi.getAppState();
    const zoom = typeof state.zoom === "number" ? state.zoom : state.zoom.value;
    const canvases = [...document.querySelectorAll("canvas.excalidraw__canvas")];
    const canvas = canvases.find((el) => !el.classList.contains("interactive"));
    const dpr = canvas.width / canvas.getBoundingClientRect().width;
    const left = Math.round((paper.x + state.scrollX) * zoom * dpr);
    const top = Math.round((paper.y + state.scrollY) * zoom * dpr);
    const width = Math.round(paper.width * zoom * dpr);
    const height = Math.round(paper.height * zoom * dpr);
    const img = canvas.getContext("2d", { willReadFrequently: true }).getImageData(left, top, width, height).data;
    let minX = width;
    let minY = height;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const i = (y * width + x) * 4;
        if (img[i + 3] > 200 && Math.max(img[i], img[i + 1], img[i + 2]) < 90) {
          if (x < minX) minX = x;
          if (y < minY) minY = y;
        }
      }
    }
    return { padX: minX / dpr, padY: minY / dpr, dpr, size: [width, height] };
  })()`);
  check(
    "the painted text starts about one note padding inside the border",
    painted.padX >= 10 && painted.padX <= 26 && painted.padY >= 10 && painted.padY <= 30,
    JSON.stringify(painted),
  );
  await cdp.screenshot(path.join(SHOTS, "sticky-light.png"));

  /* ------------------------------------------------------- long text grows */
  await armTool();
  const second = await planPoint(0.66, 0.5);
  const placed2 = await placeNote(second);
  const note2 = placed2.fresh[0];
  await cdp.type(LONG_LINES);
  await sleep(500);
  await finishEdit();
  const grown = (await sceneNotes()).find((note) => note.id === note2?.id);
  check(
    "eight long lines make the note taller than it started",
    Boolean(grown) && grown.height > 200 && grown.text &&
      squeeze(grown.text.original || grown.text.value) === squeeze(LONG_LINES) &&
      grown.text.padX === 16 && grown.text.padY === 16 && grown.text.height > 200,
    JSON.stringify(grown && {
      height: grown.height,
      text: grown.text?.height,
      lines: (grown.text?.original || grown.text?.value || "").split("\n").length,
      same: squeeze(grown.text?.original || grown.text?.value) === squeeze(LONG_LINES),
      pad: [grown.text?.padX, grown.text?.padY],
    }),
  );
  check(
    "long text stays inside the paper it grew",
    Boolean(grown) && grown.text.height <= grown.height - 32 + 1 && grown.text.width === grown.width - 32,
    JSON.stringify(grown && { textH: grown.text.height, paperH: grown.height }),
  );

  /* -------------------------------------------------------------- saving it */
  let saved = null;
  for (let i = 0; i < 40; i += 1) {
    saved = await saveState();
    if (saved.cls.includes("saved")) break;
    await sleep(250);
  }
  check("the save pill reports the board as saved", Boolean(saved) && saved.cls.includes("saved"), JSON.stringify(saved));
  const stored = await api(`/api/boards/${BOARD}`);
  const storedElements = stored.body?.elements || [];
  const storedNotes = storedElements.filter((el) => el.customData?.kind === "sticky-note");
  const storedText = storedElements.filter((el) => el.type === "text" && el.containerId);
  check(
    "the saved scene carries both notes and their text",
    storedNotes.length === 2 && storedText.some((el) => el.text.includes("สวัสดี")) &&
      storedNotes.some((el) => Math.round(el.height) > 200),
    JSON.stringify({ notes: storedNotes.length, heights: storedNotes.map((el) => Math.round(el.height)) }),
  );

  await openBoard();
  const reloaded = await sceneNotes();
  const reload1 = reloaded.find((note) => note.id === note1.id);
  const reload2 = reloaded.find((note) => note.id === note2?.id);
  check(
    "a reload brings both notes back with their text and sizes",
    reloaded.length === 2 && reload1?.text?.value === "สวัสดี hello" && reload1?.height === 200 &&
      reload2?.height === grown?.height &&
      squeeze(reload2?.text?.original || reload2?.text?.value) === squeeze(LONG_LINES),
    JSON.stringify({
      count: reloaded.length,
      a: reload1 && { h: reload1.height, v: reload1.text?.value },
      b: reload2 && {
        h: reload2.height,
        want: grown?.height,
        same: squeeze(reload2.text?.original || reload2.text?.value) === squeeze(LONG_LINES),
        v: reload2.text?.value?.slice(0, 20),
      },
    }),
  );

  /* ------------------------------------------------------ Thai line breaks */
  await armTool();
  const thaiPoint = await planPoint(0.5, 0.74);
  const thaiPlaced = await placeNote(thaiPoint);
  await cdp.type(THAI_TEXT);
  await sleep(300);
  await finishEdit();
  const thaiNote = thaiPlaced.fresh[0];
  const thai = await cdp.evaluate(`(() => {
    const note = ${NOTE_STATE}.find((entry) => entry.id === ${JSON.stringify(thaiNote.id)});
    if (!note || !note.text) return null;
    const source = note.text.original || "";
    const ctx = document.createElement("canvas").getContext("2d");
    ctx.font = note.text.fontSize + "px Virgil, Segoe UI Emoji";
    const lines = note.text.value.split("\\n");
    const boundaries = new Set([0]);
    let at = 0;
    for (const part of new Intl.Segmenter("th", { granularity: "word" }).segment(source)) {
      at += part.segment.length;
      boundaries.add(at);
    }
    let offset = 0;
    const starts = [];
    for (const line of lines) {
      while (offset < source.length && source[offset] === " ") offset += 1;
      starts.push({ start: offset, ok: boundaries.has(offset), line });
      offset += line.length;
    }
    const mark = /^[\\u0e31\\u0e34-\\u0e3a\\u0e47-\\u0e4e]/;
    return {
      lines,
      starts,
      covered: offset === source.length,
      widths: lines.map((line) => Math.round(ctx.measureText(line).width * 10) / 10),
      boundary: note.text.width,
      markFree: lines.every((line) => !mark.test(line)),
      tooShort: lines.filter((line) => line.trim().length < 2).length,
      value: note.text.value,
      original: note.text.original,
    };
  })()`);
  check(
    "a Thai note wraps only at Intl.Segmenter word boundaries",
    Boolean(thai) && thai.lines.length > 1 && thai.covered &&
      thai.starts.every((entry) => entry.ok) &&
      thai.widths.every((width) => width <= thai.boundary + 0.5),
    JSON.stringify(thai && { starts: thai.starts, widths: thai.widths, boundary: thai.boundary, covered: thai.covered }),
  );
  check(
    "no line of a Thai note starts with a combining mark",
    Boolean(thai) && thai.markFree && thai.tooShort === 0,
    JSON.stringify(thai && { markFree: thai.markFree, tooShort: thai.tooShort, lines: thai.lines }),
  );
  check(
    "the Thai wrap keeps the clean source and adds no invisible characters",
    Boolean(thai) && thai.original === THAI_TEXT && thai.value === thai.lines.join("\n") &&
      !/[\u200b-\u200f\u2060\ufeff]/u.test(thai.value),
    JSON.stringify(thai && { original: thai.original }),
  );

  /* English must keep Excalidraw's own wrapping: a break only between words. */
  await armTool();
  const englishPoint = await planPoint(0.86, 0.2);
  const englishPlaced = await placeNote(englishPoint);
  await cdp.type(ENGLISH_TEXT);
  await sleep(300);
  await finishEdit();
  const english = await cdp.evaluate(`(() => {
    const note = ${NOTE_STATE}.find((entry) => entry.id === ${JSON.stringify(englishPlaced.fresh[0].id)});
    if (!note || !note.text) return null;
    const lines = note.text.value.split("\\n");
    return {
      lines,
      whole: lines.every((line) => /^\\S+( \\S+)*$/.test(line)),
      same: lines.join(" ").replace(/\\s+/g, " ").trim(),
      widths: note.text.widths,
      available: note.text.available,
      fits: note.text.fits,
    };
  })()`);
  check(
    "English text breaks at its spaces, word by word",
    Boolean(english) && english.lines.length > 1 && english.whole && english.same === ENGLISH_TEXT,
    JSON.stringify(english),
  );
  check(
    "every English line stays inside the paper",
    Boolean(english) && english.fits && english.widths.every((width) => width <= english.available + 0.5),
    JSON.stringify(english && { widths: english.widths, available: english.available }),
  );

  /* Mixed script and a long unbreakable token: both have to stay inside the
     paper, so the URL is hard-broken rather than clipped at the border. */
  await armTool();
  const mixedPoint = await planPoint(0.24, 0.28);
  const mixedPlaced = await placeNote(mixedPoint);
  await cdp.type(MIXED_TEXT);
  await sleep(300);
  await finishEdit();
  await armTool();
  const urlPoint = await planPoint(0.24, 0.55);
  const urlPlaced = await placeNote(urlPoint);
  await cdp.type(URL_TEXT);
  await sleep(300);
  await finishEdit();
  await sleep(700);
  const fitted = await cdp.evaluate(`(() => {
    const notes = ${NOTE_STATE};
    const find = (id) => notes.find((note) => note.id === id);
    const mixed = find(${JSON.stringify(mixedPlaced.fresh[0].id)});
    const url = find(${JSON.stringify(urlPlaced.fresh[0].id)});
    const withText = notes.filter((note) => note.text);
    return {
      mixed: mixed && { lines: mixed.text.value.split("\\n"), widths: mixed.text.widths, available: mixed.text.available, fits: mixed.text.fits, original: mixed.text.original },
      url: url && { lines: url.text.value.split("\\n"), widths: url.text.widths, available: url.text.available, fits: url.text.fits, original: url.text.original },
      total: withText.length,
      unfit: withText.filter((note) => !note.text.fits).map((note) => ({ id: note.id, widths: note.text.widths, available: note.text.available })),
    };
  })()`);
  check(
    "a mixed Thai and English note fits inside its paper",
    Boolean(fitted.mixed) && fitted.mixed.fits && fitted.mixed.lines.length > 1 && fitted.mixed.original === MIXED_TEXT,
    JSON.stringify(fitted.mixed),
  );
  check(
    "a long URL breaks inside the paper instead of running past it",
    Boolean(fitted.url) && fitted.url.fits && fitted.url.lines.length > 1 &&
      squeeze(fitted.url.original) === squeeze(URL_TEXT),
    JSON.stringify(fitted.url),
  );
  check(
    "every note line fits inside its own paper",
    fitted.total >= 6 && fitted.unfit.length === 0,
    JSON.stringify({ total: fitted.total, unfit: fitted.unfit }),
  );
  /* The same repair covers a plain text element whose width was fixed by hand;
     an auto-resizing one has no wrap at all and is left alone. */
  await cdp.evaluate(`(() => {
    const api = window.__boardsApi;
    api.updateScene({
      elements: [...api.getSceneElements(), {
        id: "free-thai", type: "text", x: 300, y: 620, width: 168, height: 50, angle: 0,
        strokeColor: "#1e1e1e", backgroundColor: "transparent", fillStyle: "solid", strokeWidth: 1,
        strokeStyle: "solid", roughness: 0, opacity: 100, groupIds: [], frameId: null, roundness: null,
        seed: 1234567, version: 1, versionNonce: 1, isDeleted: false, boundElements: null, updated: 1,
        link: null, locked: false, fontSize: 20, fontFamily: 1, text: ${JSON.stringify(THAI_TEXT)},
        textAlign: "left", verticalAlign: "top", containerId: null, originalText: ${JSON.stringify(THAI_TEXT)},
        lineHeight: 1.25, baseline: 18, autoResize: false,
      }],
    });
    return true;
  })()`);
  await sleep(1800);
  const free = await cdp.evaluate(
    thaiLineReport('window.__boardsApi.getSceneElements().find((entry) => entry.id === "free-thai")'),
  );
  check(
    "fixed-width free text is word-wrapped too",
    Boolean(free) && free.lines.length > 1 && free.covered &&
      free.starts.every((entry) => entry.ok) &&
      free.widths.every((width) => width <= 168.5) &&
      free.markFree && free.original === THAI_TEXT,
    JSON.stringify(free && { lines: free.lines, widths: free.widths, starts: free.starts }),
  );
  await cdp.screenshot(path.join(SHOTS, "thai-wrap-light.png"));

  /* The saved board keeps the word-wrapped lines, not the character wrap. */
  await openBoard();
  const reloadedThai = await cdp.evaluate(`(() => {
    const note = ${NOTE_STATE}.find((entry) => entry.id === ${JSON.stringify(thaiNote.id)});
    return note && note.text ? { value: note.text.value, original: note.text.original } : null;
  })()`);
  check(
    "reloading the board keeps the Thai word wrap",
    Boolean(reloadedThai) && reloadedThai.value === thai.value && reloadedThai.original === THAI_TEXT,
    JSON.stringify(reloadedThai && { lines: reloadedThai.value.split("\n").length }),
  );

  /* ---------------------------------------------------------- the colour */
  await armTool();
  await cdp.click(".note-swatch[aria-label='ชมพู']");
  await sleep(300);
  const pinkMemory = await cdp.evaluate(`localStorage.getItem("boards-note-color")`);
  const pinkChosen = await cdp.evaluate(`document.querySelector(".note-swatch[aria-label='ชมพู']")?.getAttribute("aria-pressed")`);
  const third = await planPoint(0.36, 0.62);
  const placed3 = await placeNote(third);
  await cdp.type("สีชมพู on dark");
  await sleep(300);
  await finishEdit();
  const note3 = placed3.fresh[0];
  check(
    "the picked colour is remembered and the next note is pink",
    pinkMemory === "pink" && pinkChosen === "true" && note3?.fill === "#ffdeeb" && note3?.stroke === "#d6336c",
    JSON.stringify({ memory: pinkMemory, chosen: pinkChosen, fill: note3?.fill, stroke: note3?.stroke }),
  );

  /* ----------------------------------------------------------- dark theme */
  await cdp.evaluate(`document.querySelector(".theme-toggle").click()`);
  await cdp.waitFor(`document.documentElement.dataset.theme === "dark"`, { label: "dark theme" });
  await sleep(800);
  const dark = await cdp.evaluate(`(() => {
    const notes = ${NOTE_STATE};
    return {
      theme: window.__boardsApi.getAppState().theme,
      canvas: getComputedStyle(document.querySelector(".canvas")).backgroundColor,
      notes: notes.map((note) => ({ fill: note.fill, stroke: note.stroke, ink: note.text?.ink })),
    };
  })()`);
  check(
    "dark theme keeps the note on its own paper colours",
    dark.theme === "dark" && dark.notes.length === 7 &&
      dark.notes.every((note) => note.ink === INK || note.ink === null) &&
      dark.notes.filter((note) => note.ink).length === 7 &&
      dark.notes.some((note) => note.fill === "#fff3bf" && note.stroke === "#f08c00") &&
      dark.notes.some((note) => note.fill === "#ffdeeb" && note.stroke === "#d6336c"),
    JSON.stringify(dark),
  );
  await cdp.screenshot(path.join(SHOTS, "sticky-dark.png"));
  await cdp.screenshot(path.join(SHOTS, "thai-wrap-dark.png"));

  /* --------------------------------------------------------------- phones */
  await cdp.evaluate(`document.querySelector(".theme-toggle").click()`);
  await cdp.waitFor(`document.documentElement.dataset.theme === "light"`, { label: "light theme" });
  await cdp.viewport(393, 852);
  await sleep(1600);
  const phone = await cdp.evaluate(`(() => {
    const button = document.querySelector(".App-toolbar--mobile .tools-note");
    const row = button?.closest(".App-toolbar");
    const box = row?.getBoundingClientRect();
    return {
      button: Boolean(button),
      visible: button ? getComputedStyle(button).display !== "none" && button.getBoundingClientRect().width > 20 : false,
      insideRow: box ? box.left >= 0 && box.right <= document.documentElement.clientWidth + 1 : false,
      rowFits: row ? row.scrollWidth <= row.clientWidth + 1 : false,
      pageFits: document.documentElement.scrollWidth <= window.innerWidth,
      overflowButton: document.querySelectorAll(".App-toolbar .tools-more").length,
      box: box && [Math.round(box.left), Math.round(box.right), Math.round(box.width)],
    };
  })()`);
  check(
    "at 393 px the note button still fits inside Excalidraw's mobile row",
    phone.button && phone.visible && phone.insideRow && phone.rowFits && phone.pageFits && phone.overflowButton === 0,
    JSON.stringify(phone),
  );
  await cdp.evaluate(`document.querySelector(".tools-note").click()`);
  await sleep(350);
  const phoneArmed = await cdp.evaluate(`(() => {
    const pop = document.querySelector(".note-colors")?.getBoundingClientRect();
    return { pressed: document.querySelector(".tools-note").getAttribute("aria-pressed"), pop: Boolean(pop),
      inside: pop ? pop.left >= 0 && pop.right <= innerWidth + 1 : false };
  })()`);
  check("the colour picker stays on screen on a phone", phoneArmed.pressed === "true" && phoneArmed.pop && phoneArmed.inside, JSON.stringify(phoneArmed));
  const tap = await planPoint(0.5, 0.55);
  await cdp.evaluate(`document.querySelector(".note-overlay").dispatchEvent(new PointerEvent("pointerdown", { clientX: ${JSON.stringify(tap.x)}, clientY: ${JSON.stringify(tap.y)}, bubbles: true, cancelable: true, pointerType: "touch" }))`);
  await cdp.waitFor(`!!document.querySelector("textarea.excalidraw-wysiwyg")`, { label: "phone note editor" });
  await cdp.type("โน้ตบนมือถือ");
  await sleep(300);
  await finishEdit();
  const phoneNote = (await sceneNotes()).at(-1);
  check(
    "tapping the board on a phone drops a note at that point",
    phoneNote?.text?.value === "โน้ตบนมือถือ" && phoneNote.width === 200 &&
      Math.abs(phoneNote.x + 100 - tap.scene.x) <= 4 && Math.abs(phoneNote.y + 100 - tap.scene.y) <= 4,
    JSON.stringify(phoneNote && { x: phoneNote.x, y: phoneNote.y, want: tap.scene, v: phoneNote.text?.value }),
  );
  await cdp.screenshot(path.join(SHOTS, "sticky-phone.png"));

  /* ------------------------------------------------- idle: two tabs, no loop */
  await sleep(2200); // let the last edit's debounce land
  const watcher = await openTab(`${server}/b/${BOARD}`);
  await watcher.cdp.waitFor(
    `!!window.__boardsApi && !!document.querySelector(".App-toolbar .tools-note") && document.readyState === "complete"`,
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
  check(
    "an idle board pushes nothing over the socket, in either tab",
    idle.first === 0 && idle.second === 0,
    JSON.stringify(idle),
  );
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
