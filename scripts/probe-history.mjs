#!/usr/bin/env node
/**
 * Headless-Chrome probe for the board history panel and the restore flow.
 *
 * It owns everything it needs: a free port, a throwaway DATA_DIR seeded with a
 * board that has 3 change snapshots and 2 daily snapshots, and its own headless
 * Chrome. Nothing under gallery/ is touched.
 *
 *   cd app && npm run build && cd ..
 *   node scripts/probe-history.mjs
 *
 * Asserts:
 *   - the ⋮ menu carries "ประวัติ" with an inline clock icon
 *   - the panel lists 2 daily + 3 change snapshots, newest first, with Thai labels
 *   - a row opens a read-only preview whose element count matches the snapshot
 *   - focus starts on the close button and Tab never leaves the panel
 *   - Escape closes the preview first, then the panel, and gives focus back
 *   - restoring replaces the canvas and the server scene, a second tab gets the
 *     broadcast within 3 s, and the list grows by the pre-restore snapshot
 *   - at 393x852 the sheet is full-screen and nothing overflows sideways
 *   - light and dark screenshots land in /tmp/fix-history/
 *
 * Exits non-zero on the first failing assertion group and prints every failure.
 */
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, stat, utimes, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import WebSocket from "../app/node_modules/ws/index.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SERVER = path.join(ROOT, "app", "server.mjs");
const DIST = path.join(ROOT, "app", "dist", "index.html");
const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SHOTS = "/tmp/fix-history";
const BOARD_NAME = "probe-history";
const TZ = "Asia/Bangkok";
const DAY_MS = 86_400_000;
const results = [];

let browser = null;
let server = null;
let tempRoot = null;

function check(name, ok, detail = "") {
  results.push({ name, ok: Boolean(ok), detail: String(detail || "") });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
  return Boolean(ok);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.on("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

/* ----------------------------------------------------------------- fixtures */

const dayFormat = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: TZ });
const stamp = (ms) => new Date(ms).toISOString().replace(/[:.]/g, "-");

/** A fully-formed Excalidraw element: the preview renders it, so no shortcuts. */
function probeRect(id, x, y, hue) {
  return {
    id,
    type: "rectangle",
    x,
    y,
    width: 120,
    height: 68,
    angle: 0,
    strokeColor: "#1e1e1e",
    backgroundColor: hue,
    fillStyle: "solid",
    strokeWidth: 2,
    strokeStyle: "solid",
    roughness: 1,
    opacity: 100,
    groupIds: [],
    frameId: null,
    roundness: { type: 3 },
    seed: 1000 + id.length * 7 + x,
    version: 1,
    versionNonce: 1,
    isDeleted: false,
    boundElements: null,
    updated: 1,
    link: null,
    locked: false,
    index: "a" + id.length,
  };
}

const COLORS = ["#a5d8ff", "#ffec99", "#b2f2bb", "#ffc9c9", "#d0bfff", "#ffd8a8"];

/** `count` elements in a row, ids prefixed so a restored version is recognisable. */
function sceneOf(prefix, count) {
  const elements = Array.from({ length: count }, (_, i) =>
    probeRect(`${prefix}-${i + 1}`, i * 150, (i % 2) * 110, COLORS[i % COLORS.length]),
  );
  return { type: "excalidraw", version: 2, source: "probe-history", elements, appState: { viewBackgroundColor: "#ffffff" }, files: {} };
}

/* --------------------------------------------------------------------- cdp */

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 0;
    this.pending = new Map();
    this.consoleErrors = [];
    this.consoleLog = [];
    ws.on("message", (raw) => {
      const message = JSON.parse(raw.toString());
      if (message.id) {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        if (message.error) pending.reject(new Error(`${message.error.code}: ${message.error.message}`));
        else pending.resolve(message.result || {});
        return;
      }
      if (message.method === "Runtime.exceptionThrown") {
        const details = message.params?.exceptionDetails;
        this.consoleErrors.push(details?.exception?.description || details?.text || "exception");
      }
      if (message.method === "Runtime.consoleAPICalled" && message.params?.type === "error") {
        this.consoleErrors.push((message.params.args || []).map((a) => a.value ?? a.description ?? a.type).join(" "));
      }
      if (message.method === "Runtime.consoleAPICalled" && message.params?.type !== "error") {
        this.consoleLog.push(
          `${message.params?.type}: ${(message.params.args || []).map((a) => a.value ?? a.description ?? a.type).join(" ")}`,
        );
        if (this.consoleLog.length > 200) this.consoleLog.shift();
      }
    });
  }

  send(method, params = {}) {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression, { awaitPromise = false } = {}) {
    const result = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise, userGesture: true });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || "evaluate failed");
    }
    return result.result?.value;
  }

  async waitFor(expression, { timeout = 12000, interval = 100, label = expression } = {}) {
    const deadline = Date.now() + timeout;
    let last = "";
    while (Date.now() < deadline) {
      try {
        if (await this.evaluate(expression, { awaitPromise: true })) return true;
      } catch (error) {
        last = error.message;
      }
      await sleep(interval);
    }
    throw new Error(`timeout waiting for ${label}${last ? ` (last: ${last})` : ""}`);
  }

  async click(selector) {
    const box = await this.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      el.scrollIntoView({ block: "center", inline: "center" });
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) return null;
      const style = getComputedStyle(el);
      if (style.visibility === "hidden" || style.display === "none") return null;
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    if (!box) throw new Error(`cannot click missing/invisible element ${selector}`);
    await sleep(60);
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
      await this.send("Input.dispatchMouseEvent", {
        type,
        x: box.x,
        y: box.y,
        button: type === "mouseMoved" ? "none" : "left",
        buttons: type === "mousePressed" ? 1 : 0,
        clickCount: 1,
      });
    }
    return box;
  }

  /** Native DOM click on a selector: immune to the toolbar re-laying itself out. */
  async tap(selector) {
    const literal = JSON.stringify(selector);
    await this.waitFor(`!!document.querySelector(${literal})`, { label: `element ${selector}`, timeout: 8000 });
    await this.evaluate(`(() => {
      const el = document.querySelector(${literal});
      el.scrollIntoView({ block: "nearest" });
      el.click();
      return true;
    })()`);
  }

  async key(key, code, vk, modifiers = 0) {
    const base = { key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers };
    await this.send("Input.dispatchKeyEvent", { type: "keyDown", ...base });
    await this.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
  }

  async tab() {
    return this.key("Tab", "Tab", 9);
  }

  async navigate(url) {
    await this.send("Page.navigate", { url });
    await this.waitFor("document.readyState === 'complete'", { label: `load ${url}` });
  }

  async screenshot(file) {
    const { data } = await this.send("Page.captureScreenshot", { format: "png" });
    await writeFile(file, Buffer.from(data, "base64"));
    return file;
  }

  async viewport(width, height, mobile = false) {
    if (width == null) {
      await this.send("Emulation.clearDeviceMetricsOverride");
      return;
    }
    await this.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
  }
}

