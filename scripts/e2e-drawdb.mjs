#!/usr/bin/env node
/**
 * e2e-drawdb.mjs — real-browser smoke test for the hosted drawDB editor.
 *
 * It boots a throwaway data/gallery world and app/server.mjs, then:
 *   catalogue → type picker → drawDB board → two tables + a relationship →
 *   autosave → reload → conflict → mobile catalogue.
 *
 * Screenshots land in the scratchpad the task asked for (override SHOTS_DIR).
 * Usage: node scripts/e2e-drawdb.mjs [--keep]
 */

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SERVER_ENV = { ...process.env };
for (const key of ["AUTH_MODE", "AUTH_REQUIRED", "AUTH_HEADER_ID", "ALLOWED_ORIGINS"]) {
  delete SERVER_ENV[key];
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const SERVER = path.join(ROOT, "app", "server.mjs");
const BUILD = path.join(ROOT, "gallery", "build.mjs");
const DRAWDB = path.join(ROOT, "vendor", "drawdb", "dist");
const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const KEEP = process.argv.includes("--keep");
const TMP_BASE = process.platform === "win32" ? os.tmpdir() : "/tmp";
const TMP_ROOT = path.join(TMP_BASE, `e2e-drawdb-${process.pid}`);
const DATA_DIR = path.join(TMP_ROOT, "data");
const GALLERY_DIR = path.join(TMP_ROOT, "gallery");
const SHOTS_DIR =
  process.env.SHOTS_DIR ||
  "/private/tmp/claude-501/-Users-aixt-panpan-orca-projects-Excalidraw/7c670097-062f-4898-adf8-b4aa5a0baf0d/scratchpad/drawdb";

let server = null;
let chrome = null;
let cdp = null;
let base = "";
let passed = 0;
const failures = [];
const external = new Set();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function pass(name, detail = "") {
  passed += 1;
  console.log(`PASS ${name}${detail ? ` — ${detail}` : ""}`);
}

function supervise(child) {
  const state = { child, out: "", err: "", exited: false, code: null };
  child.stdout?.on("data", (chunk) => (state.out += String(chunk)));
  child.stderr?.on("data", (chunk) => (state.err += String(chunk)));
  child.once("exit", (code) => {
    state.exited = true;
    state.code = code;
  });
  return state;
}

async function freePort() {
  const listener = net.createServer();
  await new Promise((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", resolve);
  });
  const port = listener.address().port;
  await new Promise((resolve) => listener.close(resolve));
  return port;
}

function runCommand(command, args, { env = process.env, timeout = 120000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), timeout);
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

async function buildCatalogue() {
  await mkdir(GALLERY_DIR, { recursive: true });
  const result = await runCommand(process.execPath, [BUILD, "--no-render"], {
    env: { ...process.env, SCENES_DIR: DATA_DIR, SITE_DIR: GALLERY_DIR },
  });
  if (result.code !== 0 || !existsSync(path.join(GALLERY_DIR, "index.html"))) {
    throw new Error(`gallery build failed: ${result.err || result.out}`);
  }
}

async function bootServer(port) {
  const child = spawn(process.execPath, [SERVER], {
    cwd: ROOT,
    env: {
      ...SERVER_ENV,
      PORT: String(port),
      DATA_DIR,
      GALLERY_DIR,
      GALLERY_BUILD: BUILD,
      APP_DIR: path.join(ROOT, "app", "dist"),
      DRAWDB_DIR: DRAWDB,
      AUTH_MODE: "none",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server = supervise(child);
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (server.exited) throw new Error(`server exited (${server.code}): ${server.err || server.out}`);
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1000) });
      if (res.ok) return;
    } catch {
      /* not up yet */
    }
    await sleep(150);
  }
  throw new Error(`server did not start: ${server.err || server.out}`);
}

async function findPageTarget(port) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const page = targets.find((target) => target.type === "page" && target.webSocketDebuggerUrl);
      if (page) return page;
    } catch {
      /* retry */
    }
    await sleep(150);
  }
  throw new Error("Chrome did not expose a page target");
}

