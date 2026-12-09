#!/usr/bin/env node
/* Exploratory driver for the table merge work: boots a throwaway server,
 * inserts one table and dumps what the model and the canvas say. */
import { spawn } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import WebSocket from "../app/node_modules/ws/index.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const SHOTS = process.env.SHOTS || "/tmp/table-merge";
const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const BASE = "http://127.0.0.1:5811";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

class CDP {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map(); this.log = [];
    ws.on("message", (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.id) {
        const p = this.pending.get(m.id); if (!p) return; this.pending.delete(m.id);
        m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result || {});
        return;
      }
      if (m.method === "Runtime.exceptionThrown") this.log.push(m.params?.exceptionDetails?.exception?.description || m.params?.exceptionDetails?.text);
      if (m.method === "Runtime.consoleAPICalled" && m.params?.type === "error") this.log.push((m.params.args || []).map((a) => a.value ?? a.description).join(" "));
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
    const r = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise, userGesture: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result?.value;
  }
  async waitFor(expression, { timeout = 12000, label = expression } = {}) {
    const end = Date.now() + timeout;
    let last;
    while (Date.now() < end) {
      try { if (await this.eval(expression, true)) return true; } catch (e) { last = e.message; }
      await sleep(100);
    }
    throw new Error(`timeout: ${label}${last ? ` (${last})` : ""}`);
  }
  async click(x, y, modifiers = 0) {
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "none", buttons: 0, modifiers });
    await this.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1, modifiers });
    await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1, modifiers });
  }
  async dblclick(x, y) {
    for (const count of [1, 2]) {
      await this.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: count });
      await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: count });
      await sleep(30);
    }
  }
  async type(text) { await this.send("Input.insertText", { text }); }
  async key(key, code, vk) {
    const base = { key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk };
    await this.send("Input.dispatchKeyEvent", { type: "keyDown", ...base });
    await this.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
  }
  async shot(file) {
    const { data } = await this.send("Page.captureScreenshot", { format: "png" });
    await writeFile(path.join(SHOTS, file), Buffer.from(data, "base64"));
  }
}

const dumpGrid = `(() => {
  const api = window.__boardsApi;
  const els = api.getSceneElementsIncludingDeleted();
  const cell = els.find((el) => !el.isDeleted && el.customData?.grid && el.customData?.r != null && el.type === "rectangle");
  const grid = cell?.customData.grid;
  const cells = els.filter((el) => el.customData?.grid === grid && el.type === "rectangle" && el.customData?.frame !== true);
  const live = cells.filter((el) => !el.isDeleted);
  const texts = els.filter((el) => el.type === "text" && el.containerId);
  return {
    grid,
    liveCount: live.length,
    dead: cells.filter((el) => el.isDeleted).map((el) => ({ r: el.customData.r, c: el.customData.c, text: texts.find((t) => t.containerId === el.id)?.text ?? null })),
    cells: live.map((el) => ({ id: el.id, r: el.customData.r, c: el.customData.c, rs: el.customData.rowSpan || 1, cs: el.customData.colSpan || 1, x: Math.round(el.x), y: Math.round(el.y), w: Math.round(el.width), h: Math.round(el.height), cw: el.customData.cw, rh: el.customData.rh, rowSizes: el.customData.rowSizes, colSizes: el.customData.colSizes, text: texts.find((t) => t.containerId === el.id)?.text ?? null, tx: Math.round(texts.find((t) => t.containerId === el.id)?.x ?? -1), ty: Math.round(texts.find((t) => t.containerId === el.id)?.y ?? -1) })).sort((a, b) => a.r - b.r || a.c - b.c),
    selection: Object.keys(api.getAppState().selectedElementIds || {}),
    cellSel: [...document.querySelectorAll(".cell-edits .hint")].map((n) => n.textContent.trim()),
    mergeDisabled: document.querySelector(".cell-edits .btn.grow")?.disabled ?? null,
    note: document.querySelector(".panel .note")?.textContent ?? null,
    panelOpen: !!document.querySelector(".panel.open"),
  };
})()`;