async function connect(wsUrl, enable = ["Page", "Runtime", "Log"]) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", reject);
  });
  const cdp = new CDP(ws);
  for (const domain of enable) await cdp.send(`${domain}.enable`);
  return cdp;
}

/* ------------------------------------------------------------------- server */

async function startServer(dataDir, galleryDir, port) {
  const logs = [];
  const proc = spawn(process.execPath, [SERVER], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      DATA_DIR: dataDir,
      GALLERY_DIR: galleryDir,
      APP_DIR: path.join(ROOT, "app", "dist"),
      TZ,
      HISTORY_EVERY: "30",
      HISTORY_KEEP: "50",
      HISTORY_DAYS: "30",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  proc.stdout.on("data", (chunk) => logs.push(chunk.toString()));
  proc.stderr.on("data", (chunk) => logs.push(chunk.toString()));
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i += 1) {
    try {
      if ((await fetch(`${base}/api/health`)).ok) {
        for (let j = 0; j < 120 && !logs.join("").includes(`boards server on :${port}`); j += 1) await sleep(25);
        return { base, proc, logs };
      }
    } catch {
      /* still booting */
    }
    await sleep(100);
  }
  throw new Error(`server did not start:\n${logs.join("")}`);
}

async function api(base, pathname, init) {
  const res = await fetch(base + pathname, init);
  const text = await res.text();
  let body = text;
  try {
    body = JSON.parse(text);
  } catch {
    /* keep text */
  }
  return { status: res.status, body };
}

const jsonInit = (method, value) => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(value),
});

const idsOf = (scene) => (scene?.elements || []).map((el) => el.id);

async function snapshot(dir, name, scene, mtime) {
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, name);
  await writeFile(file, gzipSync(Buffer.from(JSON.stringify(scene))));
  const at = new Date(mtime);
  await utimes(file, at, at);
}

/* --------------------------------------------------------------------- main */

const shot = (name) => path.join(SHOTS, name);

async function cleanup() {
  if (browser && browser.exitCode === null) {
    browser.kill("SIGKILL");
    await sleep(200);
  }
  if (server && server.proc.exitCode === null) {
    server.proc.kill("SIGTERM");
    await Promise.race([new Promise((ok) => server.proc.once("exit", ok)), sleep(2000)]);
    if (server.proc.exitCode === null) server.proc.kill("SIGKILL");
  }
  if (tempRoot) await rm(tempRoot, { recursive: true, force: true }).catch(() => {});
}

process.on("SIGINT", async () => {
  await cleanup();
  process.exit(130);
});