class CDP {
  static async connect(url) {
    const socket = new WebSocket(url);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("CDP socket timeout")), 10000);
      socket.addEventListener("open", () => (clearTimeout(timer), resolve()), { once: true });
      socket.addEventListener("error", () => (clearTimeout(timer), reject(new Error("CDP socket error"))), {
        once: true,
      });
    });
    return new CDP(socket);
  }

  constructor(socket) {
    this.socket = socket;
    this.nextId = 0;
    this.pending = new Map();
    this.closed = false;
    this.exceptions = [];
    socket.addEventListener("message", (event) => this.onMessage(event.data));
    socket.addEventListener("close", () => {
      this.closed = true;
      for (const entry of this.pending.values()) entry.reject(new Error("CDP closed"));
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
    if (message.method === "Network.requestWillBeSent") {
      const url = message.params?.request?.url || "";
      if (/^https?:/i.test(url) && !url.startsWith(base)) external.add(url);
    }
    if (message.method === "Runtime.exceptionThrown") {
      const text = message.params?.exceptionDetails?.exception?.description || message.params?.exceptionDetails?.text;
      if (text) this.exceptions.push(String(text).split("\n")[0]);
    }
  }

  send(method, params = {}) {
    if (this.closed) return Promise.reject(new Error(`CDP closed (${method})`));
    const id = (this.nextId += 1);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`CDP timeout: ${method}`));
      }, 20000);
      this.pending.set(id, {
        method,
        resolve: (value) => (clearTimeout(timer), resolve(value)),
        reject: (error) => (clearTimeout(timer), reject(error)),
      });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    if (!this.closed) {
      this.closed = true;
      this.socket.close();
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
      throw new Error(String(result.exceptionDetails.exception?.description || result.exceptionDetails.text).split("\n")[0]);
    }
    return result.result?.value;
  }

  async waitFor(expression, { timeout = 8000, interval = 120, label = expression } = {}) {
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
        throw new Error(`timed out waiting for ${label} (last: ${JSON.stringify(last)})`);
      }
      await sleep(interval);
    }
  }

  async navigate(url) {
    const origin = await this.evaluate("performance.timeOrigin").catch(() => null);
    await this.send("Page.navigate", { url });
    await this.waitFor('document.readyState === "complete"', { timeout: 15000, label: "document ready" });
    if (origin) {
      await this.waitFor(`Math.abs(performance.timeOrigin - ${Number(origin)}) > 0.001`, {
        timeout: 5000,
        label: "navigation",
      }).catch(() => {});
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
    await sleep(60);
    const box = await this.evaluate(`(() => {
      const el = document.querySelector(${quoted});
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return r.width && r.height ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
    })()`);
    if (!box) throw new Error(`${selector} is not visible`);
    await this.mouse("mouseMoved", box.x, box.y);
    await this.mouse("mousePressed", box.x, box.y, 1);
    await this.mouse("mouseReleased", box.x, box.y, 0);
  }

  async mouse(type, x, y, buttons = 0) {
    await this.send("Input.dispatchMouseEvent", {
      type,
      x,
      y,
      button: type === "mouseMoved" ? "none" : "left",
      buttons,
      clickCount: type === "mouseMoved" ? 0 : 1,
      pointerType: "mouse",
    });
  }

  async drag(from, to) {
    await this.mouse("mouseMoved", from.x, from.y);
    await sleep(100);
    await this.mouse("mousePressed", from.x, from.y, 1);
    await sleep(120);
    for (let i = 1; i <= 8; i += 1) {
      await this.mouse("mouseMoved", from.x + ((to.x - from.x) * i) / 8, from.y + ((to.y - from.y) * i) / 8, 1);
      await sleep(35);
    }
    await this.mouse("mouseReleased", to.x, to.y, 0);
    await sleep(250);
  }

  async screenshot(name) {
    await mkdir(SHOTS_DIR, { recursive: true });
    const result = await this.send("Page.captureScreenshot", { format: "png", fromSurface: true });
    const file = path.join(SHOTS_DIR, `${name}.png`);
    await writeFile(file, Buffer.from(result.data, "base64"));
    console.log(`SHOT ${file}`);
    return file;
  }
}

/** Evaluate an expression inside the drawDB iframe (same-origin). */
function frameEval(expression) {
  return cdp.evaluate(`(() => {
    const frame = document.querySelector("iframe");
    const d = frame && frame.contentDocument;
    if (!d) return null;
    return (${expression})(d, frame);
  })()`);
}

async function waitFrameReady() {
  await cdp.waitFor(
    `(() => {
      const f = document.querySelector("iframe");
      const d = f && f.contentDocument;
      return Boolean(d && d.querySelector("#root") && d.body.innerText.includes("เพิ่มตาราง"));
    })()`,
    { timeout: 25000, label: "drawDB editor in iframe" },
  );
}