async function pointFor(cdp, r, c) {
  return cdp.eval(`(() => {
    const api = window.__boardsApi;
    const s = api.getAppState();
    const zoom = s.zoom?.value || 1;
    const host = document.querySelector(".canvas").getBoundingClientRect();
    const el = api.getSceneElements().find((e) => e.customData?.grid && e.customData?.frame !== true && e.type === "rectangle" && (e.customData.r | 0) === ${r} && (e.customData.c | 0) === ${c});
    if (!el) return null;
    return { x: host.left + (el.x + el.width / 2 + (s.scrollX || 0)) * zoom, y: host.top + (el.y + el.height / 2 + (s.scrollY || 0)) * zoom, w: el.width, h: el.height };
  })()`);
}

async function main() {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "table-merge-data-"));
  const server = spawn(process.execPath, ["app/server.mjs"], {
    cwd: ROOT,
    env: { ...process.env, PORT: new URL(BASE).port, DATA_DIR: dataDir },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stderr.on("data", (d) => process.stderr.write(`[server] ${d}`));
  const port = await freePort();
  const profile = await mkdtemp(path.join(os.tmpdir(), "table-merge-chrome-"));
  const chrome = spawn(CHROME, ["--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--hide-scrollbars", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--window-size=1440,900", "about:blank"], { stdio: "ignore" });
  let cdp;
  try {
    for (let i = 0; i < 100; i += 1) {
      try {
        const r = await fetch(`${BASE}/api/health`);
        if (r.ok) break;
      } catch { /* not up */ }
      await sleep(100);
    }
    let targets;
    for (let i = 0; i < 100; i += 1) {
      try { const res = await fetch(`http://127.0.0.1:${port}/json/list`); targets = await res.json(); if (targets.length) break; } catch {}
      await sleep(100);
    }
    const page = targets.find((t) => t.type === "page");
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.once("open", res); ws.once("error", rej); });
    cdp = new CDP(ws);
    await cdp.send("Page.enable"); await cdp.send("Runtime.enable"); await cdp.send("Page.bringToFront");

    const board = "probe-table-merge";
    await fetch(`${BASE}/api/boards/${board}`, { method: "DELETE" });
    await fetch(`${BASE}/api/boards`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: board }) });
    await cdp.send("Page.navigate", { url: `${BASE}/b/${board}` });
    await cdp.waitFor(`!!window.__boardsApi && !!document.querySelector(".tools-more") && !document.body.textContent.includes("กำลังโหลดกระดาน")`, { label: "editor" });

    /* open the tools menu and insert the default 3x4 header table */
    await cdp.eval(`document.querySelector(".tools-more").click()`);
    await cdp.waitFor(`!!document.querySelector(".tools-more-menu")`);
    await cdp.eval(`[...document.querySelectorAll(".tools-more-row")].find((b) => b.querySelector(".tools-more-label")?.textContent === "สร้างตาราง").click()`);
    await cdp.waitFor(`document.querySelector(".panel")?.classList.contains("open")`);
    await cdp.eval(`document.querySelector(".panel.open .panel-body > button.btn.wide").click()`);
    await cdp.waitFor(`/แทรกตารางแล้ว/.test(document.querySelector(".panel .note")?.textContent || "")`);
    await sleep(300);
    await cdp.shot("00-inserted.png");
    console.log("INSERTED", JSON.stringify(await cdp.eval(dumpGrid)));

    /* put text in the two cells of the first body row */
    await cdp.eval(`(() => { try { window.__boardsApi.setActiveTool({ type: "selection" }); } catch {} })()`);
    for (const [r, c, value] of [[1, 0, "one"], [1, 1, "two"]]) {
      const p = await pointFor(cdp, r, c);
      await cdp.click(p.x, p.y);
      await sleep(120);
      await cdp.dblclick(p.x, p.y);
      try {
        await cdp.waitFor(`document.activeElement?.tagName === "TEXTAREA"`, { timeout: 3000, label: "text editor" });
      } catch (e) {
        console.log("NO EDITOR", r, c, JSON.stringify(await cdp.eval(`({tag: document.activeElement?.tagName, sel: Object.keys(window.__boardsApi.getAppState().selectedElementIds||{}), tool: window.__boardsApi.getAppState().activeTool?.type})`)));
        throw e;
      }
      await cdp.type(value);
      await cdp.key("Escape", "Escape", 27);
      await cdp.waitFor(`window.__boardsApi.getSceneElements().some((el) => el.type === "text" && el.text === ${JSON.stringify(value)} && !el.isDeleted)`, { label: "text committed" });
    }
    console.log("TEXTED", JSON.stringify(await cdp.eval(dumpGrid)));

    /* pick body row 0 cols 0-1 and read the panel */
    const a = await pointFor(cdp, 1, 0);
    const b = await pointFor(cdp, 1, 1);
    await cdp.click(a.x, a.y);
    await sleep(150);
    await cdp.click(b.x, b.y, 8);
    await sleep(250);
    console.log("PICKED", JSON.stringify(await cdp.eval(dumpGrid)));
    await cdp.shot("01-picked-1x2.png");
    if (!(await cdp.eval(`document.querySelector(".panel")?.classList.contains("open")`))) {
      await cdp.eval(`document.querySelector(".tools-more").click()`);
      await cdp.waitFor(`!!document.querySelector(".tools-more-menu")`);
      await cdp.eval(`[...document.querySelectorAll(".tools-more-row")].find((b) => b.querySelector(".tools-more-label")?.textContent === "สร้างตาราง").click()`);
      await cdp.waitFor(`document.querySelector(".panel")?.classList.contains("open")`);
      await sleep(200);
    }
    console.log("PANEL", JSON.stringify(await cdp.eval(dumpGrid)));
    await cdp.eval(`document.querySelector(".cell-edits .btn.grow").click()`);
    await sleep(400);
    console.log("MERGED", JSON.stringify(await cdp.eval(dumpGrid)));
    await cdp.shot("02-merged-1x2.png");
    console.log("ERRORS", JSON.stringify(cdp.log.slice(0, 5)));

    /* split the merged cell again */
    await cdp.eval(`document.querySelectorAll(".cell-edits .btn.grow")[1].click()`);
    await sleep(300);
    console.log("SPLIT", JSON.stringify(await cdp.eval(dumpGrid)));
    await cdp.shot("03-split.png");
    /* undo restores merge, redo re-applies it */
    for (const [label, combo] of [["undo", true], ["redo", false]]) {
      await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "z", code: "KeyZ", windowsVirtualKeyCode: 90, nativeVirtualKeyCode: 90, modifiers: combo ? 4 : 12 });
      await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "z", code: "KeyZ", windowsVirtualKeyCode: 90, nativeVirtualKeyCode: 90, modifiers: combo ? 4 : 12 });
      await sleep(400);
      const d = await cdp.eval(dumpGrid);
      console.log(label.toUpperCase(), JSON.stringify({liveCount: d.liveCount, cells: d.cells.map((c) => [c.r, c.c, c.rs, c.cs, c.text]), dead: d.dead}));
    }
    /* reload the board: does the merge survive? */
    await sleep(1200);
    await cdp.send("Page.reload", { ignoreCache: true });
    await sleep(800);
    await cdp.waitFor(`!!window.__boardsApi`, { label: "reload" });
    await sleep(1200);
    const afterReload = await cdp.eval(dumpGrid);
    console.log("RELOAD", JSON.stringify({liveCount: afterReload.liveCount, cells: afterReload.cells.map((c) => [c.r, c.c, c.rs, c.cs, c.text]), dead: afterReload.dead}));
    await cdp.shot("04-reload.png");

    /* a full header row: pick row 0 cols 0..2 and read the panel */
    await cdp.eval(`(() => { try { window.__boardsApi.setActiveTool({ type: "selection" }); } catch {} })()`);
    const h0 = await pointFor(cdp, 0, 0);
    const h1 = await pointFor(cdp, 0, 1);
    const h2 = await pointFor(cdp, 0, 2);
    await cdp.click(h0.x, h0.y);
    await sleep(100);
    await cdp.click(h1.x, h1.y, 8);
    await sleep(100);
    await cdp.click(h2.x, h2.y, 8);
    await sleep(250);
    console.log("HEADER-PICK", JSON.stringify(await cdp.eval(dumpGrid)));
    await cdp.shot("05-header-picked.png");
    await cdp.eval(`document.querySelector(".cell-edits .btn.grow").click()`);
    await sleep(400);
    console.log("HEADER-MERGE", JSON.stringify(await cdp.eval(dumpGrid)));
    await cdp.shot("06-header-merge.png");
  } finally {
    try { cdp?.ws.close(); } catch {}
    chrome.kill("SIGTERM");
    server.kill("SIGTERM");
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
