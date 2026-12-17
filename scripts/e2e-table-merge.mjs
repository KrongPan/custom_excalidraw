#!/usr/bin/env node
/**
 * End-to-end checks for table merge/split in a real headless Chrome.
 *
 * Boots the app on a throwaway DATA_DIR and drives the canvas the way a user
 * does: click cells, shift-click a block, press รวมช่อง / แยกช่อง, drag a
 * border, click the +/− pills, reload, and watch a second tab.
 *
 * Usage: node scripts/e2e-table-merge.mjs
 * Screenshots: $SHOTS (default /tmp/table-merge-e2e).
 * Exits non-zero when any check fails.
 */
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import WebSocket from "../app/node_modules/ws/index.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const SHOTS = process.env.SHOTS || "/tmp/table-merge-e2e";
const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const BOARD = "e2e-table-merge";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];

function check(name, ok, detail = "") {
  results.push({ name, ok: Boolean(ok), detail: String(detail || "") });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
  return Boolean(ok);
}

function freePort() {
  return new Promise((resolve) => {
    const server = net.createServer();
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
    this.errors = [];
    ws.on("message", (raw) => {
      const message = JSON.parse(raw.toString());
      if (message.id) {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        if (message.error) pending.reject(new Error(message.error.message));
        else pending.resolve(message.result || {});
        return;
      }
      if (message.method === "Runtime.exceptionThrown") {
        this.errors.push(message.params?.exceptionDetails?.exception?.description || message.params?.exceptionDetails?.text);
      }
      if (message.method === "Runtime.consoleAPICalled" && message.params?.type === "error") {
        this.errors.push((message.params.args || []).map((a) => a.value ?? a.description).join(" "));
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression, awaitPromise = false) {
    const result = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise, userGesture: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result?.value;
  }
  async waitFor(expression, { timeout = 12000, label = expression } = {}) {
    const end = Date.now() + timeout;
    let last;
    while (Date.now() < end) {
      try { if (await this.eval(expression, true)) return true; } catch (error) { last = error.message; }
      await sleep(100);
    }
    throw new Error(`timeout: ${label}${last ? ` (${last})` : ""}`);
  }
  async mouse(type, x, y, extra = {}) {
    await this.send("Input.dispatchMouseEvent", {
      type, x, y, button: type === "mouseMoved" ? "none" : "left",
      buttons: type === "mouseMoved" ? 0 : type === "mouseReleased" ? 0 : 1,
      clickCount: type === "mouseMoved" ? 0 : 1, ...extra,
    });
  }
  async move(x, y) {
    await this.send("Page.bringToFront");
    await this.waitFor(`document.visibilityState === "visible"`, { timeout: 3000, label: "tab visible before hover" });
    await this.mouse("mouseMoved", x, y);
  }
  async click(x, y, modifiers = 0) {
    await this.mouse("mouseMoved", x, y, { modifiers });
    await this.mouse("mousePressed", x, y, { modifiers });
    await this.mouse("mouseReleased", x, y, { modifiers });
  }
  async dblclick(x, y) {
    for (const count of [1, 2]) {
      await this.mouse("mousePressed", x, y, { clickCount: count });
      await this.mouse("mouseReleased", x, y, { clickCount: count });
      await sleep(30);
    }
  }
  async drag(x1, y1, x2, y2) {
    await this.mouse("mouseMoved", x1, y1);
    await this.mouse("mousePressed", x1, y1);
    for (let i = 1; i <= 8; i += 1) {
      await this.mouse("mouseMoved", x1 + ((x2 - x1) * i) / 8, y1 + ((y2 - y1) * i) / 8);
      await sleep(25);
    }
    await this.mouse("mouseReleased", x2, y2);
  }
  async type(text) { await this.send("Input.insertText", { text }); }
  async key(key, code, vk, modifiers = 0) {
    const base = { key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers };
    await this.send("Input.dispatchKeyEvent", { type: "keyDown", ...base });
    await this.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
  }
  async shot(file) {
    const { data } = await this.send("Page.captureScreenshot", { format: "png" });
    await writeFile(path.join(SHOTS, file), Buffer.from(data, "base64"));
  }
}

/* Live grid model as the scene sees it: every cell, its span, its text. */
const DUMP = `(() => {
  const api = window.__boardsApi;
  const all = api.getSceneElementsIncludingDeleted();
  const sample = all.find((el) => !el.isDeleted && el.customData?.grid && el.customData?.frame !== true && el.type === "rectangle");
  if (!sample) return null;
  const grid = sample.customData.grid;
  const cells = all.filter((el) => el.customData?.grid === grid && el.type === "rectangle" && el.customData?.frame !== true);
  const live = cells.filter((el) => !el.isDeleted);
  const texts = all.filter((el) => el.type === "text" && el.containerId);
  const of = (el) => {
    const text = texts.find((t) => t.containerId === el.id);
    return {
      id: el.id, v: el.version, r: el.customData.r | 0, c: el.customData.c | 0,
      rs: el.customData.rowSpan || 1, cs: el.customData.colSpan || 1,
      x: Math.round(el.x * 100) / 100, y: Math.round(el.y * 100) / 100,
      w: Math.round(el.width * 100) / 100, h: Math.round(el.height * 100) / 100,
      cw: el.customData.cw, rh: el.customData.rh,
      rowSizes: el.customData.rowSizes, colSizes: el.customData.colSizes,
      text: text?.text ?? null,
      tx: text ? Math.round(text.x * 10) / 10 : null,
      ty: text ? Math.round(text.y * 10) / 10 : null,
      tw: text ? Math.round(text.width * 10) / 10 : null,
      th: text ? Math.round(text.height * 10) / 10 : null,
      textDeleted: text ? Boolean(text.isDeleted) : null,
    };
  };
  return {
    grid,
    live: live.map(of).sort((a, b) => a.r - b.r || a.c - b.c),
    dead: cells.filter((el) => el.isDeleted).map(of),
    textCount: (el) => 0,
    bounds: live.length ? {
      left: Math.min(...live.map((el) => el.x)),
      top: Math.min(...live.map((el) => el.y)),
      right: Math.max(...live.map((el) => el.x + el.width)),
      bottom: Math.max(...live.map((el) => el.y + el.height)),
    } : null,
    note: document.querySelector(".panel .note")?.textContent.trim() ?? null,
    hint: document.querySelector(".cell-edits .hint")?.textContent.trim() ?? null,
    panel: Boolean(document.querySelector(".panel.open .cell-edits")),
    mergeDisabled: document.querySelector(".cell-edits .btn.grow")?.disabled ?? null,
    splitDisabled: document.querySelectorAll(".cell-edits .btn.grow")[1]?.disabled ?? null,
  };
})()`;

function overlaps(a, b) {
  return a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5;
}

/** The block actually tiles its bounds: no hole, no overlap, one text per cell. */
function tilingProblems(dump) {
  const problems = [];
  if (!dump?.live?.length) return ["no live cells"];
  const slots = new Map();
  for (const cell of dump.live) {
    const key = `${cell.r}:${cell.c}`;
    if (slots.has(key)) problems.push(`duplicate slot ${key}`);
    slots.set(key, cell);
    if (!(cell.w > 0 && cell.h > 0)) problems.push(`cell ${key} has size ${cell.w}x${cell.h}`);
  }
  for (let i = 0; i < dump.live.length; i += 1) {
    for (let j = i + 1; j < dump.live.length; j += 1) {
      if (overlaps(dump.live[i], dump.live[j])) {
        problems.push(`overlap r${dump.live[i].r}c${dump.live[i].c} / r${dump.live[j].r}c${dump.live[j].c}`);
      }
    }
  }
  const area = dump.live.reduce((sum, cell) => sum + cell.w * cell.h, 0);
  const box = dump.bounds;
  const total = (box.right - box.left) * (box.bottom - box.top);
  if (Math.abs(area - total) > 2) problems.push(`area ${Math.round(area)} != bounds ${Math.round(total)} (hole or double cover)`);
  return problems;
}

const cellsLine = (dump) => (dump?.live || []).map((c) => `${c.r}:${c.c}+${c.rs}x${c.cs}${c.text ? "=" + c.text.replace(/\s+/g, "_") : ""}${c.id ? "" : ""}`).join(" ") + `  [ids ${(dump?.live || []).map((c) => c.id).join(",")}]`;

function cellsWithText(dump, value) {
  return dump.live.filter((cell) => cell.text === value);
}

async function main() {
  await mkdir(SHOTS, { recursive: true });
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "table-merge-e2e-data-"));
  const port = await freePort();
  const DEBUG = !!process.env.DEBUG;
  const BASE = `http://127.0.0.1:${port}`;
  const server = spawn(process.execPath, ["app/server.mjs"], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), DATA_DIR: dataDir },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stderr.on("data", (data) => process.stderr.write(`[server] ${data}`));
  const debugPort = await freePort();
  const profile = await mkdtemp(path.join(os.tmpdir(), "table-merge-e2e-chrome-"));
  const chrome = spawn(CHROME, ["--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--hide-scrollbars", `--remote-debugging-port=${debugPort}`, `--user-data-dir=${profile}`, "--window-size=1440,900", "about:blank"], { stdio: "ignore" });
  let cdp;
  let peer;
  try {
    for (let i = 0; i < 120; i += 1) {
      try { if ((await fetch(`${BASE}/api/health`)).ok) break; } catch { /* booting */ }
      await sleep(100);
    }
    let targets;
    for (let i = 0; i < 120; i += 1) {
      try {
        const response = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
        targets = await response.json();
        if (targets.length) break;
      } catch { /* booting */ }
      await sleep(100);
    }
    const page = targets.find((target) => target.type === "page");
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    cdp = new CDP(ws);
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Page.bringToFront");
    const fetchJson = async (url, init) => {
      const response = await fetch(url, init);
      return response.ok ? response.json().catch(() => null) : null;
    };
    await fetch(`${BASE}/api/boards/${BOARD}`, { method: "DELETE" });
    await fetch(`${BASE}/api/boards`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: BOARD }) });
    await cdp.send("Page.navigate", { url: `${BASE}/b/${BOARD}` });
    await cdp.waitFor(`!!window.__boardsApi && !!document.querySelector(".tools-more") && !document.body.textContent.includes("กำลังโหลดกระดาน")`, { label: "editor" });

    const dump = () => cdp.eval(DUMP);
    const dbg = async (label) => {
      if (!process.env.GDEBUG) return;
      const d = await dump();
      if (DEBUG) console.log("GDBG", label, JSON.stringify({
        live: d.live.map((c) => `${c.r}:${c.c}+${c.rs}x${c.cs}@${Math.round(c.x)},${Math.round(c.y)} ${Math.round(c.w)}x${Math.round(c.h)}${c.text ? "=" + c.text : ""}`),
        dead: d.dead.length,
        errs: cdp.errors.length,
        tail: cdp.errors.slice(-3),
      }));
    };
    const trace = async (label) => {
      if (!process.env.TRACE) return;
      const d = await dump();
      const dup = new Map();
      for (const c of d.live) dup.set(`${c.r}:${c.c}`, (dup.get(`${c.r}:${c.c}`) || []).concat(c.v));
      console.log("TRACE", label, "live", d.live.length, "dead", d.dead.length, JSON.stringify([...dup].filter(([, v]) => v.length > 1)));
    };
    const ensurePanel = async () => {
      if (await cdp.eval(`!!document.querySelector(".panel.open .cell-edits")`)) return;
      const cell = (await dump()).live.find((c) => c.rs === 1 && c.cs === 1);
      const point = await pointOf(cell.r, cell.c);
      await cdp.click(point.x, point.y);
      await sleep(250);
      if (!(await cdp.eval(`!!document.querySelector(".panel.open .cell-edits")`))) {
        await cdp.eval(`document.querySelector(".tools-more").click()`);
        await cdp.waitFor(`!!document.querySelector(".tools-more-menu")`);
        await cdp.eval(`[...document.querySelectorAll(".tools-more-row")].find((b) => b.querySelector(".tools-more-label")?.textContent === "สร้างตาราง").click()`);
        await cdp.waitFor(`document.querySelector(".panel")?.classList.contains("open")`);
        await sleep(200);
      }
    };
    const pointOf = async (r, c) => {
      const point = await cdp.eval(`(() => {
        const api = window.__boardsApi; const s = api.getAppState(); const zoom = s.zoom?.value || 1;
        const host = document.querySelector(".canvas").getBoundingClientRect();
        const el = api.getSceneElements().find((e) => e.customData?.grid && e.customData?.frame !== true && e.type === "rectangle" && (e.customData.r | 0) === ${r} && (e.customData.c | 0) === ${c});
        if (!el) return null;
        return { x: host.left + (el.x + el.width / 2 + (s.scrollX || 0)) * zoom, y: host.top + (el.y + el.height / 2 + (s.scrollY || 0)) * zoom, left: el.x, top: el.y, w: el.width, h: el.height };
      })()`);
      if (!point) throw new Error(`no cell ${r}:${c}`);
      return point;
    };
    const selectedSlots = async () => cdp.eval(`(() => {
      const api = window.__boardsApi; const s = api.getAppState();
      const ids = Object.keys(s.selectedElementIds || {}).filter((k) => s.selectedElementIds[k]);
      return ids.map((id) => api.getSceneElements().find((e) => e.id === id))
        .filter((e) => e && e.customData && e.customData.grid && e.type === "rectangle")
        .map((e) => (e.customData.r | 0) + ":" + (e.customData.c | 0));
    })()`);
    // The cells are one Excalidraw group, so the first click on one of them
    // selects the whole group and the second enters it and lands on the cell.
    // That is the editor's own rule; the helpers repeat the click instead of
    // pretending the first one was enough.
    const clickCell = async (r, c, shift = false) => {
      const p = await pointOf(r, c);
      await cdp.click(p.x, p.y, shift ? 8 : 0);
      await sleep(300);
      return selectedSlots();
    };
    const pick = async (r, c) => {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        await cdp.key("Escape");
        await sleep(120);
        if ((await selectedSlots()).length) {
          await cdp.eval(`window.__boardsApi.updateScene({ appState: { selectedElementIds: {} } })`);
          await sleep(120);
        }
        let sel = await clickCell(r, c);
        if (!(sel.length === 1 && sel[0] === `${r}:${c}`)) sel = await clickCell(r, c);
        if (sel.length === 1 && sel[0] === `${r}:${c}`) return;
      }
      throw new Error(`clicking cell ${r}:${c} did not select just that cell (selected ${(await selectedSlots()).join(" ")})`);
    };
    const addPick = async (r, c) => {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const before = await selectedSlots();
        let sel = await clickCell(r, c, true);
        if (!(sel.includes(`${r}:${c}`) && sel.length > before.length)) sel = await clickCell(r, c, true);
        if (sel.includes(`${r}:${c}`) && sel.length > before.length) return;
      }
      throw new Error(`shift-clicking cell ${r}:${c} did not add it (selected ${(await selectedSlots()).join(" ")})`);
    };
    const merge = async () => {
      await cdp.eval(`document.querySelector(".cell-edits .btn.grow").click()`);
      await sleep(800);
    };
    const split = async () => {
      await cdp.eval(`(() => { const b = [...document.querySelectorAll(".cell-edits .btn.grow")].find((x) => /แยก/.test(x.textContent)); if (b) b.click(); })()`);
      await sleep(800);
    };
    // The pill is one element that is re-targeted every frame from the pointer
    // position; moving the mouse onto it can slide the hovered line, so the
    // click is issued on the pill the hover just targeted (a real click at the
    // pill's own centre is still checked with elementFromPoint).
    const pillClick = async (selector, axis, at, waitLabel, outside = false) => {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const info = await cdp.eval(`(() => {
          const api = window.__boardsApi; const s = api.getAppState(); const zoom = s.zoom?.value || 1;
          const host = document.querySelector(".canvas").getBoundingClientRect();
          const cells = api.getSceneElements().filter((e) => e.customData?.grid && e.customData?.frame !== true && e.type === "rectangle");
          const xs = [...new Set(cells.flatMap((e) => [e.x, e.x + e.width]))].sort((a, b) => a - b);
          const ys = [...new Set(cells.flatMap((e) => [e.y, e.y + e.height]))].sort((a, b) => a - b);
          const left = xs[0], right = xs[xs.length - 1], top = ys[0], bottom = ys[ys.length - 1];
          const sx = (x) => host.left + (x + (s.scrollX || 0)) * zoom;
          const sy = (y) => host.top + (y + (s.scrollY || 0)) * zoom;
          if (${outside}) {
            // the minus pill sits on a border seen from OUTSIDE the table: a
            // pointer inside a cell never shows it
            if (${JSON.stringify(axis)} === "row") {
              const mid = ((ys[${at}] ?? top) + (ys[${at} + 1] ?? bottom)) / 2;
              return { x: sx(left) - 10, y: sy(mid) };
            }
            const mid = ((xs[${at}] ?? left) + (xs[${at} + 1] ?? right)) / 2;
            return { x: sx(mid), y: sy(top) - 10 };
          }
          if (${JSON.stringify(axis)} === "row") return { x: sx(left + 24), y: sy(ys[${at}] ?? bottom) };
          return { x: sx(xs[${at}] ?? right), y: sy(top + 24) };
        })()`);
        await cdp.move(info.x, info.y);
        await cdp.waitFor(`(() => { const b = document.querySelector("${selector}"); return !!b && getComputedStyle(b).visibility !== "hidden" && b.getBoundingClientRect().width > 0 && Number(b.dataset.at) === ${at} && b.dataset.axis === "${axis}"; })()`, { label: `${waitLabel} ${axis} ${at}` });
        const rect = await cdp.eval(`(() => { const r = document.querySelector("${selector}").getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
        const hit = await cdp.eval(`(() => { const el = document.elementFromPoint(${rect.x}, ${rect.y}); return el ? el.closest("${selector}") === document.querySelector("${selector}") : false; })()`);
        if (!hit) { await sleep(150); continue; }
        await cdp.eval(`document.querySelector("${selector}").click()`);
        await sleep(700);
        return;
      }
      throw new Error(`${waitLabel}: the ${axis} ${at} pill never became clickable`);
    };
    const insertAt = async (axis, at) => {
      await pillClick(".grid-add-insert", axis, at, "insert pill");
    };
    const dropAt = async (axis, at) => {
      await pillClick(axis === "row" ? ".grid-add-row-del" : ".grid-add-col-del", axis, at, "drop pill", true);
    };
    const resize = async (axis, lineX, lineY, delta) => {
      const from = { x: lineX, y: lineY };
      await cdp.move(from.x, from.y);
      await sleep(150);
      await cdp.drag(from.x, from.y, axis === "col" ? from.x + delta : from.x, axis === "row" ? from.y + delta : from.y);
      await sleep(500);
    };
    const expect = async (label, cell, { rs = 1, cs = 1, text = null, centered = true } = {}) => {
      const data = await dump();
      const found = data.live.find((c) => c.r === cell[0] && c.c === cell[1]);
      const problems = tilingProblems(data);
      check(`${label}: host r${cell[0]}c${cell[1]} is ${rs}x${cs}`, Boolean(found) && found.rs === rs && found.cs === cs, found ? `${found.rs}x${found.cs} ${Math.round(found.w)}x${Math.round(found.h)} texts=${data.live.filter((x) => x.text).map((x) => x.text)}` : "missing");
      check(`${label}: grid still tiles`, problems.length === 0, problems.join("; "));
      if (text) check(`${label}: keeps its text "${text}"`, cellsWithText(data, text).length === 1, JSON.stringify(cellsWithText(data, text).map((c) => [c.r, c.c])));
      if (centered && found?.text) {
        const dx = Math.abs(found.tx + found.tw / 2 - (found.x + found.w / 2));
        const dy = Math.abs(found.ty + found.th / 2 - (found.y + found.h / 2));
        check(`${label}: text is centred in the cell`, dx <= 2 && dy <= 2, `dx=${dx.toFixed(1)} dy=${dy.toFixed(1)}`);
      }
      return { data, found };
    };

    /* ---------------------------------------------------------- the table */
    await cdp.eval(`document.querySelector(".tools-more").click()`);
    await cdp.waitFor(`!!document.querySelector(".tools-more-menu")`);
    await cdp.eval(`[...document.querySelectorAll(".tools-more-row")].find((b) => b.querySelector(".tools-more-label")?.textContent === "สร้างตาราง").click()`);
    await cdp.waitFor(`document.querySelector(".panel")?.classList.contains("open")`);
    await cdp.eval(`document.querySelector(".panel.open .panel-body > button.btn.wide").click()`);
    await cdp.waitFor(`/แทรกตารางแล้ว/.test(document.querySelector(".panel .note")?.textContent || "")`);
    await sleep(350);
    await cdp.shot("00-insert-table.png");

    await cdp.eval(`(() => { try { window.__boardsApi.setActiveTool({ type: "selection" }); } catch {} })()`);
    const typeInto = async (r, c, value) => {
      const point = await pointOf(r, c);
      await cdp.click(point.x, point.y);
      await sleep(250);
      const point2 = await pointOf(r, c);
      await cdp.dblclick(point2.x, point2.y);
      await cdp.waitFor(`document.activeElement?.tagName === "TEXTAREA"`, { timeout: 3000, label: `text editor ${r}:${c}` });
      await cdp.type(value);
      await cdp.key("Escape", "Escape", 27);
      await cdp.waitFor(`window.__boardsApi.getSceneElements().some((el) => el.type === "text" && el.text === ${JSON.stringify(value)} && !el.isDeleted)`, { label: "text committed" });
      const bound = await cdp.eval(`(() => {
        const api = window.__boardsApi;
        const text = api.getSceneElements().find((el) => el.type === "text" && el.text === ${JSON.stringify(value)});
        const cell = api.getSceneElements().find((el) => el.customData?.grid && el.type === "rectangle" && (el.customData.r | 0) === ${r} && (el.customData.c | 0) === ${c});
        return text && cell ? text.containerId === cell.id : false;
      })()`);
      if (!bound) throw new Error(`text ${value} did not bind to cell ${r}:${c}`);
      await sleep(250);
    };
    for (const [r, c, value] of [[1, 0, "one"], [1, 1, "two"], [3, 0, "four"], [3, 1, "five"]]) await typeInto(r, c, value);
    const initial = await dump();
    check("fresh table is 3x4 and tiles", initial.live.length === 12 && tilingProblems(initial).length === 0, `${initial.live.length} cells ${tilingProblems(initial).join("; ")}`);
    await cdp.shot("01-fresh-table.png");

    if (process.env.ONLY_F) {
      await ensurePanel();
      await pick(0, 0);
      await addPick(0, 1);
      await addPick(0, 2);
      await merge();
      let d = await dump();
      console.log("M", d.live.length, JSON.stringify(d.live.map((c) => [c.id, c.r, c.c, c.v])));
      console.log("MD", d.dead.length, JSON.stringify(d.dead.map((c) => [c.id, c.r, c.c])));
      await pick(0, 0);
      await split();
      d = await dump();
      console.log("S", d.live.length, JSON.stringify(d.live.map((c) => [c.id, c.r, c.c, c.v])));
      console.log("SD", d.dead.length, JSON.stringify(d.dead.map((c) => [c.id, c.r, c.c])));
      process.exit(0);
    }

    if (process.env.ZTEST) {
      await ensurePanel();
      await insertAt("col", 1);
      const z = await dump();
      console.log("ZCOLS", JSON.stringify([...new Set(z.live.map((c) => c.c))].sort()), z.live.length);
      process.exit(0);
    }

    /* --------------------------------------- A. horizontal merge with text */
    await ensurePanel();
    await pick(1, 0);
    await addPick(1, 1);
    check("shift-click selects a 1x2 block", /1×2|1x2|2 ช่อง/.test((await dump()).hint || ""), (await dump()).hint);
    await merge();
    let data = await dump();
    let host = data.live.find((c) => c.r === 1 && c.c === 0);
    check("A merge: one 1x2 cell spans the block", host?.rs === 1 && host?.cs === 2 && Math.abs(host.w - 347) <= 1, host ? `${host.rs}x${host.cs} w=${host.w}` : "missing");
    check("A merge: inner border cells are gone", data.live.length === 11, `${data.live.length} live`);
    check("A merge: the block still tiles", tilingProblems(data).length === 0, tilingProblems(data).join("; "));
    check("A merge: first text kept, second cleared", cellsWithText(data, "one").length === 1 && cellsWithText(data, "two").length === 0, data.live.filter((c) => c.text).map((c) => `${c.text}@${c.r}:${c.c}`).join(","));
    check("A merge: kept text is centred", host && Math.abs(host.tx + host.tw / 2 - (host.x + host.w / 2)) <= 2 && Math.abs(host.ty + host.th / 2 - (host.y + host.h / 2)) <= 2, host ? `dx=${Math.abs(host.tx + host.tw / 2 - (host.x + host.w / 2)).toFixed(1)}` : "missing");
    await cdp.shot("02-merge-horizontal-after.png");

    /* ------------------------------------------------ A2. save + reload */
    await sleep(1400);
    await cdp.send("Page.reload", { ignoreCache: true });
    await sleep(900);
    await cdp.waitFor(`!!window.__boardsApi`, { label: "reload" });
    await sleep(1300);
    data = await dump();
    host = data.live.find((c) => c.r === 1 && c.c === 0);
    check("A2 reload: the horizontal merge persists", host?.cs === 2 && data.live.length === 11 && tilingProblems(data).length === 0, host ? `${host.cs} span ${data.live.length} live ${tilingProblems(data).join("; ")}` : "missing");
    check("A2 reload: no resurrected duplicate cells", !tilingProblems(data).some((p) => p.includes("duplicate") || p.includes("overlap")), tilingProblems(data).join("; "));
    await cdp.shot("03-reload-horizontal.png");

    /* ------------------------------------------- B. live sync, second tab */
    if (process.env.NOPATCH) await cdp.eval("window.__noPatch = 1");
    if (process.env.NOPEER) { console.log("SKIP peer"); }
    const peerTarget = process.env.NOPEER ? null : await fetchJson(`http://127.0.0.1:${debugPort}/json/new?${encodeURIComponent(`${BASE}/b/${BOARD}`)}`, { method: "PUT" });
    if (!peerTarget) { /* no peer */ }
    const peerWs = peerTarget ? new WebSocket(peerTarget.webSocketDebuggerUrl) : null;
    if (peerWs) { await new Promise((resolve, reject) => { peerWs.once("open", resolve); peerWs.once("error", reject); }); }
    peer = peerWs ? new CDP(peerWs) : null;
    if (peer) { await peer.send("Page.enable"); await peer.send("Runtime.enable"); }
    if (peer) await peer.waitFor(`!!window.__boardsApi && !document.body.textContent.includes("กำลังโหลดกระดาน")`, { label: "peer editor" });
    await sleep(700);
    const peerDump = async () => peer ? peer.eval(DUMP) : null;
    const _peerDumpOld = async () => {
      const raw = await peer.eval(DUMP);
      return raw;
    };
    let other = await peerDump();
    check("B sync: the second tab loaded the merged board", !peer || other?.live?.find((c) => c.r === 1 && c.c === 0)?.cs === 2, `${other?.live?.length} live`);

    /* split in tab 1, watch tab 2 */
    await ensurePanel();
    await pick(1, 0);
    await split();
    data = await dump();
    check("B split: the merged cell splits back into two", data.live.length === 12 && data.live.some((c) => c.r === 1 && c.c === 1 && c.cs === 1), `${data.live.length} live ${tilingProblems(data).join("; ")}`);
    check("B split: the grid tiles again", tilingProblems(data).length === 0, tilingProblems(data).join("; "));
    check("B split: the kept text is re-centred in the first cell", (() => { const c = data.live.find((x) => x.r === 1 && x.c === 0); return c?.text === "one" && Math.abs(c.tx + c.tw / 2 - (c.x + c.w / 2)) <= 2; })(), JSON.stringify(data.live.find((x) => x.r === 1 && x.c === 0)));
    await cdp.shot("04-split-after.png");
    await sleep(1000);
    /* ------------------------------------- C. vertical and 2x2 blocks */
    const rowHeight = (await dump()).live.find((c) => c.r === 1 && c.c === 0).h;
    const colWidth = (await dump()).live.find((c) => c.r === 1 && c.c === 0).w;
    await pick(1, 2);
    await addPick(2, 2);
    check("C: shift-click selects a 2x1 block", /2×1|2x1|2 ช่อง/.test((await dump()).hint || ""), (await dump()).hint);
    await merge();
    data = await dump();
    host = data.live.find((c) => c.r === 1 && c.c === 2);
    check("C merge vertical: host is 2x1 and two rows tall", host?.rs === 2 && host?.cs === 1 && Math.abs(host.h - rowHeight * 2) <= 1, host ? `${host.rs}x${host.cs} h=${host.h} row=${rowHeight}` : "missing");
    check("C merge vertical: tiles", tilingProblems(data).length === 0, tilingProblems(data).join("; "));
    await cdp.shot("05-merge-vertical-after.png");
    await pick(1, 2);
    await split();
    data = await dump();
    check("C split vertical: 12 cells and tiling", data.live.length === 12 && tilingProblems(data).length === 0, `${data.live.length} ${tilingProblems(data).join("; ")}`);

    await pick(1, 1);
    await addPick(1, 2);
    await addPick(2, 1);
    await addPick(2, 2);
    check("C: shift-click selects a 2x2 block", /2×2|2x2|4 ช่อง/.test((await dump()).hint || ""), (await dump()).hint);
    await merge();
    data = await dump();
    host = data.live.find((c) => c.r === 1 && c.c === 1);
    check("C merge 2x2: host is 2x2 twice as wide and tall", host?.rs === 2 && host?.cs === 2 && Math.abs(host.w - colWidth * 2) <= 1 && Math.abs(host.h - rowHeight * 2) <= 1, host ? `${host.rs}x${host.cs} ${host.w}x${host.h}` : "missing");
    check("C merge 2x2: the whole grid tiles", tilingProblems(data).length === 0, tilingProblems(data).join("; "));
    check("C merge 2x2: rowSizes and colSizes recorded", Array.isArray(host?.rowSizes) && host.rowSizes.length === 2 && Array.isArray(host?.colSizes) && host.colSizes.length === 2, JSON.stringify({ rows: host?.rowSizes, cols: host?.colSizes }));
    await cdp.shot("06-merge-2x2-after.png");

    /* D. a selection that reaches into a merged cell expands over all of it */
    await ensurePanel();
    await pick(1, 0);
    await addPick(1, 1);
    check("D absorb: picking next to a merged cell selects its whole block", /2 × 3|2×3/.test((await dump()).hint || ""), (await dump()).hint);
    await merge();
    data = await dump();
    host = data.live.find((c) => c.r === 1 && c.c === 0);
    check("D absorb: the block merges as one 2x3 cell", host?.rs === 2 && host?.cs === 3 && data.live.length === 7, host ? `${host.rs}x${host.cs} live=${data.live.length}` : "missing");
    check("D absorb: the grid still tiles", tilingProblems(data).length === 0, tilingProblems(data).join("; "));
    check("D absorb: the top-left text survives and the rest is cleared", cellsWithText(data, "one").length === 1 && cellsWithText(data, "two").length === 0, data.live.filter((c) => c.text).map((c) => c.text).join(","));
    await cdp.shot("07-merge-absorb-after.png");

    /* D2. a block that reaches outside the host merges its whole bounding box */
    await pick(0, 0);
    await addPick(1, 0);
    const cut = await dump();
    check("D2 grow: picking a header cell plus the 2x3 host spans 3x3", /3 × 3|3×3/.test(cut.hint || ""), cut.hint);
    await merge();
    data = await dump();
    const grown = data.live.find((c) => c.r === 0 && c.c === 0);
    check("D2 grow: the whole bounding box becomes one 3x3 cell", grown?.rs === 3 && grown?.cs === 3 && data.live.length === 4, grown ? `${grown.rs}x${grown.cs} live=${data.live.length}` : "missing");
    check("D2 grow: the grid still tiles", tilingProblems(data).length === 0, tilingProblems(data).join("; "));
    await cdp.shot("08-merge-grow-after.png");
    await trace("after D2");

    /* E. splitting the 3x3 block returns every plain cell */
    await pick(0, 0);
    await split();
    data = await dump();
    await trace("after E split");
    check("E split: the 3x3 block returns 12 cells", data.live.length === 12 && tilingProblems(data).length === 0, `${data.live.length} cells ${tilingProblems(data).join("; ")}`);
    check("E split: the kept text stays in its own cell", cellsWithText(data, "one").length === 1 && data.live.find((c) => c.r === 0 && c.c === 0)?.text === "one", data.live.filter((c) => c.text).map((c) => `${c.r}:${c.c}=${c.text}`).join(","));

    /* ------------------------------- F. full header row can be merged */
    await pick(0, 0);
    await addPick(0, 1);
    await addPick(0, 2);
    check("F: header row selects 3 cells", /1×3|1x3|3 ช่อง/.test((await dump()).hint || ""), (await dump()).hint);
    await trace("after F pick");
    check("F: the merge button is enabled for a whole header row", (await dump()).mergeDisabled === false, String((await dump()).mergeDisabled));
    await merge();
    data = await dump();
    host = data.live.find((c) => c.r === 0 && c.c === 0);
    await trace("after F merge");
    check("F merge header: one 1x3 header cell", host?.rs === 1 && host?.cs === 3 && Math.abs(host.w - colWidth * 3) <= 1 && tilingProblems(data).length === 0, host ? `${host.rs}x${host.cs} w=${host.w} ${tilingProblems(data).join("; ")}` : "missing");
    await cdp.shot("09-merge-header-after.png");
    await pick(0, 0);
    await split();
    data = await dump();
    if (process.env.STOP_F) {
      console.log("FSPLIT", JSON.stringify(data.live.map((c) => ({ id: c.id, s: `${c.r}:${c.c}`, rs: c.rs, cs: c.cs, x: c.x, y: c.y, w: c.w, h: c.h, v: c.v, text: c.text }))));
      console.log("FDEAD", JSON.stringify(data.dead.map((c) => ({ id: c.id, s: `${c.r}:${c.c}`, text: c.text, textDeleted: c.textDeleted }))));
      process.exit(0);
    }
    check("F split header: three header cells return", data.live.length === 12 && tilingProblems(data).length === 0, `${data.live.length} ${tilingProblems(data).join("; ")}`);

    /* -------------------- G. insert row/column through a merged cell */
    // G works on row 3, which no earlier block covers, so the words typed at
    // boot are in cells this merge can actually keep.
    await ensurePanel();
    await pick(3, 0);
    await addPick(3, 1);
    await merge();
    data = await dump();
    host = data.live.find((c) => c.r === 3 && c.c === 0);
    check("G merge 2x1 for the insert test", host?.cs === 2 && (host.text || "").replace(/\s+/g, "") === "four", host ? `${host.rs}x${host.cs} text=${host.text}` : "missing");

    if (process.env.GPROBE) {
      const info = await cdp.eval(`(() => {
        const api = window.__boardsApi; const s = api.getAppState(); const zoom = s.zoom?.value || 1;
        const host = document.querySelector(".canvas").getBoundingClientRect();
        const cells = api.getSceneElements().filter((e) => e.customData?.grid && e.customData?.frame !== true && e.type === "rectangle");
        const xs = [...new Set(cells.flatMap((e) => [e.x, e.x + e.width]))].sort((a, b) => a - b);
        const ys = [...new Set(cells.flatMap((e) => [e.y, e.y + e.height]))].sort((a, b) => a - b);
        return { x: host.left + (xs[1] + (s.scrollX || 0)) * zoom, y: host.top + (ys[0] + 24 + (s.scrollY || 0)) * zoom };
      })()`);
      await cdp.move(info.x, info.y);
      await cdp.waitFor(`(() => { const b = document.querySelector(".grid-add-insert"); return !!b && getComputedStyle(b).visibility !== "hidden" && b.getBoundingClientRect().width > 0; })()`, { label: "probe pill" });
      const probe = await cdp.eval(`(() => {
        const b = document.querySelector(".grid-add-insert");
        const r = b.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        const keys = Object.keys(b).filter((k) => k.startsWith("__react"));
        window.__clicks = 0;
        b.addEventListener("click", () => { window.__clicks += 1; });
        b.click();
        return { at: b.dataset.at, axis: b.dataset.axis, hitSelf: hit === b || b.contains(hit), keys, clicks: window.__clicks, pe: getComputedStyle(b).pointerEvents, peParent: getComputedStyle(b.parentElement).pointerEvents };
      })()`);
      await sleep(900);
      const after = await cdp.eval(`(() => { const api = window.__boardsApi; const cells = api.getSceneElements().filter((e) => e.customData?.grid === ${JSON.stringify('"OK"')} ); return 0; })()`).catch(() => 0);
      const grid = await cdp.eval(`(() => {
        const api = window.__boardsApi;
        const cells = api.getSceneElements().filter((e) => e.customData?.grid && e.customData?.frame !== true);
        return { n: cells.length, cols: new Set(cells.map((e) => e.customData.c)).size, spans: cells.filter((e) => (e.customData.rowSpan || 1) > 1 || (e.customData.colSpan || 1) > 1).map((e) => e.customData.rowSpan + "x" + e.customData.colSpan) };
      })()`);
      const manual = await cdp.eval(`(() => {
        const api = window.__boardsApi;
        window.__apiCalls = 0;
        const orig = api.updateScene.bind(api);
        api.updateScene = (payload) => {
          window.__apiCalls += 1;
          const log = (window.__us = window.__us || []);
          const before = api.getSceneElements().length;
          const res = orig(payload);
          log.push({ ask: payload?.elements?.length ?? null, before, after: api.getSceneElements().length, cap: payload?.captureUpdate ?? null, t: Date.now() });
          return res;
        };
        const els = api.getSceneElements();
        const before = els.length;
        const extra = { ...els[0], id: "probe-extra-cell", version: 5000, versionNonce: 7 };
        api.updateScene({ elements: [...els, extra], captureUpdate: "IMMEDIATELY" });
        const immediate = api.getSceneElements().length;
        return { before, immediate, hasExtra: api.getSceneElements().some((e) => e.id === "probe-extra-cell") };
      })()`);
      await sleep(500);
      const settled = await cdp.eval(`JSON.stringify({ n: window.__boardsApi.getSceneElements().length, calls: window.__apiCalls, us: (window.__us || []).slice(-8) })`);
      const sceneJson = await cdp.eval(`JSON.stringify(window.__boardsApi.getSceneElementsIncludingDeleted ? window.__boardsApi.getSceneElementsIncludingDeleted() : window.__boardsApi.getSceneElements())`);
      const fs = await import("node:fs");
      fs.writeFileSync("/tmp/scene.json", sceneJson);
      console.log("GPROBE", JSON.stringify({ probe, grid, manual, settled, errs: cdp.errors.slice(-8) }));
      console.log("SCENE saved", JSON.parse(sceneJson).length);
      process.exit(0);
    }
    await dbg("before insert col");
    if (process.env.GDEBUG) await cdp.eval(`(() => {
      const api = window.__boardsApi; if (api.__wrapped) return;
      api.__wrapped = 1;
      const orig = api.updateScene.bind(api);
      api.updateScene = (payload) => {
        const before = api.getSceneElements().length;
        const res = orig(payload);
        const after = api.getSceneElements().length;
        console.error("[us]", JSON.stringify({ ask: payload?.elements?.length ?? null, before, after, capture: payload?.captureUpdate ?? null }));
        return res;
      };
    })()`);
    await insertAt("col", 1);
    await dbg("after insert col");
    if (process.env.GDEBUG) console.log("GERR", JSON.stringify(cdp.errors.filter((e) => !String(e).includes("[grid]")).slice(-4)), JSON.stringify(cdp.errors.filter((e) => String(e).includes("[grid]")).slice(-2)));
    data = await dump();
    host = data.live.find((c) => c.r === 3 && c.c === 0);
    check("G insert column through a merged cell: the span grows to 3", host?.cs === 3 && tilingProblems(data).length === 0, host ? `${host.rs}x${host.cs} w=${host.w} ${tilingProblems(data).join("; ")}` : "missing");
    check("G insert column: the text is re-centred", host && (host.text || "").replace(/\s+/g, "") === "four" && Math.abs(host.tx + host.tw / 2 - (host.x + host.w / 2)) <= 2, host ? `${host.tx} text=${host.text}` : "missing");
    await cdp.shot("10-insert-column-through-merge-after.png");
    // the minus pill lives on the grid's outer edge, so the column deleted
    // through a merged cell is its last one (interior lines have no minus)
    await dropAt("col", 2);
    await dbg("after drop col");
    data = await dump();
    host = data.live.find((c) => c.r === 3 && c.c === 0);
    check("G drop a column inside the merged cell: the span shrinks", host?.cs === 2 && (host?.text || "").replace(/\s+/g, "") === "four" && tilingProblems(data).length === 0, host ? `${host.rs}x${host.cs} text=${host.text} ${tilingProblems(data).join("; ")}` : "missing");
    await pick(3, 0);
    await dbg("before split");
    await split();
    await dbg("after split");
    data = await dump();
    check("G split after the column edits: 12 cells tile", data.live.length === 12 && tilingProblems(data).length === 0, `${data.live.length} ${tilingProblems(data).join("; ")}`);

    // the vertical half: rows 2-3 of the last column
    await pick(2, 2);
    await addPick(3, 2);
    await merge();
    data = await dump();
    host = data.live.find((c) => c.r === 2 && c.c === 2);
    check("G merge 1x2 vertically for the row insert", host?.rs === 2, host ? `${host.rs}x${host.cs}` : "missing");
    await insertAt("row", 3);
    data = await dump();
    host = data.live.find((c) => c.r === 2 && c.c === 2);
    check("G insert row through a merged cell: the span grows to 3", host?.rs === 3 && tilingProblems(data).length === 0, host ? `${host.rs}x${host.cs} h=${host.h} ${tilingProblems(data).join("; ")}` : "missing");
    check("G insert row: no duplicate cells after the rebuild", !tilingProblems(data).some((p) => p.includes("duplicate")), tilingProblems(data).join("; "));
    await cdp.shot("11-insert-row-through-merge-after.png");
    await dropAt("row", 3);
    data = await dump();
    host = data.live.find((c) => c.r === 2 && c.c === 2);
    check("G drop a row inside the merged cell: the span shrinks", host?.rs === 2 && tilingProblems(data).length === 0, host ? `${host.rs}x${host.cs} ${tilingProblems(data).join("; ")}` : "missing");
    await pick(2, 2);
    await split();
    data = await dump();
    check("G split after the row edits: 12 cells tile", data.live.length === 12 && tilingProblems(data).length === 0, `${data.live.length} ${tilingProblems(data).join("; ")}`);

    /* ------------------------------ H. update button rebuilds the grid */
    await typeInto(2, 0, "merged label");
    await pick(2, 0);
    await addPick(2, 1);
    await merge();
    await ensurePanel();
    const updateLabel = await cdp.eval(`document.querySelector(".panel.open .panel-body > button.btn.wide")?.textContent`);
    check("H: the update button is present for the selected table", /อัปเดต/.test(updateLabel || ""), updateLabel);
    await cdp.eval(`document.querySelector(".panel.open .panel-body > button.btn.wide").click()`);
    await sleep(700);
    data = await dump();
    host = data.live.find((c) => c.r === 2 && c.c === 0);
    check("H update after merge: the span survives the rebuild", host?.cs === 2 && host?.tw > 0 && tilingProblems(data).length === 0, host ? `${host.rs}x${host.cs} text=${host.text} ${tilingProblems(data).join("; ")}` : "missing");
    check("H update: no duplicate or overlapping cells", tilingProblems(data).length === 0, tilingProblems(data).join("; "));
    check("H update: text is centred", host && Math.abs(host.tx + host.tw / 2 - (host.x + host.w / 2)) <= 2, host ? String(host.tx) : "missing");
    await cdp.shot("12-update-after-merge-after.png");

    /* ------------------------- I. resize a column through a merged cell */
    const mergedBefore = host;
    const line = await cdp.eval(`(() => {
      const api = window.__boardsApi; const s = api.getAppState(); const zoom = s.zoom?.value || 1;
      const host = document.querySelector(".canvas").getBoundingClientRect();
      const cells = api.getSceneElements().filter((e) => e.customData?.grid && e.customData?.frame !== true && e.type === "rectangle");
      const xs = [...new Set(cells.flatMap((e) => [e.x, e.x + e.width]))].sort((a, b) => a - b);
      const merged = cells.find((e) => e.customData.rowSpan > 1 || e.customData.colSpan > 1);
      return { x: host.left + (xs[1] + (s.scrollX || 0)) * zoom, y: host.top + (merged.y + merged.height / 2 + (s.scrollY || 0)) * zoom };
    })()`);
    await resize("col", line.x, line.y, 40);
    data = await dump();
    host = data.live.find((c) => c.r === 2 && c.c === 0);
    check("I resize through a merged cell: the merged cell takes the drag", host && Math.abs(host.w - (mergedBefore.w + 40)) <= 2, host ? `${host.w} was ${mergedBefore.w}` : "missing");
    check("I resize through a merged cell: the grid still tiles", tilingProblems(data).length === 0, tilingProblems(data).join("; "));
    await cdp.shot("13-resize-through-merge-after.png");
    await pick(2, 0);
    await split();
    data = await dump();
    const c0 = data.live.find((c) => c.r === 2 && c.c === 0);
    const c1 = data.live.find((c) => c.r === 2 && c.c === 1);
    // the span now remembers [widened, unchanged]: the split hands each track
    // back its own width, and the pair still adds up to the merged cell
    check("I split after resize: the two columns keep the resized widths", c0 && c1 && Math.abs(c0.w - (mergedBefore.w / 2 + 40)) <= 2 && Math.abs(c1.w - mergedBefore.w / 2) <= 2 && Math.abs(c0.w + c1.w - (mergedBefore.w + 40)) <= 2, `${c0?.w} / ${c1?.w}`);
    check("I split after resize: tiles", tilingProblems(data).length === 0, tilingProblems(data).join("; "));

    /* ------------------------ J. undo / redo of merge and split */
    await pick(1, 0);
    await addPick(1, 1);
    await merge();
    await sleep(700);
    await cdp.key("z", "KeyZ", 90, 4);
    await sleep(600);
    data = await dump();
    check("J undo merge: the two cells are back", data.live.length === 12 && data.live.some((c) => c.r === 1 && c.c === 1), `${data.live.length} live ${tilingProblems(data).join("; ")}`);
    await cdp.key("z", "KeyZ", 90, 12);
    await sleep(600);
    data = await dump();
    check("J redo merge: one cell spans again", data.live.length === 11 && data.live.find((c) => c.r === 1 && c.c === 0)?.cs === 2 && tilingProblems(data).length === 0, `${data.live.length} ${tilingProblems(data).join("; ")}`);
    await cdp.shot("14-redo-merge-after.png");
    await pick(1, 0);
    await split();
    await sleep(600);
    await cdp.key("z", "KeyZ", 90, 4);
    await sleep(600);
    data = await dump();
    check("J undo split: merged cell back without duplicates", data.live.length === 11 && data.live.find((c) => c.r === 1 && c.c === 0)?.cs === 2 && tilingProblems(data).length === 0, `${data.live.length} ${tilingProblems(data).join("; ")}`);
    await cdp.key("z", "KeyZ", 90, 12);
    await sleep(600);
    data = await dump();
    check("J redo split: 12 cells tile", data.live.length === 12 && tilingProblems(data).length === 0, `${data.live.length} ${tilingProblems(data).join("; ")}`);

    /* ------------------------------------ K. move the table then merge */
    const beforeMove = (await dump()).bounds;
    await cdp.eval(`(() => {
      const api = window.__boardsApi;
      const els = api.getSceneElementsIncludingDeleted();
      const cells = els.filter((e) => e.customData?.grid && e.type === "rectangle");
      const ids = new Set(cells.map((e) => e.id));
      api.updateScene({ elements: els.map((e) => ids.has(e.id) ? { ...e, x: e.x + 120, y: e.y + 60, version: e.version + 1, versionNonce: (e.versionNonce + 7) % 2147483647 } : e) });
    })()`);
    await sleep(700);
    const moved = (await dump()).bounds;
    check("K move: the table shifted by 120/60", moved && Math.abs(moved.left - beforeMove.left - 120) <= 1 && Math.abs(moved.top - beforeMove.top - 60) <= 1, `${moved?.left - beforeMove.left}/${moved?.top - beforeMove.top}`);
    await ensurePanel();
    await pick(1, 0);
    await addPick(1, 1);
    await merge();
    await sleep(800);
    await cdp.shot("15-merge-after-move-after.png");
    data = await dump();
    check("K merge after move: the merge lands on the moved cells", data.live.length === 11 && data.live.find((c) => c.r === 1 && c.c === 0)?.cs === 2, `${data.live.length} cells`);
    check("K merge after move: tiles", tilingProblems(data).length === 0, tilingProblems(data).join("; "));

    /* ------------------------- L. final persistence with a 2x2 block */
    await pick(2, 1);
    await addPick(2, 2);
    await addPick(3, 1);
    await addPick(3, 2);
    await merge();
    await sleep(900);
    data = await dump();
    check("L 2x2 at the bottom-right tiles", tilingProblems(data).length === 0, tilingProblems(data).join("; "));
    const liveBeforeReload = data.live.length;
    await sleep(1400);
    await cdp.send("Page.reload", { ignoreCache: true });
    await sleep(900);
    await cdp.waitFor(`!!window.__boardsApi`, { label: "final reload" });
    await sleep(1500);
    data = await dump();
    const br = data.live.find((c) => c.r === 2 && c.c === 1);
    check("L reload: both merges persist with the same cell count", br?.rs === 2 && br?.cs === 2 && data.live.length === liveBeforeReload && tilingProblems(data).length === 0, br ? `${br.rs}x${br.cs} live=${data.live.length}/${liveBeforeReload} ${tilingProblems(data).join("; ")}` : "missing");
    const head = data.live.find((c) => c.r === 0 && c.c === 0);
    check("L reload: the text survived the reload", head?.text === "one", String(head?.text));
    await cdp.shot("16-final-reload-after.png");

    other = await peerDump();
    if (peer) {
      check("L sync: the second tab ends with the same cells", other?.live?.length === liveBeforeReload && other.live.some((c) => c.r === 2 && c.c === 1 && c.rs === 2 && c.cs === 2), `${other?.live?.length} live`);
      check("L sync: the second tab has no overlap", tilingProblems(other).length === 0, tilingProblems(other).join("; "));
      await peer.shot("17-peer-final-after.png");
    }
  } finally {
    try { peer?.ws.close(); } catch {}
    try { cdp?.ws.close(); } catch {}
    chrome.kill("SIGTERM");
    server.kill("SIGTERM");
  }

  const failed = results.filter((result) => !result.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) {
    for (const result of failed) console.log(`FAILED: ${result.name} — ${result.detail}`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