async function addTable() {
  const ok = await frameEval(`(d) => {
    const button = [...d.querySelectorAll("button")].find((b) => b.innerText.trim() === "เพิ่มตาราง");
    if (!button) return false;
    button.click();
    return true;
  }`);
  if (!ok) throw new Error("drawDB add-table button not found");
  await sleep(500);
}

async function tableState() {
  return frameEval(`(d, frame) => {
    const ir = frame.getBoundingClientRect();
    const boxes = [...d.querySelectorAll("div")]
      .filter((el) => typeof el.className === "string" && el.className.includes("cursor-move") && el.className.includes("shadow"))
      .map((el) => {
        const r = el.getBoundingClientRect();
        const grip = [...el.querySelectorAll("button")].find((b) => b.className.includes("rounded-full"));
        const gr = grip && grip.getBoundingClientRect();
        const row = grip && grip.parentElement.getBoundingClientRect();
        return {
          id: el.innerText.split("\\n")[0],
          x: ir.x + r.x,
          y: ir.y + r.y,
          width: r.width,
          height: r.height,
          grip: gr ? { x: ir.x + gr.x + gr.width / 2, y: ir.y + gr.y + gr.height / 2 } : null,
          row: row ? { x: ir.x + row.x + 60, y: ir.y + row.y + row.height / 2 } : null,
        };
      });
    return {
      boxes,
      relationships: Number(d.body.innerText.match(/ความสัมพันธ์ \\((\\d+)\\)/)?.[1] ?? -1),
      tables: Number(d.body.innerText.match(/ตาราง \\((\\d+)\\)/)?.[1] ?? -1),
    };
  }`);
}

async function waitSaved() {
  await cdp.waitFor(
    `document.querySelector("#state") && document.querySelector("#state").textContent.includes("บันทึกแล้ว")`,
    { timeout: 15000, label: "saved pill" },
  );
}