(async () => {
  await mkdir(SHOTS, { recursive: true });
  tempRoot = await mkdtemp(path.join(os.tmpdir(), "boards-probe-history-"));
  const dataDir = path.join(tempRoot, "data");
  const galleryDir = path.join(tempRoot, "gallery");
  await mkdir(dataDir, { recursive: true });
  await mkdir(galleryDir, { recursive: true });

  if (!(await stat(DIST).catch(() => null))) {
    throw new Error(`missing ${DIST} — run: cd app && npm run build`);
  }

  const port = await freePort();
  server = await startServer(dataDir, galleryDir, port);
  const BASE = server.base;

  /* ---- seed: one board, 3 change snapshots, 2 daily snapshots ---- */
  const created = await api(BASE, "/api/boards", jsonInit("POST", { name: BOARD_NAME }));
  if (created.status !== 201 && created.status !== 200) throw new Error(`create board: ${created.status} ${JSON.stringify(created.body)}`);
  const boardId = created.body.id;

  const live = sceneOf("live", 2);
  const put = await api(BASE, `/api/boards/${boardId}`, jsonInit("PUT", live));
  if (put.status !== 200) throw new Error(`seed scene: ${put.status} ${JSON.stringify(put.body)}`);

  const now = Date.now();
  const versions = [
    { scene: sceneOf("v1", 2), at: now - 3 * 3600_000 },
    { scene: sceneOf("v2", 3), at: now - 2 * 3600_000 },
    { scene: sceneOf("v3", 4), at: now - 1 * 3600_000 },
  ];
  const changesDir = path.join(dataDir, boardId, "history", "changes");
  const dailyDir = path.join(dataDir, boardId, "history", "daily");
  for (const version of versions) {
    await snapshot(changesDir, `${stamp(version.at)}.excalidraw.gz`, version.scene, version.at);
  }
  const daily = [
    { scene: sceneOf("d1", 5), key: dayFormat.format(new Date(now - DAY_MS)) },
    { scene: sceneOf("d2", 3), key: dayFormat.format(new Date(now - 8 * DAY_MS)) },
  ];
  for (const entry of daily) {
    await snapshot(dailyDir, `${entry.key}.excalidraw.gz`, entry.scene, new Date(`${entry.key}T09:15:00+07:00`).getTime());
  }
  const newestChangeName = `${stamp(versions[2].at)}.excalidraw.gz`;
  const target = versions[2].scene;

  /* ---- chrome ---- */
  const debugPort = await freePort();
  const profile = await mkdtemp(path.join(os.tmpdir(), "probe-history-chrome-"));
  browser = spawn(
    CHROME,
    [
      "--headless=new",
      "--no-sandbox",
      "--disable-gpu",
      "--disable-dev-shm-usage",
      "--hide-scrollbars",
      "--no-first-run",
      "--no-default-browser-check",
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${profile}`,
      "--window-size=1440,900",
      "about:blank",
    ],
    { stdio: "ignore" },
  );

  let targets = null;
  for (let i = 0; i < 120; i += 1) {
    try {
      targets = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
      if (targets?.length) break;
    } catch {
      /* chrome still starting */
    }
    await sleep(100);
  }
  const page = targets?.find((target) => target.type === "page");
  if (!page) throw new Error("headless Chrome exposed no page target");
  const tab1 = await connect(page.webSocketDebuggerUrl);
  const versionInfo = await (await fetch(`http://127.0.0.1:${debugPort}/json/version`)).json();
  const browserCdp = await connect(versionInfo.webSocketDebuggerUrl, []);
  await tab1.viewport(1440, 900);

  const openEditor = async (cdp) => {
    await cdp.navigate(`${BASE}/b/${boardId}`);
    await cdp.waitFor(
      `!!window.__boardsApi && !!document.querySelector(".tools-more") && !document.body.textContent.includes("กำลังโหลดกระดาน")`,
      { label: "editor ready", timeout: 20000 },
    );
  };

  try {
    await tab1.send("Page.addScriptToEvaluateOnNewDocument", {
      source: `(() => {
        // Only a save that disagrees with the canvas is suspicious: after a
        // restore the editor must never publish the board it just replaced.
        window.__probeStaleSends = [];
        const send = WebSocket.prototype.send;
        WebSocket.prototype.send = function (data) {
          try {
            const message = JSON.parse(typeof data === "string" ? data : "null");
            if (message && message.type === "update") {
              const ids = (message.scene?.elements || []).map((el) => el.id);
              const canvasIds = (window.__boardsApi?.getSceneElements() || []).map((el) => el.id);
              if (ids.join() !== canvasIds.join()) {
                window.__probeStaleSends.push({
                  at: Date.now(),
                  ids,
                  canvasIds,
                  visibility: document.visibilityState,
                });
              }
            }
          } catch { /* not json */ }
          return send.call(this, data);
        };
      })();`,
    });
    await openEditor(tab1);

    /* ------------------------------------------------------ 1. menu entry */
    await tab1.tap(".tools-more");
    await tab1.waitFor(`!!document.querySelector(".tools-more-menu")`, { label: "tools menu open" });
    const menuRow = await tab1.evaluate(`(() => {
      const row = [...document.querySelectorAll(".tools-more-row")]
        .find((b) => b.querySelector(".tools-more-label")?.textContent === "ประวัติ");
      if (!row) return null;
      return {
        hint: row.querySelector(".tools-more-hint")?.textContent || "",
        svg: !!row.querySelector(".tools-more-icon svg"),
        circle: !!row.querySelector(".tools-more-icon svg circle"),
        expanded: document.querySelector(".tools-more")?.getAttribute("aria-expanded"),
      };
    })()`);
    check(
      "⋮ menu has ประวัติ with an inline clock icon",
      Boolean(menuRow?.svg && menuRow?.circle) && menuRow?.expanded === "true",
      JSON.stringify(menuRow),
    );

    /* the same entry must exist at desktop width, in Excalidraw's own ☰ menu */
    await tab1.key("Escape", "Escape", 27);
    await sleep(150);
    await tab1.click('[data-testid="main-menu-trigger"]');
    await tab1.waitFor(`!!document.querySelector('[data-testid="main-menu-history"]')`, { label: "☰ menu open on desktop" });
    const desktopMenu = await tab1.evaluate(`(() => {
      const item = document.querySelector('[data-testid="main-menu-history"]');
      return { text: item?.textContent.trim() || "", count: document.querySelectorAll(".dropdown-menu-item").length };
    })()`);
    check("1440: ☰ carries ประวัติ next to the default items", desktopMenu.text === "ประวัติ" && desktopMenu.count >= 8, JSON.stringify(desktopMenu));
    await tab1.screenshot(shot("desktop-menu.png"));
    await tab1.key("Escape", "Escape", 27);
    await sleep(150);
    await tab1.tap(".tools-more");
    await tab1.waitFor(`!!document.querySelector(".tools-more-menu")`, { label: "tools menu reopened" });

    /* --------------------------------------------------- 2. panel + list */
    await tab1.evaluate(`[...document.querySelectorAll(".tools-more-row")]
      .find((b) => b.querySelector(".tools-more-label")?.textContent === "ประวัติ").click()`);
    await tab1.waitFor(`document.querySelector(".history-sheet")?.classList.contains("open")`, { label: "history panel open" });
    await tab1.waitFor(`!!document.querySelector('.history-section[data-tier="changes"] .history-row')`, { label: "history rows loaded" });

    const listState = await tab1.evaluate(`(() => {
      const grab = (tier) => [...document.querySelectorAll('.history-section[data-tier="' + tier + '"] .history-row')]
        .map((row) => ({
          label: row.querySelector(".history-row-label")?.textContent || "",
          size: row.querySelector(".history-row-size")?.textContent || "",
          name: row.getAttribute("data-name"),
          bytes: Number(row.getAttribute("data-bytes")),
        }));
      return {
        title: document.querySelector(".history-title")?.textContent || "",
        titles: [...document.querySelectorAll(".history-section-title")].map((h) => h.textContent),
        daily: grab("daily"),
        changes: grab("changes"),
      };
    })()`);

    const dailyOk =
      listState.daily.length === 2 && listState.daily.every((row) => /^[0-9]{1,2} [\u0E01-\u0E4E.]+$/.test(row.label));
    const changesOk =
      listState.changes.length === 3 &&
      listState.changes.every((row) => /(\u0E27\u0E31\u0E19\u0E19\u0E35\u0E49|\u0E40\u0E21\u0E37\u0E48\u0E2D\u0E27\u0E32\u0E19|[0-9]{1,2} [\u0E01-\u0E4E.]+) [0-9]{2}:[0-9]{2}/.test(row.label));
    check("panel lists 2 daily + 3 change snapshots", dailyOk && changesOk, JSON.stringify({ daily: listState.daily, changes: listState.changes }));
    check(
      "snapshot rows carry Thai labels, sizes and newest-first order",
      listState.title === "ประวัติกระดาน" &&
        listState.titles.some((title) => title.startsWith("รายวัน")) &&
        listState.titles.some((title) => title.startsWith("ทุก 30 การบันทึก")) &&
        listState.changes[0]?.name === newestChangeName &&
        [...listState.daily, ...listState.changes].every((row) => row.bytes > 0 && /KB|ไบต์/.test(row.size)),
      JSON.stringify({ titles: listState.titles, first: listState.changes[0]?.name }),
    );
    await tab1.screenshot(shot("light-list.png"));

    /* ------------------------------------------------------ 3. focus trap */
    await sleep(150);
    const focusStart = await tab1.evaluate(`(() => ({
      inSheet: !!document.activeElement?.closest(".history-sheet"),
      label: document.activeElement?.getAttribute?.("aria-label") || "",
    }))()`);
    for (let i = 0; i < 12; i += 1) await tab1.tab();
    const focusEnd = await tab1.evaluate(`!!document.activeElement?.closest(".history-sheet")`);
    await tab1.key("Tab", "Tab", 9, 8); // shift+tab, back through the rows
    const focusBack = await tab1.evaluate(`!!document.activeElement?.closest(".history-sheet")`);
    check("focus starts on close and Tab stays inside the panel", focusStart.inSheet && focusStart.label === "ปิดประวัติ" && focusEnd && focusBack, JSON.stringify({ focusStart, focusEnd, focusBack }));

    /* -------------------------------------------------------- 4. preview */
    await tab1.tap(`.history-row[data-name="${newestChangeName}"]`);
    await tab1.waitFor(`!!document.querySelector(".history-preview-svg svg")`, { label: "preview svg" });
    const previewState = await tab1.evaluate(`(() => ({
      count: Number(document.querySelector(".history-preview-stage")?.getAttribute("data-count")),
      svg: !!document.querySelector(".history-preview-svg svg"),
      shapes: document.querySelector(".history-preview-svg svg")?.querySelectorAll("path, rect, ellipse, text, line, g").length || 0,
      restore: !!document.querySelector('[data-action="restore"]'),
      close: [...document.querySelectorAll(".history-preview .btn")].some((b) => b.textContent.trim() === "ปิด"),
    }))()`);
    check(
      "row click renders a read-only preview with the right element count",
      previewState.count === target.elements.length && previewState.svg && previewState.shapes > 0 && previewState.restore && previewState.close,
      JSON.stringify(previewState),
    );
    await tab1.screenshot(shot("light-preview.png"));

    /* -------------------------------------------------- 5. escape ladder */
    await tab1.key("Escape", "Escape", 27);
    const previewClosed = await tab1.evaluate(`!document.querySelector(".history-preview") && document.querySelector(".history-sheet")?.classList.contains("open")`);
    await tab1.key("Escape", "Escape", 27);
    const panelClosed = await tab1.evaluate(`!document.querySelector(".history-sheet")?.classList.contains("open")`);
    const focusReturned = await tab1.evaluate(`document.activeElement?.classList.contains("tools-more")`);
    check("Escape closes preview, then panel, and returns focus to ⋮", previewClosed && panelClosed && focusReturned, JSON.stringify({ previewClosed, panelClosed, focusReturned }));

    /* --------------------------------------- 6. second tab before restore */
    const { targetId } = await browserCdp.send("Target.createTarget", { url: "about:blank" });
    let tab2Target = null;
    for (let i = 0; i < 100 && !tab2Target; i += 1) {
      const list = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
      tab2Target = list.find((target) => target.id === targetId && target.type === "page");
      if (!tab2Target) await sleep(100);
    }
    if (!tab2Target) throw new Error("second tab did not appear");
    const tab2 = await connect(tab2Target.webSocketDebuggerUrl);
    // Record every socket update the tab receives, so delivery is measured before any paint.
    await tab2.send("Page.addScriptToEvaluateOnNewDocument", {
      source: `(() => {
        window.__probeUpdates = [];
        const Native = window.WebSocket;
        function Wrapped(url, protocols) {
          const socket = protocols === undefined ? new Native(url) : new Native(url, protocols);
          socket.addEventListener("message", (event) => {
            try {
              const data = JSON.parse(event.data);
              if (data && data.type === "welcome") window.__probeMe = data.you || null;
              if (data && data.type === "update") {
                window.__probeUpdates.push({
                  at: Date.now(),
                  from: data.from || null,
                  restore: Boolean(data.restore),
                  ids: (data.scene?.elements || []).map((el) => el.id).sort(),
                });
              }
            } catch { /* not our message */ }
          });
          return socket;
        }
        Wrapped.prototype = Native.prototype;
        ["CONNECTING", "OPEN", "CLOSING", "CLOSED"].forEach((key) => { Wrapped[key] = Native[key]; });
        window.WebSocket = Wrapped;
      })();`,
    });
    await tab2.navigate(`${BASE}/b/${boardId}`);
    await tab2.waitFor(`!!window.__boardsApi && !document.body.textContent.includes("กำลังโหลดกระดาน")`, { label: "second tab ready", timeout: 20000 });
    const tab2Before = await tab2.evaluate(`window.__boardsApi.getSceneElements().map((el) => el.id).sort()`);
    const preRestore = (await api(BASE, `/api/boards/${boardId}`)).body;
    check("second tab holds the pre-restore board", JSON.stringify(tab2Before) === JSON.stringify(idsOf(preRestore).sort()), JSON.stringify(tab2Before));
    await tab2.evaluate(`window.__probeUpdates = []`);

    /* --------------------------------------------------------- 7. restore */
    await tab1.tap(".tools-more");
    await tab1.waitFor(`!!document.querySelector(".tools-more-menu")`, { label: "tools menu open again" });
    await tab1.evaluate(`[...document.querySelectorAll(".tools-more-row")]
      .find((b) => b.querySelector(".tools-more-label")?.textContent === "ประวัติ").click()`);
    await tab1.waitFor(`document.querySelector(".history-sheet")?.classList.contains("open")`, { label: "history panel reopened" });
    await tab1.tap(`.history-row[data-name="${newestChangeName}"]`);
    await tab1.waitFor(`!!document.querySelector('[data-action="restore"]:not([disabled])')`, { label: "restore button enabled" });
    await tab1.tap('[data-action="restore"]');
    const confirmText = await (async () => {
      await tab1.waitFor(`!!document.querySelector(".history-confirm")`, { label: "confirm box" });
      return tab1.evaluate(`document.querySelector(".history-confirm p")?.textContent || ""`);
    })();
    check(
      "restore asks for confirmation with the undo hint",
      confirmText.includes("แทนที่กระดานด้วยฉบับนี้?") && confirmText.includes("ฉบับปัจจุบันจะถูกเก็บไว้ในประวัติ"),
      confirmText,
    );
    const restoreRequestedAt = Date.now();
    await tab1.tap('[data-action="restore-confirm"]');

    const toastOk = await tab1
      .waitFor(`(document.querySelector(".toast")?.textContent || "").includes("กู้คืนแล้ว")`, { label: "restore toast", timeout: 5000 })
      .then(() => true)
      .catch(() => false);
    await tab1.screenshot(shot("light-restored.png"));

    const canvasAfter = await tab1.evaluate(`window.__boardsApi.getSceneElements().map((el) => el.id).sort()`);
    const serverAfter = (await api(BASE, `/api/boards/${boardId}`)).body;
    check(
      "restore repaints the canvas and the server scene",
      toastOk && JSON.stringify(canvasAfter) === JSON.stringify(idsOf(target).sort()) && JSON.stringify(idsOf(serverAfter).sort()) === JSON.stringify(idsOf(target).sort()),
      JSON.stringify({ toastOk, canvasAfter, server: idsOf(serverAfter) }),
    );

    let received = null;
    const targetIdsJson = JSON.stringify(idsOf(target).sort());
    const broadcastDeadline = Date.now() + 3000;
    while (Date.now() < broadcastDeadline && !received) {
      received = await tab2.evaluate(`window.__probeUpdates.find((entry) => entry.restore) || null`);
      if (!received) await sleep(40);
    }
    const broadcastMs = received ? received.at - restoreRequestedAt : -1;
    check(
      "second tab on the same board receives the restored scene within 3s",
      Boolean(received) && JSON.stringify(received.ids) === targetIdsJson && broadcastMs >= 0 && broadcastMs <= 3000,
      JSON.stringify({ broadcastMs, received }),
    );
    await tab2.send("Page.bringToFront");
    const applied = await tab2
      .waitFor(`JSON.stringify(window.__boardsApi.getSceneElements().map((el) => el.id).sort()) === ${JSON.stringify(targetIdsJson)}`, {
        label: "second tab applies the restored scene",
        timeout: 5000,
        interval: 60,
      })
      .then(() => true)
      .catch(() => false);
    const tab2Diag = await tab2.evaluate(`(() => {
      const state = window.__boardsApi.getAppState();
      return {
        ids: window.__boardsApi.getSceneElements().map((el) => el.id),
        busy: Boolean(state.draggingElement || state.newElement || state.editingElement),
        updates: window.__probeUpdates,
        me: window.__probeMe,
        visibility: document.visibilityState,
      };
    })()`);
    const tab1Sends = await tab1.evaluate(`window.__probeStaleSends || []`);
    const tab2AfterIds = tab2Diag.ids;
    check(
      "second tab draws the restored elements",
      applied,
      JSON.stringify({ applied, tab2AfterIds, tab2Diag, staleSavesFromFirstTab: tab1Sends, tab1Log: tab1.consoleLog.slice(-8) }),
    );
    await tab1.send("Page.bringToFront");

    await tab1.waitFor(`document.querySelectorAll('.history-section[data-tier="changes"] .history-row').length === 4`, {
      label: "list refreshed with the pre-restore snapshot",
      timeout: 5000,
    });
    const afterList = await tab1.evaluate(`(() => ({
      changes: [...document.querySelectorAll('.history-section[data-tier="changes"] .history-row')].map((row) => row.getAttribute("data-name")),
      daily: document.querySelectorAll('.history-section[data-tier="daily"] .history-row').length,
    }))()`);
    const historyNow = (await api(BASE, `/api/boards/${boardId}/history`)).body;
    const newestEntry = historyNow.changes[0];
    const newestScene = await (await fetch(`${BASE}/api/boards/${boardId}/history/changes/${encodeURIComponent(newestEntry.name)}`)).json();
    check(
      "list grows by one change snapshot holding the pre-restore content",
      afterList.changes.length === 4 &&
        afterList.daily === 2 &&
        afterList.changes.length === historyNow.changes.length &&
        afterList.changes[0] === newestEntry.name &&
        JSON.stringify(idsOf(newestScene).sort()) === JSON.stringify(idsOf(preRestore).sort()),
      JSON.stringify({ rows: afterList.changes.length, newest: newestEntry.name, kept: idsOf(newestScene) }),
    );

    /* --------------------------------------------------- 8. phone layout */
    // The extra-tools button is hidden on phones by design (the tools row is
    // Excalidraw's own), so the sheet is measured after shrinking the window
    // under an already-open panel — it must turn into a full-screen sheet.
    await tab1.viewport(393, 852, true);
    await sleep(350);
    const toolbarFit = await tab1.evaluate(`(() => {
      /* the phone row is docked to the bottom edge; what matters is that it is
         one row inside the screen, not that its inner scroller has slack */
      const rows = [...document.querySelectorAll(".App-toolbar")].filter((el) => el.getBoundingClientRect().width > 0);
      const row = rows[0] ?? null;
      if (!row) return null;
      const box = row.getBoundingClientRect();
      return {
        rows: rows.length,
        inside: box.left >= 0 && box.right <= document.documentElement.clientWidth + 1,
        docked: box.bottom >= window.innerHeight - 90,
        extras: !!document.querySelector(".tools-more")?.offsetParent,
      };
    })()`);
    const sheetStillOpen = await tab1.evaluate(`document.querySelector(".history-sheet")?.classList.contains("open")`);
    check("the panel survives the shrink to 393px", sheetStillOpen === true);
    const phone = await tab1.evaluate(`(() => {
      const sheet = document.querySelector(".history-sheet");
      const rect = sheet.getBoundingClientRect();
      const rows = [...document.querySelectorAll(".history-row")].map((row) => row.getBoundingClientRect().right);
      return {
        docScroll: document.documentElement.scrollWidth,
        inner: window.innerWidth,
        sheet: { left: rect.left, right: rect.right, width: rect.width, height: rect.height },
        sheetScroll: sheet.scrollWidth,
        sheetClient: sheet.clientWidth,
        widestRow: Math.max(...rows, 0),
      };
    })()`);
    check(
      "393x852: sheet is full-screen with no horizontal overflow",
      phone.docScroll <= phone.inner + 1 &&
        phone.sheetScroll <= phone.sheetClient + 1 &&
        phone.sheet.width === 393 &&
        phone.sheet.height === 852 &&
        phone.widestRow <= phone.inner + 0.5 &&
        Boolean(toolbarFit && toolbarFit.rows === 1 && toolbarFit.inside && toolbarFit.docked),
      JSON.stringify({ phone, toolbarFit }),
    );
    await tab1.screenshot(shot("mobile-list.png"));
    await tab1.tap(`.history-row[data-name="${historyNow.changes[2]?.name}"]`);
    await tab1.waitFor(`!!document.querySelector(".history-preview-svg svg")`, { label: "phone preview" });
    const phonePreview = await tab1.evaluate(`(() => {
      const stage = document.querySelector(".history-preview-stage").getBoundingClientRect();
      return { left: stage.left, right: stage.right, docScroll: document.documentElement.scrollWidth, inner: window.innerWidth };
    })()`);
    check("393x852: preview fits the sheet", phonePreview.docScroll <= phonePreview.inner + 1 && phonePreview.left >= 0 && phonePreview.right <= phonePreview.inner + 0.5, JSON.stringify(phonePreview));
    await tab1.screenshot(shot("mobile-preview.png"));

    /* ----------------------- 8b. phone: fresh load, the ☰ entry, sheet on top */
    // A phone never shows the ⋮ row, so this is a page loaded at 393x852 from the
    // start and opened only with real mouse input: the ☰ menu is the way in and
    // the sheet must paint over the editor chrome instead of under it.
    const { targetId: phoneTargetId } = await browserCdp.send("Target.createTarget", { url: "about:blank" });
    let phoneTarget = null;
    for (let i = 0; i < 100 && !phoneTarget; i += 1) {
      const list = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
      phoneTarget = list.find((target) => target.id === phoneTargetId && target.type === "page");
      if (!phoneTarget) await sleep(100);
    }
    if (!phoneTarget) throw new Error("phone tab did not appear");
    const phoneTab = await connect(phoneTarget.webSocketDebuggerUrl);
    await phoneTab.viewport(393, 852, true);
    await phoneTab.navigate(`${BASE}/b/${boardId}`);
    await phoneTab.waitFor(`!!window.__boardsApi && !document.body.textContent.includes("กำลังโหลดกระดาน")`, {
      label: "phone editor ready",
      timeout: 20000,
    });
    await sleep(400);
    const phoneStart = await phoneTab.evaluate(`(() => {
      const trigger = document.querySelector('[data-testid="main-menu-trigger"]');
      const extra = document.querySelector(".tools-more");
      return {
        inner: window.innerWidth,
        trigger: !!trigger && !!trigger.offsetParent,
        extras: !!extra && !!extra.offsetParent,
      };
    })()`);
    check("393x852: the ☰ trigger exists and ⋮ stays hidden", phoneStart.inner === 393 && phoneStart.trigger && !phoneStart.extras, JSON.stringify(phoneStart));

    await phoneTab.click('[data-testid="main-menu-trigger"]');
    await phoneTab.waitFor(`!!document.querySelector('[data-testid="main-menu-history"]')`, { label: "☰ menu open" });
    const phoneMenu = await phoneTab.evaluate(`(() => {
      const item = document.querySelector('[data-testid="main-menu-history"]');
      const labels = [...document.querySelectorAll(".dropdown-menu-item")].map((el) => el.textContent.trim());
      const rect = item.getBoundingClientRect();
      return { text: item.textContent.trim(), icon: !!item.querySelector("svg"), count: labels.length, labels, rect: { x: rect.x, y: rect.y, w: rect.width, h: rect.height } };
    })()`);
    check(
      "393x852: ☰ lists ประวัติ plus the default items",
      phoneMenu.text === "ประวัติ" && phoneMenu.icon && phoneMenu.count >= 8,
      JSON.stringify(phoneMenu),
    );
    await phoneTab.screenshot(shot("mobile-menu.png"));

    await phoneTab.click('[data-testid="main-menu-history"]');
    await phoneTab.waitFor(`document.querySelector(".history-sheet")?.classList.contains("open")`, { label: "sheet open from ☰" });
    await sleep(260); // the slide-in has to finish before hit testing
    const stack = await phoneTab.evaluate(`(() => {
      const sheet = document.querySelector(".history-sheet");
      const title = document.querySelector(".history-title");
      const close = document.querySelector('[aria-label="ปิดประวัติ"]');
      const spot = (el) => {
        const r = el.getBoundingClientRect();
        const x = r.left + r.width / 2;
        const y = r.top + r.height / 2;
        const top = document.elementFromPoint(x, y);
        return {
          x: Math.round(x),
          y: Math.round(y),
          tag: top ? top.tagName.toLowerCase() : null,
          own: !!top && (top === el || el.contains(top)),
          inSheet: !!top && sheet.contains(top),
          text: top ? (top.getAttribute("aria-label") || top.textContent.trim()).slice(0, 24) : null,
        };
      };
      const cr = close.getBoundingClientRect();
      const head = document.querySelector(".history-head").getBoundingClientRect();
      return {
        title: spot(title),
        close: spot(close),
        closeBox: { w: Math.round(cr.width), h: Math.round(cr.height) },
        head: { top: Math.round(head.top), height: Math.round(head.height) },
        z: Number(getComputedStyle(sheet).zIndex),
        chromeTop: Number(getComputedStyle(document.querySelector(".top-actions")).zIndex),
      };
    })()`);
    check(
      "393x852: sheet paints over the editor chrome, title reads as itself",
      stack.title.own && stack.title.inSheet && stack.z > stack.chromeTop,
      JSON.stringify({ title: stack.title, z: stack.z, chromeTop: stack.chromeTop }),
    );
    check(
      "393x852: close button is 40px and is the topmost hit target",
      stack.close.own && stack.close.inSheet && stack.closeBox.w >= 40 && stack.closeBox.h >= 40,
      JSON.stringify({ close: stack.close, box: stack.closeBox }),
    );
    await phoneTab.screenshot(shot("mobile-list.png"));

    await phoneTab.click('[aria-label="ปิดประวัติ"]');
    await phoneTab.waitFor(`!document.querySelector(".history-sheet")?.classList.contains("open")`, { label: "sheet closed by X" });
    check("393x852: the X closes the sheet", true, JSON.stringify({ closedByX: true }));

    await phoneTab.click('[data-testid="main-menu-trigger"]');
    await phoneTab.waitFor(`!!document.querySelector('[data-testid="main-menu-history"]')`, { label: "☰ menu open again" });
    await phoneTab.click('[data-testid="main-menu-history"]');
    await phoneTab.waitFor(`document.querySelector(".history-sheet")?.classList.contains("open")`, { label: "sheet reopened from ☰" });
    await sleep(260);
    const oldestChange = historyNow.changes[historyNow.changes.length - 1];
    await phoneTab.click(`.history-row[data-name="${oldestChange.name}"]`);
    await phoneTab.waitFor(`!!document.querySelector(".history-preview-svg svg")`, { label: "phone preview" });
    const phoneSheetPreview = await phoneTab.evaluate(`(() => {
      const sheet = document.querySelector(".history-sheet").getBoundingClientRect();
      const stage = document.querySelector(".history-preview-stage").getBoundingClientRect();
      return { count: document.querySelector(".history-preview-stage").dataset.count, sheet: { w: sheet.width, h: sheet.height }, stage: { left: stage.left, right: stage.right }, docScroll: document.documentElement.scrollWidth, inner: window.innerWidth };
    })()`);
    check(
      "393x852: phone-opened preview fits the sheet",
      phoneSheetPreview.count === String(idsOf(versions[0].scene).length) && phoneSheetPreview.docScroll <= phoneSheetPreview.inner + 1 && phoneSheetPreview.stage.left >= 0 && phoneSheetPreview.stage.right <= phoneSheetPreview.inner + 0.5,
      JSON.stringify(phoneSheetPreview),
    );
    await phoneTab.screenshot(shot("mobile-preview.png"));

    await phoneTab.click('[data-action="restore"]');
    await phoneTab.waitFor(`!!document.querySelector('[data-action="restore-confirm"]')`, { label: "phone confirm box" });
    await phoneTab.click('[data-action="restore-confirm"]');
    await phoneTab.waitFor(`document.querySelector(".toast")?.textContent.includes("กู้คืนแล้ว")`, { label: "phone toast", timeout: 8000 });
    const phoneIds = await phoneTab.evaluate(`window.__boardsApi.getSceneElements().map((el) => el.id).sort()`);
    const phoneServer = idsOf((await api(BASE, `/api/boards/${boardId}`)).body).sort();
    const phoneWant = idsOf(versions[0].scene).sort();
    check(
      "393x852: restore repaints the canvas and the server scene",
      JSON.stringify(phoneIds) === JSON.stringify(phoneWant) && JSON.stringify(phoneServer) === JSON.stringify(phoneWant),
      JSON.stringify({ phoneIds, phoneServer, want: phoneWant }),
    );
    await phoneTab.screenshot(shot("mobile-restored.png"));

    /* ---------------------------------------------------- 9. dark theme */
    await tab1.key("Escape", "Escape", 27);
    await tab1.key("Escape", "Escape", 27);
    await tab1.viewport(1440, 900);
    await openEditor(tab1);
    // The board remembers the theme it was last saved in, so flip it the way a
    // person would instead of poking localStorage.
    await tab1.tap(".theme-toggle");
    await tab1.waitFor(`document.documentElement.dataset.theme === "dark"`, { label: "dark theme applied", timeout: 5000 });
    const darkApplied = await tab1.evaluate(`document.documentElement.dataset.theme`);
    await tab1.tap(".tools-more");
    await tab1.waitFor(`!!document.querySelector(".tools-more-menu")`, { label: "tools menu open in dark" });
    await tab1.evaluate(`[...document.querySelectorAll(".tools-more-row")]
      .find((b) => b.querySelector(".tools-more-label")?.textContent === "ประวัติ").click()`);
    await tab1.waitFor(`document.querySelector(".history-sheet")?.classList.contains("open")`, { label: "panel open in dark" });
    const darkSurface = await tab1.evaluate(`(() => {
      const sheet = getComputedStyle(document.querySelector(".history-sheet"));
      return { theme: document.documentElement.dataset.theme, bg: sheet.backgroundImage.slice(0, 60), color: sheet.color };
    })()`);
    check("dark theme paints the panel with the dark glass surface", darkApplied === "dark" && darkSurface.theme === "dark" && /rgba\(40, 42, 56/.test(darkSurface.bg), JSON.stringify(darkSurface));
    await tab1.screenshot(shot("dark-list.png"));
    await tab1.tap(`.history-row[data-name="${historyNow.changes[1]?.name}"]`);
    await tab1.waitFor(`!!document.querySelector(".history-preview-svg svg")`, { label: "dark preview" });
    await tab1.screenshot(shot("dark-preview.png"));

    const errors = [...new Set([...tab1.consoleErrors, ...tab2.consoleErrors, ...phoneTab.consoleErrors])].filter((text) => !/favicon/i.test(String(text)));
    check("no console errors while the panel ran", errors.length === 0, errors.slice(0, 3).join(" | "));
  } finally {
    await cleanup();
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
  console.log(`screenshots: ${SHOTS}`);
  if (failed.length) {
    for (const failure of failed) console.log(`FAIL ${failure.name} — ${failure.detail}`);
    process.exit(1);
  }
})().catch(async (error) => {
  console.error(`\nprobe failed: ${error.message}`);
  await cleanup();
  process.exit(1);
});