async function main() {
  if (!existsSync(path.join(ROOT, "app", "dist", "index.html"))) {
    throw new Error("app/dist is missing; run `cd app && npx vite build` first");
  }
  if (!existsSync(path.join(DRAWDB, "index.html"))) {
    throw new Error("vendor/drawdb/dist is missing; build the vendored drawDB first");
  }
  if (!existsSync(CHROME)) throw new Error(`${CHROME} not found (set CHROME=/path/to/chrome)`);

  await rm(TMP_ROOT, { recursive: true, force: true });
  await mkdir(DATA_DIR, { recursive: true });
  await mkdir(SHOTS_DIR, { recursive: true });
  await buildCatalogue();

  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  await bootServer(port);

  const chromePort = await freePort();
  const profile = await mkdtemp(path.join(os.tmpdir(), "e2e-drawdb-chrome-"));
  chrome = supervise(
    spawn(
      CHROME,
      [
        "--headless=new",
        "--no-sandbox",
        "--disable-gpu",
        "--hide-scrollbars",
        "--no-first-run",
        "--no-default-browser-check",
        "--mute-audio",
        `--remote-debugging-port=${chromePort}`,
        `--user-data-dir=${profile}`,
        "--window-size=1440,900",
        "about:blank",
      ],
      { stdio: "ignore" },
    ),
  );
  const target = await findPageTarget(chromePort);
  cdp = await CDP.connect(target.webSocketDebuggerUrl);
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("Network.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

  // 1. Catalogue type picker.
  await cdp.navigate(`${base}/`);
  await cdp.waitFor('document.querySelector("#new-board")', { timeout: 15000, label: "new-board button" });
  await cdp.click("#new-board");
  await cdp.waitFor('!document.querySelector("#type-modal").hidden', { label: "type picker" });
  const choices = await cdp.evaluate(`[...document.querySelectorAll(".type-choice")].map((b) => b.dataset.type)`);
  if (choices.join(",") !== "excalidraw,drawdb") throw new Error(`type choices are ${choices.join(",")}`);
  await cdp.screenshot("catalog-type-picker");
  pass("catalogue type picker", "Excalidraw + drawDB");

  // 2. Create the drawDB board from the picker.
  await cdp.click('.type-choice[data-type="drawdb"]');
  await cdp.waitFor('location.pathname.startsWith("/d/")', { timeout: 15000, label: "drawDB route" });
  const boardId = await cdp.evaluate("location.pathname.split('/').pop()");
  await waitFrameReady();
  const thai = await frameEval(`(d) => d.body.innerText.includes("ไดอะแกรม") && d.body.innerText.includes("เพิ่มตาราง")`);
  if (!thai) throw new Error("drawDB UI is not Thai");
  const shareButtons = await frameEval(`(d) => [...d.querySelectorAll("button")]
    .map((b) => b.innerText.trim())
    .filter((text) => /^(แชร์|Share)$/.test(text))`);
  if (shareButtons.length) throw new Error("hosted editor still shows Share");
  pass("drawDB editor loads hosted and in Thai", `/d/${boardId}`);
  pass("hosted editor hides Share");

  // 3. Source link in the shell drawer.
  await frameEval(`(d) => d.querySelector('[data-hosted-action="history"]').click()`);
  await cdp.waitFor('document.querySelector("#history").classList.contains("open")', { label: "history drawer" });
  const source = await cdp.evaluate(`(() => {
    const a = document.querySelector(".drawer-foot a");
    return a && a.href;
  })()`);
  if (!source || !source.includes("KrongPan/custom_excalidraw")) throw new Error(`bad Source link: ${source}`);
  await cdp.click("#history-close");
  pass("AGPL Source link", source);

  // 4. Two tables, separated so the relationship drag is unambiguous.
  await addTable();
  await addTable();
  let state = await tableState();
  if (state.tables !== 2 || state.boxes.length !== 2) throw new Error(`expected 2 tables, got ${state.tables}`);
  const last = state.boxes[state.boxes.length - 1];
  await cdp.drag(
    { x: last.x + 60, y: last.y + 20 },
    { x: last.x - 320, y: last.y + 20 },
  );
  state = await tableState();
  if (state.boxes.length !== 2) throw new Error("lost a table while arranging it");
  pass("added two tables", state.boxes.map((b) => b.id).join(", "));

  // 5. Relationship: drag the field grip of one table onto the other table's field.
  const first = state.boxes[0];
  const second = state.boxes[1];
  if (!first.grip || !second.row) throw new Error("field grips were not rendered");
  await cdp.drag(first.grip, second.row);
  await cdp.waitFor(
    `(() => {
      const f = document.querySelector("iframe");
      const d = f && f.contentDocument;
      return d && /ความสัมพันธ์ \\((\\d+)\\)/.test(d.body.innerText) && Number(d.body.innerText.match(/ความสัมพันธ์ \\((\\d+)\\)/)[1]) >= 1;
    })()`,
    { timeout: 6000, label: "relationship created" },
  );
  // 5b. Auto-arrange so the screenshot shows two readable tables, not an overlap.
  const beforeArrange = JSON.stringify((await tableState()).boxes.map((b) => [b.x, b.y]));
  await frameEval(`(d) => {
    const button = d.querySelector('button[title="จัดเรียงอัตโนมัติ"]');
    if (!button) throw new Error("auto arrange button missing");
    button.click();
  }`);
  await sleep(350);
  const picked = await frameEval(`(d) => {
    const item = [...d.querySelectorAll("div, button, li")]
      .find((node) => node.textContent.trim() === "Layered, left to right");
    if (!item) return false;
    (item.closest("button") || item).click();
    return true;
  }`);
  if (!picked) throw new Error("auto arrange menu did not open");
  await sleep(1800);
  const afterArrange = JSON.stringify((await tableState()).boxes.map((b) => [b.x, b.y]));
  if (beforeArrange === afterArrange) throw new Error("auto arrange did not move the tables");

  // Fit-to-view can jump to 245%; zoom out with the toolbar control.
  for (let i = 0; i < 6; i += 1) {
    await frameEval(`(d) => {
      const button = [...d.querySelectorAll("button")]
        .find((node) => node.querySelector("i.fa-magnifying-glass-minus"));
      if (!button) throw new Error("zoom-out button missing");
      button.click();
    }`);
    await sleep(90);
  }
  await frameEval(`(d) => {
    const button = [...d.querySelectorAll("button")]
      .find((node) => node.querySelector("i.fa-magnifying-glass-plus"));
    if (!button) throw new Error("zoom-in button missing");
    button.click();
  }`);
  await sleep(150);
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await cdp.mouse("mouseMoved", 700, 760);
  await sleep(300);
  await cdp.screenshot("editor-schema");
  pass("added a relationship", "auto-arranged");

  // 6. Autosave, then reload and verify the schema comes back.
  await waitSaved();
  const savedVersion = await cdp.evaluate(`fetch("/api/boards/${boardId}/diagram").then((r) => r.json()).then((j) => j.version)`);
  if (!(savedVersion >= 1)) throw new Error(`unexpected saved version ${savedVersion}`);
  pass("autosaved", `version ${savedVersion}`);

  // drawDB exports its own PNG about 1.5 s after a save; give it time so the
  // catalogue card can show a real preview instead of the placeholder.
  await sleep(2600);
  const previewPath = path.join(DATA_DIR, boardId, "drawdb-preview.png");
  if (!existsSync(previewPath)) throw new Error(`drawDB preview was not uploaded: ${previewPath}`);
  pass("drawDB uploaded its own preview", `${boardId}/drawdb-preview.png`);
  const editorForeign = [...external].filter((url) => !url.startsWith(base));
  if (editorForeign.length) throw new Error(`editor requests outside origin: ${editorForeign.slice(0, 5).join(", ")}`);
  pass("editor stayed same-origin", "no outside requests");

  await cdp.send("Page.reload", { ignoreCache: true });
  await cdp.waitFor('document.readyState === "complete"', { timeout: 15000, label: "reload" });
  await waitFrameReady();
  await cdp.waitFor(
    `(() => {
      const f = document.querySelector("iframe");
      const d = f && f.contentDocument;
      if (!d) return false;
      const tables = d.body.innerText.match(/ตาราง \\((\\d+)\\)/);
      const rels = d.body.innerText.match(/ความสัมพันธ์ \\((\\d+)\\)/);
      return tables && rels && Number(tables[1]) === 2 && Number(rels[1]) >= 1;
    })()`,
    { timeout: 20000, label: "schema after reload" },
  );
  await cdp.screenshot("editor-after-reload");
  pass("two tables and relationship survive reload");

  // 7. Conflict: advance the server version behind the editor's back, then edit.
  const bumped = await cdp.evaluate(`(async () => {
    const current = await fetch("/api/boards/${boardId}/diagram").then((r) => r.json());
    const res = await fetch("/api/boards/${boardId}/diagram", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ version: current.version, diagram: current.diagram }),
    });
    return res.status;
  })()`);
  if (bumped !== 200) throw new Error(`could not bump version: HTTP ${bumped}`);
  await addTable();
  await cdp.waitFor('!document.querySelector("#conflict").hidden', { timeout: 15000, label: "conflict bar" });
  const conflictText = await cdp.evaluate('document.querySelector("#conflict-text").textContent.trim()');
  await cdp.screenshot("editor-conflict");
  pass("stale save shows a conflict", conflictText);

  // 8. Back to the catalogue: card + type badge, then mobile view.
  await buildCatalogue();
  await cdp.navigate(`${base}/`);
  await cdp.waitFor(`document.querySelector(".card[data-type='drawdb']")`, {
    timeout: 15000,
    label: "drawDB card",
  });
  const badge = await cdp.evaluate(`document.querySelector(".card[data-type='drawdb'] .type-badge").textContent.trim()`);
  await cdp.screenshot("catalog-drawdb-card");
  pass("catalogue card shows drawDB", badge);

  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 393, height: 852, deviceScaleFactor: 1, mobile: true });
  await cdp.navigate(`${base}/`);
  await cdp.waitFor(`document.querySelector(".card[data-type='drawdb']")`, {
    timeout: 10000,
    label: "mobile drawDB card",
  });
  await cdp.screenshot("catalog-mobile");
  pass("mobile catalogue", "393x852");

  // 9. No outside network calls from the hosted editor.
  const foreign = [...external].filter((url) => !url.startsWith(base));
  if (foreign.length) throw new Error(`outside requests: ${foreign.slice(0, 5).join(", ")}`);
  if (cdp.exceptions.length) throw new Error(`page exception: ${cdp.exceptions[0]}`);
  pass("no outside network calls / page exceptions");
}

try {
  await main();
} catch (error) {
  failures.push(error.message);
  console.error(`FAIL ${error.message}`);
  if (cdp) await cdp.screenshot("failure").catch(() => {});
} finally {
  cdp?.close();
  if (chrome?.child && !KEEP) chrome.child.kill("SIGKILL");
  if (server?.child && !KEEP) server.child.kill("SIGKILL");
  if (!KEEP) await rm(TMP_ROOT, { recursive: true, force: true }).catch(() => {});
  if (KEEP) console.log(`kept ${TMP_ROOT}; screenshots ${SHOTS_DIR}`);
  console.log(`\nSUMMARY ${passed} passed, ${failures.length} failed`);
  console.log(`SHOTS ${SHOTS_DIR}`);
  if (failures.length) process.exitCode = 1;
}
