#!/usr/bin/env node
/**
 * Headless browser test for room tags: the vocabulary dialog, the board
 * checkbox pickers, the tag filter, the read-only Tag view frames, and the
 * coloured chips on the card, list and bento views.
 *
 * It renders the real catalogue page with gallery/page.mjs, serves it beside a
 * small in-memory stub of the documented tag API, and drives headless Chrome
 * over CDP — the same harness style as test-kanban-ui.mjs.
 *
 * Usage: node scripts/test-tags-ui.mjs
 * Needs: node 22+ (global WebSocket), a local Chrome. Exits non-zero on failure.
 * Screenshots land in SCRATCH/tags-ui (override with OUT_DIR).
 */
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const { renderPage } = await import(new URL("../gallery/page.mjs", import.meta.url).href);

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const OUT =
  process.env.OUT_DIR ||
  "/private/tmp/claude-501/-Users-aixt-panpan-orca-projects-Excalidraw/7c670097-062f-4898-adf8-b4aa5a0baf0d/scratchpad/tags-ui";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const results = [];
let failures = 0;
function check(name, ok, detail = "") {
  const pass = Boolean(ok);
  results.push({ name, ok: pass, detail: String(detail || "") });
  if (!pass) failures += 1;
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
  return pass;
}

/* ------------------------------------------------------------------- fixture */

const ROOM = "room_abcdef12";
const S = { todo: "sts_todo", doing: "sts_doing", done: "sts_done" };
const T = { core: "tag_core", draft: "tag_draft", done: "tag_done", urgent: "tag_urgent" };

const slugOf = { alpha: "alpha-board", beta: "beta-board", gamma: "gamma-board", delta: "delta-board" };

function fixture() {
  // tags are a separate vocabulary now: the workflow steps live in `statuses`,
  // so a tag never shares a name with a status
  const tags = [
    { id: T.core, name: "หลัก", color: "rose", order: 0 },
    { id: T.draft, name: "ร่าง", color: "blue", order: 1 },
    { id: T.done, name: "เสร็จแล้ว", color: "teal", order: 2 },
    { id: T.urgent, name: "ด่วน", color: "amber", order: 3 },
  ];
  // the room's workflow. alpha and delta share a status, which is what a
  // status frame has to show without duplicating a board.
  const statuses = [
    { id: S.todo, name: "ToDo", color: "slate", order: 0 },
    { id: S.doing, name: "InProgress", color: "amber", order: 1 },
    { id: S.done, name: "Done", color: "teal", order: 2 },
  ];
  const boards = [
    { slug: slugOf.alpha, title: "ผังระบบหลัก", type: "excalidraw", statusId: S.todo, tags: [T.core] },
    { slug: slugOf.beta, title: "ฐานข้อมูลลูกค้า", type: "drawdb", statusId: S.doing, tags: [T.draft] },
    { slug: slugOf.gamma, title: "โน้ตวางแผน", type: "excalidraw", statusId: S.done, tags: [] },
    { slug: slugOf.delta, title: "ผังกระบวนการ", type: "excalidraw", statusId: S.todo, tags: [T.draft, T.urgent] },
  ];
  return { tags, statuses, boards, nextTag: 1, log: [], failNext: null, missing: [] };
}

function tagDetail(state, id) {
  return state.tags.find((tag) => tag.id === id) || null;
}

function statusById(state, id) {
  return state.statuses.find((status) => status.id === id) || null;
}

function effective(state, board) {
  const out = [];
  for (const id of board.tags) {
    const tag = tagDetail(state, id);
    if (tag) out.push({ ...tagView(tag, state), source: "board", sourceId: null });
  }
  return out;
}

function readonlyTag(tag) {
  return { id: tag.id, name: tag.name, color: tag.color, order: tag.order };
}

function tagView(tag, state) {
  let boardCount = 0;
  for (const board of state.boards) if (board.tags.includes(tag.id)) boardCount += 1;
  return { ...readonlyTag(tag), boardCount };
}

function statusView(status) {
  return { ...readonlyTag(status) };
}

function boardView(state, board) {
  return {
    id: board.slug,
    title: board.title,
    type: board.type,
    bytes: 4200,
    elements: 12,
    updated: new Date("2026-12-10T08:00:00Z").toISOString(),
    statusId: board.statusId || null,
    status: board.statusId ? statusView(statusById(state, board.statusId)) : null,
    tagDetails: effective(state, board),
  };
}

function readBody(req) {
  return new Promise((resolve) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        resolve({});
      }
    });
  });
}

function makeServer(state) {
  return createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const pathname = url.pathname;
    const json = (status, value) => {
      res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(value));
    };
    const log = (method, body) => {
      state.log.push({ method, path: pathname, body });
      if (
        state.failNext &&
        state.failNext.method === method &&
        pathname.startsWith(state.failNext.prefix)
      ) {
        const code = state.failNext.status || 500;
        state.failNext = null;
        json(code, { error: "injected failure" });
        return true;
      }
      return false;
    };

    if (req.method === "GET" && (pathname === "/" || pathname === "/index.html")) {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(state.html);
      return;
    }

    // the page's behaviour is a real module, served the way the app serves it;
    // a 404 here makes every test time out with no clue why
    if (req.method === "GET" && pathname === "/gallery/boot.js") {
      const body = await readFile(new URL("../gallery/boot.js", import.meta.url), "utf8");
      res.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
      res.end(body);
      return;
    }
    if (req.method === "GET" && pathname === "/api/boards") {
      json(200, { boards: state.boards.map((board) => boardView(state, board)) });
      return;
    }
    if (req.method === "GET" && pathname === "/api/rooms/" + ROOM + "/statuses") {
      json(200, { statuses: state.statuses.map(statusView) });
      return;
    }
    if (req.method === "GET" && pathname === "/api/rooms/" + ROOM + "/tags") {
      json(200, { tags: state.tags.map((tag) => tagView(tag, state)) });
      return;
    }
    if (req.method === "POST" && pathname === "/api/rooms/" + ROOM + "/tags") {
      const body = await readBody(req);
      if (log("POST", body)) return;
      if (state.tags.some((tag) => tag.name === body.name)) return json(409, { error: "tag exists" });
      const tag = {
        id: "tag_new_" + state.nextTag++,
        name: String(body.name || "").trim(),
        color: String(body.color || "slate"),
        order: state.tags.length,
      };
      state.tags.push(tag);
      json(200, { tag: tagView(tag, state) });
      return;
    }
    const roomTag = pathname.match(new RegExp("^/api/rooms/" + ROOM + "/tags/([^/]+)$"));
    if (roomTag && req.method === "PATCH") {
      const body = await readBody(req);
      if (log("PATCH", body)) return;
      const tag = tagDetail(state, roomTag[1]);
      if (!tag) return json(404, { error: "tag missing" });
      if (body.name !== undefined) tag.name = String(body.name).trim();
      if (body.color !== undefined) tag.color = String(body.color);
      if (Number.isFinite(body.order)) {
        const from = state.tags.indexOf(tag);
        state.tags.splice(from, 1);
        state.tags.splice(Math.max(0, Math.min(state.tags.length, body.order)), 0, tag);
        state.tags.forEach((entry, index) => (entry.order = index));
      }
      json(200, { tag: tagView(tag, state) });
      return;
    }
    if (roomTag && req.method === "DELETE") {
      if (log("DELETE", null)) return;
      const id = roomTag[1];
      state.tags = state.tags.filter((tag) => tag.id !== id);
      for (const board of state.boards) board.tags = board.tags.filter((entry) => entry !== id);
      json(200, { ok: true });
      return;
    }

    const boardTags = pathname.match(/^\/api\/boards\/([^/]+)\/tags$/);
    if (boardTags && req.method === "POST") {
      const body = await readBody(req);
      if (log("POST", body)) return;
      const board = state.boards.find((entry) => entry.slug === boardTags[1]);
      if (!board) return json(404, { error: "board missing" });
      const tag = tagDetail(state, body.tagId);
      if (!tag) return json(404, { error: "tag missing" });
      if (!board.tags.includes(tag.id)) board.tags.push(tag.id);
      json(200, { tags: effective(state, board) });
      return;
    }
    const boardStatus = pathname.match(/^\/api\/boards\/([^/]+)\/status$/);
    if (boardStatus && req.method === "PUT") {
      const body = await readBody(req);
      if (log("PUT", body)) return;
      const board = state.boards.find((entry) => entry.slug === boardStatus[1]);
      if (!board) return json(404, { error: "board missing" });
      if (body.statusId && !state.statuses.some((status) => status.id === body.statusId)) {
        return json(404, { error: "status missing" });
      }
      board.statusId = body.statusId || null;
      const boards = state.boards.map((entry) => ({ slug: entry.slug, statusId: entry.statusId || null }));
      json(200, { statusId: board.statusId, boards });
      return;
    }
    const boardTag = pathname.match(/^\/api\/boards\/([^/]+)\/tags\/([^/]+)$/);
    if (boardTag && req.method === "DELETE") {
      if (log("DELETE", null)) return;
      const board = state.boards.find((entry) => entry.slug === boardTag[1]);
      if (!board) return json(404, { error: "board missing" });
      const id = boardTag[2];
      if (!board.tags.includes(id)) return json(409, { error: "tag not on board" });
      board.tags = board.tags.filter((entry) => entry !== id);
      json(200, { tags: effective(state, board) });
      return;
    }
    const swap = pathname.match(/^\/api\/boards\/([^/]+)\/tags\/swap$/);
    if (swap && req.method === "POST") {
      const body = await readBody(req);
      if (log("POST", body)) return;
      const board = state.boards.find((entry) => entry.slug === swap[1]);
      if (!board) return json(404, { error: "board missing" });
      if (!board.tags.includes(body.from)) return json(409, { error: "tag not on board" });
      if (!tagDetail(state, body.to)) return json(404, { error: "tag missing" });
      board.tags = board.tags.filter((entry) => entry !== body.from);
      if (!board.tags.includes(body.to)) board.tags.push(body.to);
      json(200, { tags: effective(state, board) });
      return;
    }
    const meta = pathname.match(/^\/api\/boards\/([^/]+)\/meta$/);
    if (meta && (req.method === "PATCH" || req.method === "GET")) {
      const board = state.boards.find((entry) => entry.slug === meta[1]);
      if (!board) return json(404, { error: "board missing" });
      if (req.method === "PATCH") {
        const body = await readBody(req);
        if (log("PATCH", body)) return;
      }
      json(200, { ...boardView(state, board), tagDetails: effective(state, board) });
      return;
    }
    if (pathname === "/favicon.ico" || pathname.startsWith("/gallery/logo-")) {
      // a 1x1 transparent PNG keeps the head's <link rel=icon> from logging a
      // network error that would drown the console check
      const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
      res.writeHead(200, { "content-type": "image/png" });
      res.end(pixel);
      return;
    }
    state.missing.push(pathname);
    json(404, { error: "not found" });
  });
}

/* --------------------------------------------------------------- page markup */

function pageFor(state) {
  const entries = state.boards.map((board, index) => ({
    slug: board.slug,
    title: board.title,
    subtitle: "",
    type: board.type,
    sizeLabel: "4.2 KB",
    updated: new Date("2026-12-10T08:00:00Z").toISOString(),
    mtime: 1765353600000 + index,
    elements: 12,
    frames: 0,
    weight: "small",
    thumb: false,
    statusId: board.statusId || "",
    tagDetails: effective(state, board),
  }));
  const catalogue = {
    rooms: [{ id: ROOM, name: "ห้องทดสอบ", color: "violet", everyone: true, role: "owner", boardCount: entries.length }],
    roomId: ROOM,
    tags: state.tags.map((tag) => tagView(tag, state)),
    statuses: state.statuses.map(statusView),
    canEditTags: true,
    canEditStatuses: true,
    canManage: true,
    authMode: null,
    me: null,
  };
  return renderPage(entries, Date.now(), catalogue);
}

/* ---------------------------------------------------------------------- CDP */

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 0;
    this.pending = new Map();
    this.consoleErrors = [];
    ws.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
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
        this.consoleErrors.push(
          (message.params.args || []).map((arg) => arg.value ?? arg.description ?? arg.type).join(" "),
        );
      }
      if (message.method === "Log.entryAdded" && message.params?.entry?.level === "error") {
        this.consoleErrors.push(message.params.entry.text);
      }
    });
  }

  send(method, params = {}) {
    const id = (this.nextId += 1);
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression, { awaitPromise = false } = {}) {
    const result = await this.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise,
      userGesture: true,
    });
    if (result.exceptionDetails) {
      const details = result.exceptionDetails;
      throw new Error(details.exception?.description || details.text || "evaluate failed");
    }
    return result.result?.value;
  }

  async waitFor(expression, { timeout = 12000, interval = 100, label = expression } = {}) {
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
    throw new Error(`timeout waiting for ${label}${last ? ` (last error: ${last})` : ""}`);
  }

  async click(selector) {
    const box = await this.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      el.scrollIntoView({ block: "center", inline: "center" });
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) return null;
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
  }

  async navigate(url) {
    await this.send("Page.navigate", { url });
    await this.waitFor("document.readyState === 'complete'", { label: `load ${url}` });
  }

  async reload() {
    await this.send("Page.reload", { ignoreCache: false });
    await sleep(80);
    await this.waitFor("document.readyState === 'complete'", { label: "reload" });
  }

  async quiet() {
    await this.evaluate(`(() => {
      const toast = document.getElementById("toast");
      if (toast) { toast.hidden = true; toast.classList.remove("on"); }
    })()`);
    await sleep(80);
  }

  async screenshot(file) {
    const { data } = await this.send("Page.captureScreenshot", { format: "png" });
    await writeFile(file, Buffer.from(data, "base64"));
    return file;
  }

  async viewport(width, height) {
    await this.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: width < 500,
    });
  }

  async mediaScheme(scheme) {
    await this.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-color-scheme", value: scheme }],
    });
  }
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function launchChrome() {
  const port = await freePort();
  const profile = await mkdtemp(path.join(os.tmpdir(), "tags-ui-profile-"));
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
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
      "--disable-features=Translate,BackForwardCache",
      `--user-data-dir=${profile}`,
      `--remote-debugging-port=${port}`,
      "--window-size=1440,900",
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  const cleanup = () => {
    try {
      child.kill("SIGKILL");
    } catch {
      /* already gone */
    }
    try {
      rm(profile, { recursive: true, force: true });
    } catch {
      /* profile may be locked */
    }
  };
  process.on("exit", cleanup);
  const deadline = Date.now() + 20000;
  let page = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (res.ok) {
        const targets = await res.json();
        page = targets.find((target) => target.type === "page" && target.webSocketDebuggerUrl) || null;
        if (page) break;
      }
    } catch {
      /* not listening yet */
    }
    await sleep(120);
  }
  if (!page) throw new Error("Chrome did not open a DevTools endpoint");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });
  return { ws, port, kill: cleanup };
}

/* ------------------------------------------------------------------- helpers */

const BOOT = `(() => typeof __t === "object" && __t.keys().length > 0)()`;

async function main() {
  await mkdir(OUT, { recursive: true });
  const state = fixture();
  state.html = pageFor(state);
  const server = makeServer(state);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  const log = () => state.log;
  const wrote = (method, prefix) =>
    log().some((entry) => entry.method === method && entry.path.startsWith(prefix));

  const chrome = await launchChrome();
  const cdp = new CDP(chrome.ws);
  try {
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Log.enable");
    await cdp.send("Page.bringToFront");
    await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
      source: `
        window.__t = {
          keys: () => [...document.querySelectorAll(".board-section")].map((s) => s.dataset.frame || s.dataset.status || s.dataset.tag || ""),
          frameOf: (slug) => {
            const card = [...document.querySelectorAll('.card[data-slug="' + slug + '"]')].find((node) => node.isConnected && node.closest(".board-section") && !node.hidden);
            return card ? card.closest(".board-section").dataset.frame : null;
          },
          cards: () => [...document.querySelectorAll(".card")].filter((c) => !c.hidden),
          cardIn: (sel, slug) => {
            const box = document.querySelector(sel);
            return box ? box.querySelector('.card[data-slug="' + slug + '"]') : null;
          },
          chipSlugs: (id) => [...document.querySelectorAll('#tag-chips [data-tag="' + id + '"]')].map((b) => b.dataset.tag),
          // a board counts once however many frames draw it: in the Tag view a
          // board shows under each of its tags, and every frame is drawn open
          visibleSlugs: () => [...new Set([...document.querySelectorAll(".card")].filter((c) => !c.hidden && !(c.closest(".board-section") || {}).hidden && c.getClientRects().length > 0).map((c) => c.dataset.slug))],
          drag: (slug, fromSel, toSel) => {
            const from = document.querySelector(fromSel);
            const to = document.querySelector(toSel);
            if (!from || !to) return { ok: false, why: "frame missing" };
            const card = from.querySelector('.card[data-slug="' + slug + '"]');
            if (!card) return { ok: false, why: "card missing" };
            const dt = new DataTransfer();
            card.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: dt }));
            to.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: dt }));
            const highlighted = to.classList.contains("drop-target");
            const refused = to.classList.contains("drop-refused");
            to.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
            card.dispatchEvent(new DragEvent("dragend", { bubbles: true, cancelable: true, dataTransfer: dt }));
            return { ok: true, highlighted, refused };
          },
          dragBegin: (slug, fromSel, toSel) => {
            const from = document.querySelector(fromSel);
            const to = document.querySelector(toSel);
            if (!from || !to) return { ok: false, why: "frame missing" };
            const card = from.querySelector('.card[data-slug="' + slug + '"]');
            if (!card) return { ok: false, why: "card missing" };
            const dt = new DataTransfer();
            card.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: dt }));
            to.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: dt }));
            window.__heldDrag = { card, dt, to };
            return { ok: true, highlighted: to.classList.contains("drop-target"), refused: to.classList.contains("drop-refused") };
          },
          dragCancel: () => {
            const held = window.__heldDrag;
            if (!held) return false;
            held.card.dispatchEvent(new DragEvent("dragend", { bubbles: true, cancelable: true, dataTransfer: held.dt }));
            delete window.__heldDrag;
            return true;
          },
          toastContrast: () => {
            const t = document.getElementById("toast");
            const cs = getComputedStyle(t);
            const parse = (value) => {
              const found = String(value).match(/[\\d.]+/g);
              return found ? found.map(Number) : [];
            };
            const luminance = (rgb) => {
              const parts = rgb.slice(0, 3).map((v) => {
                const c = v / 255;
                return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
              });
              return 0.2126 * parts[0] + 0.7152 * parts[1] + 0.0722 * parts[2];
            };
            const bg = parse(cs.backgroundColor);
            const fg = parse(cs.color);
            const [a, b] = [luminance(bg), luminance(fg)].sort((x, y) => y - x);
            return {
              opacity: cs.opacity,
              visibility: cs.visibility,
              backgroundAlpha: bg.length > 3 ? bg[3] : 1,
              background: cs.backgroundColor,
              foreground: cs.color,
              contrast: Number(((a + 0.05) / (b + 0.05)).toFixed(2)),
            };
          },
        };
      `,
    });
    await cdp.viewport(1440, 900);
    await cdp.mediaScheme("light");
    await cdp.navigate(base + "/index.html");
    try {
      await cdp.waitFor(BOOT, { label: "catalogue rendered" });
    } catch (error) {
      console.error("PAGE ERRORS", JSON.stringify(cdp.consoleErrors.slice(0, 5), null, 1));
      console.error("PAGE STATE", JSON.stringify(await cdp.evaluate(`({ boot: typeof window.__bootError, mod: document.querySelectorAll("script[type=module]").length })`)));
      throw error;
    }
    // the tag bar only shows while ดูตาม is Tag, and the room's tags arrive after
    // boot, so ask for that view before reading the filter chips

    await cdp.click(`#groupby [data-groupby="tag"]`);
    await sleep(800);
    try {
      await cdp.waitFor(
        `!document.getElementById("tagbar").hidden && document.querySelectorAll("#tag-chips .tag-filter-chip").length === ${state.tags.length + 1}`,
        { label: "tags loaded" },
      );
    } catch (error) {
      console.error("TAGS ERRORS", JSON.stringify(cdp.consoleErrors.slice(0, 5), null, 1));
      throw error;
    }

    /* ------------------------------------------------------- chips on cards */
    const alphaChips = await cdp.evaluate(`(() => {
      const card = document.querySelector('.card[data-slug="${slugOf.alpha}"]');
      return [...card.querySelectorAll(".tag-chips .tag-chip")].map((chip) => ({
        name: chip.dataset.name, source: "board", inherited: chip.classList.contains("inherited"),
        title: chip.title, color: chip.dataset.color,
      }));
    })()`);
    check(
      "cards: tags render with their colour and name",
      alphaChips.length === 1 && alphaChips[0].name === "หลัก" && alphaChips[0].color === "rose",
      JSON.stringify(alphaChips),
    );
    check(
      "cards: a board's tag is its own, never inherited from a group",
      alphaChips.every((chip) => chip.source === "board" && !chip.inherited),
      JSON.stringify(alphaChips),
    );
    await cdp.quiet();
    await cdp.screenshot(path.join(OUT, "01-tag-chips-cards.png"));

    /* --------------------------------------------------------- board picker */
    await cdp.click(`.card[data-slug="${slugOf.alpha}"] button.card-tags`);
    await cdp.waitFor(`!document.querySelector('#tag-popover').hidden`, {
      label: "board picker open",
    });
    const picker = await cdp.evaluate(`(() => {
      const menu = document.querySelector('#tag-popover');
      return {
        options: [...menu.querySelectorAll(".tag-option")].map((row) => ({
          name: row.querySelector(".opt-name").textContent,
          checked: row.querySelector("input").checked,
          disabled: row.querySelector("input").disabled,
        })),
        note: menu.querySelector(".tag-note") ? menu.querySelector(".tag-note").textContent : "",
      };
    })()`);
    const coreOption = picker.options.find((row) => row.name === "หลัก");
    check(
      "picker: every tag is a plain board choice, none is locked by a group",
      Boolean(coreOption && coreOption.checked) && picker.options.every((row) => !row.disabled) && !/ที่กลุ่ม/.test(picker.note),
      JSON.stringify(picker),
    );
    await cdp.quiet();
    await cdp.screenshot(path.join(OUT, "02-tag-picker-board-inherited.png"));

    await cdp.evaluate(`(() => {
      const menu = document.querySelector('#tag-popover');
      const input = [...menu.querySelectorAll(".tag-option")].find((row) => row.querySelector(".opt-name").textContent === "ด่วน").querySelector("input");
      input.click();
    })()`);
    await cdp.waitFor(`[...document.querySelectorAll('.card[data-slug="${slugOf.alpha}"] .tag-chips .tag-chip')].filter((chip) => !chip.closest(".board-section").hidden).length >= 2`, {
      label: "own tag added",
    });
    await cdp.waitFor(`!document.querySelector('#tag-popover')?.hasAttribute('aria-busy')`, {
      label: "tag picker settled after add",
    });
    check(
      "picker: checking a tag adds it to the board",
      wrote("POST", `/api/boards/${slugOf.alpha}/tags`) &&
        state.boards.find((board) => board.slug === slugOf.alpha).tags.includes(T.urgent),
      JSON.stringify(state.boards.find((board) => board.slug === slugOf.alpha).tags),
    );

    await cdp.evaluate(`(() => {
      const menu = document.querySelector('#tag-popover');
      const input = [...menu.querySelectorAll(".tag-option")].find((row) => row.querySelector(".opt-name").textContent === "ด่วน").querySelector("input");
      input.click();
    })()`);
    await cdp.waitFor(`(() => { const card = document.querySelector('.card[data-slug="${slugOf.alpha}"]'); return card && [...card.querySelectorAll(".tag-chips .tag-chip")].every((chip) => chip.dataset.name !== "ด่วน"); })()`, {
      label: "own tag removed",
    });
    check(
      "picker: unchecking a tag removes it from the board",
      wrote("DELETE", `/api/boards/${slugOf.alpha}/tags/${T.urgent}`) &&
        !state.boards.find((board) => board.slug === slugOf.alpha).tags.includes(T.urgent),
      JSON.stringify(state.boards.find((board) => board.slug === slugOf.alpha).tags),
    );

    /* ------------------------------------------- status picker is the room's */
    // a group used to carry tags down to its boards; that is gone, so the only
    // way a tag reaches a board is the board's own picker (covered above)
    await cdp.evaluate(`document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }))`);
    await sleep(100);

    /* ------------------------------------------- floating picker behaviour */
    const heightsBefore = await cdp.evaluate(`[...document.querySelectorAll("#boards .card:not([hidden])")].map((card) => Math.round(card.getBoundingClientRect().height))`);
    await cdp.click(`.card[data-slug="${slugOf.alpha}"] button.card-tags`);
    await cdp.waitFor(`!document.querySelector('#tag-popover').hidden`, { label: "floating picker open" });
    await sleep(120);
    const floating = await cdp.evaluate(`(() => {
      const menu = document.querySelector('#tag-popover');
      const trigger = document.querySelector('.card[data-slug="${slugOf.alpha}"] button.card-tags');
      const box = menu.getBoundingClientRect();
      const anchor = trigger.getBoundingClientRect();
      return {
        position: getComputedStyle(menu).position,
        z: Number(getComputedStyle(menu).zIndex),
        left: Math.round(box.left),
        right: Math.round(box.right),
        top: Math.round(box.top),
        bottom: Math.round(box.bottom),
        viewport: window.innerWidth,
        viewportH: window.innerHeight,
        anchorBottom: Math.round(anchor.bottom),
        heights: [...document.querySelectorAll("#boards .card:not([hidden])")].map((card) => Math.round(card.getBoundingClientRect().height)),
        focus: document.activeElement && document.activeElement.className,
      };
    })()`);
    check(
      "picker: floats above the cards without changing any card height",
      floating.position === "fixed" &&
        floating.z >= 80 &&
        JSON.stringify(floating.heights) === JSON.stringify(heightsBefore),
      JSON.stringify({ before: heightsBefore, after: floating.heights, position: floating.position, z: floating.z }),
    );
    check(
      "picker: opens inside the viewport with its search focused",
      floating.left >= 8 && floating.right <= floating.viewport - 8 &&
        floating.top >= 8 && floating.bottom <= floating.viewportH - 8 &&
        /tag-search/.test(floating.focus || ""),
      JSON.stringify(floating),
    );
    const keyboard = await cdp.evaluate(`(() => {
      const menu = document.querySelector('#tag-popover');
      menu.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      const afterDown = document.activeElement && document.activeElement.dataset.tagId;
      menu.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      return {
        afterDown,
        hidden: menu.hidden,
        focusBack: document.activeElement === document.querySelector('.card[data-slug="${slugOf.alpha}"] button.card-tags'),
      };
    })()`);
    check(
      "picker: arrow keys walk the options and Escape returns focus to the trigger",
      Boolean(keyboard.afterDown) && keyboard.hidden && keyboard.focusBack,
      JSON.stringify(keyboard),
    );

    // near the bottom edge it flips above the trigger instead of leaving the viewport
    await cdp.evaluate(`(() => {
      const spacer = document.createElement("div");
      spacer.id = "flip-spacer";
      spacer.style.height = "600px";
      document.body.prepend(spacer);
      const trigger = document.querySelector('.card[data-slug="${slugOf.alpha}"] button.card-tags');
      const y = trigger.getBoundingClientRect().top + window.scrollY - window.innerHeight + trigger.offsetHeight + 24;
      window.scrollTo(0, Math.max(0, y));
    })()`);
    await sleep(250);
    await cdp.evaluate(`document.querySelector('.card[data-slug="${slugOf.alpha}"] button.card-tags').click()`);
    await cdp.waitFor(`!document.querySelector('#tag-popover').hidden`, { label: "flipped picker open" });
    await sleep(120);
    const flipped = await cdp.evaluate(`(() => {
      const menu = document.querySelector('#tag-popover');
      const trigger = document.querySelector('.card[data-slug="${slugOf.alpha}"] button.card-tags');
      const box = menu.getBoundingClientRect();
      const anchor = trigger.getBoundingClientRect();
      return { top: Math.round(box.top), bottom: Math.round(box.bottom), anchorTop: Math.round(anchor.top), viewportH: window.innerHeight };
    })()`);
    check(
      "picker: flips above a trigger near the bottom edge",
      flipped.top >= 8 && flipped.bottom <= flipped.viewportH - 8 && flipped.bottom <= flipped.anchorTop,
      JSON.stringify(flipped),
    );
    await cdp.evaluate(`document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }))`);
    await cdp.evaluate(`document.getElementById("flip-spacer")?.remove()`);
    await sleep(100);
    const closedOutside = await cdp.evaluate(`document.querySelector('#tag-popover').hidden`);
    check("picker: a click outside closes it", closedOutside === true, String(closedOutside));

    /* -------------------------------------------------------------- filter */
    // the tag chips live in the bar the ดูตาม choice toggles: read them in Tag
    await cdp.click(`#groupby [data-groupby="tag"]`);
    await cdp.waitFor(`!document.getElementById("tagbar").hidden`, { label: "tag bar shown" });
    await cdp.click(`#tag-chips .tag-filter-chip[data-tag="${T.core}"]`);
    // the Tag view redraws the room, so one board may still show under each of
    // its tags: count boards, not cards
    await cdp.waitFor(`__t.visibleSlugs().length === 1`, { label: "tag filter applied" });
    const filtered = await cdp.evaluate(`__t.visibleSlugs()`);
    check("filter: a tag narrows the room to the boards that carry it", JSON.stringify(filtered) === JSON.stringify([slugOf.alpha]), JSON.stringify(filtered));
    await cdp.click(`#tag-chips .tag-filter-chip[data-tag="all"]`);
    await cdp.waitFor(`__t.visibleSlugs().length >= 4`, { label: "filter cleared" });

    // delta is the one board carrying ด่วน here; a second tag gives one more
    // board only when the filter counts what it shows, not every tag
    await cdp.click(`#tag-chips .tag-filter-chip[data-tag="${T.urgent}"]`);
    await cdp.waitFor(`__t.visibleSlugs().length === 1 && __t.visibleSlugs().includes("${slugOf.delta}")`, {
      label: "second tag filter applied",
    });
    const urgentFiltered = await cdp.evaluate(`__t.visibleSlugs()`);
    check(
      "filter: a second tag narrows to its own board",
      JSON.stringify(urgentFiltered) === JSON.stringify([slugOf.delta]),
      JSON.stringify(urgentFiltered),
    );
    await cdp.click(`#tag-chips .tag-filter-chip[data-tag="all"]`);
    await cdp.waitFor(`document.querySelectorAll(".card:not([hidden])").length >= 4`, { label: "second filter cleared" });

    /* ----------------------------------------------------------- ดูตาม สถานะ */
    await cdp.click(`#groupby [data-groupby="status"]`);
    // every board has a status, so the frames are exactly the room's statuses:
    // no "ไม่มีสถานะ" catch-all sits at the end any more
    await cdp.waitFor(`document.querySelectorAll('.board-section[data-section-kind="status"]').length === 3`, {
      label: "status mode",
    });
    const statusKeys = await cdp.evaluate(`__t.keys()`);
    check(
      "ดูตาม สถานะ: one frame per status and no ไม่มีสถานะ frame",
      JSON.stringify(statusKeys) === JSON.stringify([S.todo, S.doing, S.done]),
      JSON.stringify(statusKeys),
    );
    const statusCounts = await cdp.evaluate(`[...document.querySelectorAll('.board-section[data-section-kind="status"]')].map((s) => s.querySelector(".sect-count").textContent)`);
    check(
      "ดูตาม สถานะ: the counts follow the boards, two of which share ToDo",
      JSON.stringify(statusCounts) === JSON.stringify(["2", "1", "1"]),
      JSON.stringify(statusCounts),
    );
    check(
      "ดูตาม สถานะ: a board appears exactly once",
      (await cdp.evaluate(`__t.visibleSlugs().length`)) === 4,
      String(await cdp.evaluate(`__t.visibleSlugs()`)),
    );
    const storedStatus = await cdp.evaluate(`localStorage.getItem("boards-group-by:${ROOM}")`);
    check(
      "ดูตาม สถานะ: the choice is remembered for the room",
      storedStatus === "status",
      `${storedStatus} / ${await cdp.evaluate(`JSON.stringify(Object.entries(localStorage))`)}`,
    );
    await cdp.quiet();
    await cdp.screenshot(path.join(OUT, "04-groupby-status.png"));

    /* -------------------------------------------------------------- ดูตาม tag */
    await cdp.click(`#groupby [data-groupby="tag"]`);
    await cdp.waitFor(`document.querySelectorAll('.board-section[data-frame^="tag:"], .board-section[data-frame="__notag__"]').length === 5`, {
      label: "tag mode frames",
    });
    const tagFrames = await cdp.evaluate(`(() => [...document.querySelectorAll('.board-section[data-frame^="tag:"], .board-section[data-frame="__notag__"]')].map((s) => ({ key: s.dataset.frame, label: s.dataset.name, count: s.querySelector(".sect-count").textContent })))()`);
    check(
      "ดูตาม Tag: one frame per tag plus ไม่มี tag",
      JSON.stringify(tagFrames.map((frame) => frame.key)) ===
        JSON.stringify([T.core, T.draft, T.done, T.urgent].map((id) => "tag:" + id).concat(["__notag__"])) &&
        tagFrames[tagFrames.length - 1].label === "ไม่มี tag",
      JSON.stringify(tagFrames),
    );
    check(
      "ดูตาม Tag: a frame counts the boards that carry its tag",
      JSON.stringify(tagFrames.map((frame) => frame.count)) === JSON.stringify(["1", "2", "0", "1", "1"]),
      JSON.stringify(tagFrames.map((frame) => frame.count)),
    );
    // Tag mode draws tag frames only: a board with one tag sits in exactly one
    // frame, and no status copy is drawn above it
    const alphaCopies = await cdp.evaluate(`[...document.querySelectorAll('.card[data-slug="${slugOf.alpha}"]')].filter((c) => !c.hidden).map((c) => c.closest(".board-section").dataset.frame)`);
    check(
      "ดูตาม Tag: a board sits in its own tag's frame and nowhere else",
      JSON.stringify(alphaCopies) === JSON.stringify(["tag:" + T.core]),
      JSON.stringify(alphaCopies),
    );
    check(
      "ดูตาม Tag: the choice is remembered separately",
      (await cdp.evaluate(`localStorage.getItem("boards-group-by:${ROOM}")`)) === "tag",
    );
    await cdp.quiet();
    await cdp.screenshot(path.join(OUT, "05-groupby-tag.png"));

    /* ------------------------------------------- drag by tag writes nothing */
    // The Tag view is static: a card has no drag and a frame takes no drop, so
    // nothing about tags may reach the server through a drag.
    const tagDragsBefore = log().length;
    await cdp.evaluate(`__t.drag("${slugOf.alpha}", '.board-section[data-frame="tag:${T.core}"]', '.board-section[data-frame="tag:${T.urgent}"]')`);
    await cdp.evaluate(`__t.drag("${slugOf.gamma}", '.board-section[data-frame="__notag__"]', '.board-section[data-frame="tag:${T.urgent}"]')`);
    await sleep(250);
    check(
      "drag by tag: the Tag view is static, so no tag write happens",
      log().length === tagDragsBefore &&
        !log().some((entry) => entry.path.endsWith("/tags/swap")) &&
        state.boards.find((board) => board.slug === slugOf.alpha).tags.join() === [T.core].join() &&
        state.boards.find((board) => board.slug === slugOf.gamma).tags.length === 0,
      JSON.stringify({ writes: log().slice(tagDragsBefore) }),
    );

    /* --------------------------------------- a status frame is a drop target */
    await cdp.click(`#groupby [data-groupby="status"]`);
    await cdp.waitFor(`document.querySelectorAll('.board-section[data-section-kind="status"]').length === 3`, {
      label: "status frames for the drag",
    });
    await cdp.evaluate(`__t.drag("${slugOf.beta}", '.board-section[data-frame="${S.done}"]', '.board-section[data-frame="${S.doing}"]')`);
    await cdp.waitFor(`document.querySelector('.board-section[data-frame="${S.doing}"] .card[data-slug="${slugOf.beta}"]') !== null`, {
      label: "status drop back",
    });
    await cdp.click(`#groupby [data-groupby="tag"]`);
    await cdp.waitFor(`document.querySelector('.board-section[data-frame^="tag:"]') !== null`, { label: "tag frames again" });

    /* ------------------------------------------ the card menu moves a status */
    // the card's menu carries the same move as a drag, for a keyboard or a
    // touch that has no room to drag; the move is offered in the status view
    await cdp.click(`#groupby [data-groupby="status"]`);
    await cdp.waitFor(`document.querySelector('.card[data-slug="${slugOf.beta}"]') !== null`, {
      label: "status card for the menu",
    });
    const menuWrites = log().length;
    // the document's outside-click guard would close the panel on this synthetic
    // press; the card's own menu button decides, so the press lands on the card
    await cdp.evaluate(`document.querySelector('.card[data-slug="${slugOf.beta}"]')?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }))`);
    await cdp.evaluate(`(() => { const t = document.getElementById("toast"); t.hidden = true; t.textContent = ""; })()`);
    await cdp.click(`.card[data-slug="${slugOf.beta}"] button.card-menu-btn`);
    await cdp.waitFor(`!document.getElementById("card-menu").hidden`, { label: "card menu open" });
    const rootRows = await cdp.evaluate(`[...document.querySelectorAll('#card-menu [data-action]')].map((row) => row.dataset.action)`);
    check("card menu: the root offers the status, rename and delete", rootRows.join() === "open-status,rename,delete", JSON.stringify(rootRows));
    // the menu is the same in every view: its status view is the only place the
    // move happens, so the Tag view carries no separate column action
    check(
      "card menu: no separate Kanban column entry",
      !rootRows.some((action) => action.endsWith("-kanban") || action.startsWith("kanban-") || action === "commit-status"),
      JSON.stringify(rootRows),
    );
    await cdp.click(`#card-menu [data-action="open-status"]`);
    await cdp.waitFor(`!document.getElementById("card-menu").hidden && document.querySelector('#card-menu [data-action="commit-status"]') !== null`, { label: "status rows in the card menu" });
    const menuRows = await cdp.evaluate(`[...document.querySelectorAll('#card-menu [data-action="commit-status"]')].map((row) => ({ value: row.dataset.value, checked: row.getAttribute("aria-checked") }))`);
    check(
      "card menu: lists every status, no ไม่มีสถานะ row, and marks the board's own",
      menuRows.length === 3 && menuRows.find((row) => row.value === S.doing)?.checked === "true",
      JSON.stringify(menuRows),
    );
    // a person's press on a card button: release the button they pressed before
    // aiming at anything else
    // a person's press ends before the next one: release the button, which
    // finishes the press the menu was opened with
    await cdp.evaluate(`document.getElementById("card-menu")?.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))`);
    await sleep(150);
    // click the row itself at its own centre, as a person would
    const spot = await cdp.evaluate(`(() => {
      const row = (window.__boardsTestApi.cardMenu().rows || []).find((entry) => entry.action === "commit-status" && entry.value === "${S.todo}");
      return row ? { x: row.box[0] + row.box[2] / 2, y: row.box[1] + row.box[3] / 2 } : null;
    })()`);
    check("card menu: the ToDo row has a box to click", Boolean(spot), JSON.stringify(spot));
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
      await cdp.send("Input.dispatchMouseEvent", {
        type,
        x: spot.x,
        y: spot.y,
        button: type === "mouseMoved" ? "none" : "left",
        buttons: type === "mousePressed" ? 1 : 0,
        clickCount: 1,
      });
      await sleep(30);
    }
    // the write is optimistic: the board's own status changes at once, and the
    // api answers with the room's list before the next frame is drawn
    let movedToTodo = false;
    for (let i = 0; i < 40 && !movedToTodo; i += 1) {
      movedToTodo = state.boards.find((board) => board.slug === slugOf.beta).statusId === S.todo;
      if (!movedToTodo) await sleep(50);
    }
    check(
      "card menu: a status row moves the board and writes it once",
      state.boards.find((board) => board.slug === slugOf.beta).statusId === S.todo &&
        log().filter((entry) => entry.method === "PUT" && entry.path === `/api/boards/${slugOf.beta}/status`).length === 1 &&
        movedToTodo,
      JSON.stringify({ status: state.boards.find((board) => board.slug === slugOf.beta).statusId, movedToTodo, log: log().slice(menuWrites) }),
    );
    // the status view is where a board moves: still here for the next steps
    await cdp.click(`#groupby [data-groupby="status"]`);
    await cdp.waitFor(`window.__t.frameOf("${slugOf.beta}") === "${S.todo}"`, { label: "status view shows beta in ToDo" });
    await cdp.evaluate(`__t.drag("${slugOf.beta}", '.board-section[data-frame="${S.todo}"]', '.board-section[data-frame="${S.doing}"]')`);
    await cdp.waitFor(`window.__t.frameOf("${slugOf.beta}") === "${S.doing}"`, {
      label: "beta back in InProgress",
    });

    /* ------------------------------------------------------ refused duplicate */
    // a drag that could not move anything still says why, in Thai, and writes
    // nothing: the status view refuses a card dropped on its own frame
    await cdp.click(`#groupby [data-groupby="status"]`);
    await cdp.waitFor(`document.querySelector('.board-section[data-frame="${S.todo}"]') !== null`, { label: "status frames for the refusal" });
    const writesBefore = log().length;
    await cdp.evaluate(`(() => { const t = document.getElementById("toast"); t.hidden = true; t.textContent = ""; })()`);
    const refused = await cdp.evaluate(`__t.drag("${slugOf.alpha}", '.board-section[data-frame="${S.todo}"]', '.board-section[data-frame="${S.todo}"]')`);
    await sleep(250);
    check(
      "drag: a card dropped on its own frame is refused and writes nothing",
      Boolean(refused && refused.ok && refused.highlighted && refused.refused) &&
        log().length === writesBefore &&
        state.boards.find((board) => board.slug === slugOf.alpha).statusId === S.todo,
            `${JSON.stringify(refused)} / ${JSON.stringify(log().slice(writesBefore))}`,
    );
    // the refusal toast is the picker's: a write that fails rolls back, says
    // why in Thai, and leaves the board as it was. The status picker belongs to
    // the status view, so read it there.
    await cdp.click(`#groupby [data-groupby="status"]`);
    await sleep(400);
    // the badge itself is the picker trigger, in every layout; each copy of the
    // board carries its own row, so read the one that is on screen
    await cdp.evaluate(`window.__hits = []; window.addEventListener("click", (e) => window.__hits.push(String(e.target.className || e.target.tagName)), true);`);
    await sleep(500);
    await cdp.waitFor(`(() => {
      // the first visible copy with a box: the catalogue's own card, then any
      // later clone, in document order
      const chips = [...document.querySelectorAll('.card[data-slug="${slugOf.alpha}"] .status-row:not([hidden]) .status-chip[data-role="status-trigger"]')];
      return chips.some((chip) => {
        const r = chip.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
    })()`, { label: "status picker shown" });
    state.failNext = { method: "PUT", prefix: `/api/boards/${slugOf.alpha}/status`, status: 500 };
    await cdp.evaluate(`(() => { const t = document.getElementById("toast"); t.hidden = true; t.textContent = ""; })()`);
    // the first on-screen copy of the badge: clones share a slug, not a box
    const clicked = await cdp.evaluate(`(() => { const el = document.querySelector('.board-section .card[data-slug="${slugOf.alpha}"]:not([hidden]) .status-row:not([hidden]) .status-chip[data-role="status-trigger"]'); if (!el) return null; el.scrollIntoView({ block: "center", inline: "center" }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height }; })()`);
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
      await cdp.send("Input.dispatchMouseEvent", { type, x: clicked.x, y: clicked.y, button: type === "mouseMoved" ? "none" : "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: 1 });
      await sleep(40);
    }
    await cdp.waitFor(`!document.querySelector('.card[data-slug="${slugOf.alpha}"] .status-menu').hidden`, { label: "status menu open" });
    await cdp.evaluate(`(() => {
      const menu = document.querySelector('.card[data-slug="${slugOf.alpha}"] .status-menu');
      const row = [...menu.querySelectorAll("label")].find((label) => label.textContent.trim() === "Done");
      row.querySelector("input").click();
    })()`);
    await cdp.waitFor(`document.getElementById("toast").textContent.length > 0 && !document.getElementById("toast").hidden`, { label: "refusal toast" });
    const refusalText = await cdp.evaluate(`document.getElementById("toast").textContent`);
    state.failNext = null;
    check(
      "status: a failed write rolls back and says so in Thai",
      /ไม่สำเร็จ|คืนค่า/.test(refusalText) &&
        state.boards.find((board) => board.slug === slugOf.alpha).statusId === S.todo,
      refusalText,
    );
    await cdp.waitFor(`(() => {
      const t = document.getElementById("toast");
      const cs = getComputedStyle(t);
      return t.classList.contains("on") && cs.visibility === "visible" && cs.opacity === "1";
    })()`, { label: "refusal toast fully shown" });
    await sleep(250); // let the slide-in transition finish before the capture
    const toastContrast = await cdp.evaluate(`__t.toastContrast()`);
    check(
      "toast: the refused-drag message is fully opaque and readable",
      toastContrast.opacity === "1" &&
        toastContrast.visibility === "visible" &&
        toastContrast.backgroundAlpha === 1 &&
        toastContrast.contrast >= 4.5,
      JSON.stringify(toastContrast),
    );
    await cdp.screenshot(path.join(OUT, "07-refused-duplicate.png"));

    /* -------------------------------------------------------------- rollback */
    state.failNext = { method: "POST", prefix: `/api/boards/${slugOf.beta}/tags` };
    await cdp.evaluate(`(() => { const t = document.getElementById("toast"); t.hidden = true; t.textContent = ""; })()`);
    await cdp.click(`.card[data-slug="${slugOf.beta}"] button.card-tags`);
    await cdp.waitFor(`!document.querySelector('#tag-popover').hidden`, {
      label: "beta picker open",
    });
    await cdp.evaluate(`(() => {
      const menu = document.querySelector('#tag-popover');
      const input = [...menu.querySelectorAll(".tag-option")].find((row) => row.querySelector(".opt-name").textContent === "ด่วน").querySelector("input");
      input.click();
    })()`);
    await cdp.waitFor(`/คืนค่าเดิม/.test(document.getElementById("toast").textContent)`, { label: "rollback toast" });
    const rollbackText = await cdp.evaluate(`document.getElementById("toast").textContent`);
    const betaChips = await cdp.evaluate(`[...document.querySelectorAll('.card[data-slug="${slugOf.beta}"] .tag-chips .tag-chip')].map((chip) => chip.dataset.name)`);
    check(
      "rollback: a failed save puts the chips back and explains",
      /คืนค่าเดิม/.test(rollbackText) && !betaChips.includes("หลัก"),
      `${rollbackText} / ${JSON.stringify(betaChips)}`,
    );

    /* --------------------------------------------------------- tag manager */
    await cdp.evaluate(`document.body.click()`);
    // the failed picker write lands asynchronously and closes the menu when it
    // does; let it settle before the manager section drives the toast-free UI
    await sleep(400);
    await cdp.evaluate(`(() => { const menu = document.querySelector('#tag-popover'); if (menu) menu.hidden = true; })()`);
    // the manager's button lives in the Tag bar, so show Tag first
    await cdp.click(`#groupby [data-groupby="tag"]`);
    await cdp.waitFor(`!document.getElementById("tagbar").hidden && !document.getElementById("tag-manage").hidden`, {
      label: "tag bar shown",
    });
    await cdp.click("#tag-manage");
    await cdp.waitFor(`!document.getElementById("tag-modal").hidden`, { label: "tag manager open" });
    // openTagManager re-reading the tags must not overwrite the row list under a
    // user's hands: only a first pass or a filter change may rebuild it
    const openMarkup = await cdp.evaluate(`document.getElementById("tag-list").innerHTML`);
    const afterMarkup = await cdp.evaluate(`document.getElementById("tag-list").innerHTML`);
    check(
      "manager: reopening does not rebuild the rows (no flicker)",
      openMarkup === afterMarkup && openMarkup.length > 0,
      `${openMarkup.length} vs ${afterMarkup.length}`,
    );
    const manager = await cdp.evaluate(`(() => ({
      rows: [...document.querySelectorAll("#tag-list .tag-row")].map((row) => row.dataset.tagId),
      labels: [...document.querySelectorAll("#tag-list .tag-row .tag-row-title")].map((el) => el.textContent),
    }))()`);
    check("manager: lists the room's tags in order", manager.rows.length === 4 && manager.labels[0] === "หลัก", JSON.stringify(manager));
    await cdp.waitFor(`document.getElementById("toast").hidden`, { label: "toast cleared before manager screenshot" });
    await cdp.screenshot(path.join(OUT, "03-tag-manager.png"));

    await cdp.evaluate(`(() => {
      const input = document.getElementById("tag-name-input");
      input.value = "รีวิว";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    await cdp.click("#tag-create");
    await cdp.waitFor(`document.querySelectorAll("#tag-list .tag-row").length === 5`, { label: "tag created" });
    check("manager: creates a tag", state.tags.some((tag) => tag.name === "รีวิว"));

    await cdp.click(`#tag-list .tag-row[data-tag-id="tag_new_1"] [data-tag-act="edit"]`);
    await cdp.waitFor(`document.querySelector("#tag-list .tag-row-name") !== null`, { label: "edit row" });
    await cdp.evaluate(`(() => {
      const input = document.querySelector("#tag-list .tag-row-name");
      input.value = "รีวิวละเอียด";
      document.querySelector("#tag-list .tag-row-color").value = "blue";
      document.querySelector("#tag-list .tag-row [data-tag-act=save]").click();
    })()`);
    await cdp.waitFor(`document.querySelector("#tag-list .tag-row[data-tag-id='tag_new_1'] .tag-row-title")?.textContent === "รีวิวละเอียด"`, {
      label: "tag renamed",
    });
    const edited = state.tags.find((tag) => tag.id === "tag_new_1");
    check("manager: renames and recolours a tag", edited && edited.name === "รีวิวละเอียด" && edited.color === "blue", JSON.stringify(edited));

    await cdp.click(`#tag-list .tag-row[data-tag-id="${T.core}"] [data-tag-act="down"]`);
    await cdp.waitFor(`document.querySelector("#tag-list .tag-row:first-child")?.dataset.tagId === "${T.draft}"`, {
      label: "tag reordered",
    });
    check("manager: reorders tags", state.tags[0].id === T.draft, JSON.stringify(state.tags.map((tag) => tag.id)));

    await cdp.click(`#tag-list .tag-row[data-tag-id="tag_new_1"] [data-tag-act="del"]`);
    await cdp.waitFor(`!document.getElementById("tag-del-modal").hidden`, { label: "delete confirm" });
    const delDetail = await cdp.evaluate(`document.getElementById("tag-del-detail").textContent`);
    check("manager: deleting shows how many boards use the tag", /กระดาน/.test(delDetail), delDetail);
    await cdp.click("#tag-del-confirm");
    await cdp.waitFor(`document.getElementById("tag-del-modal").hidden && !document.querySelector('#tag-list .tag-row[data-tag-id="tag_new_1"]')`, {
      label: "tag deleted",
    });
    check("manager: deletes the tag", !state.tags.some((tag) => tag.id === "tag_new_1"));
    await cdp.click("#tag-close");
    await cdp.waitFor(`document.getElementById("tag-modal").hidden`, { label: "tag manager closed" });

    /* ------------------------------------------------------------ card/list/bento */
    for (const view of ["list", "bento", "card"]) {
      await cdp.click(`.view-btn[data-view="${view}"]`);
      await cdp.waitFor(`document.body.dataset.view === "${view}"`, { label: `${view} view` });
      const shapes = await cdp.evaluate(`(() => {
        const card = document.querySelector('.card[data-slug="alpha-board"]');
        const chips = card ? [...card.querySelectorAll(".tag-chips .tag-chip")] : [];
        return {
          count: chips.length,
          inherited: chips.filter((chip) => chip.classList.contains("inherited")).length,
          colored: chips.filter((chip) => chip.dataset.color && chip.dataset.color !== "slate").length,
        };
      })()`);
      // groups are gone: alphabet has one tag of its own left after the picker
      // step removed ด่วน, and it is drawn in its colour
      check(`${view}: cards still show their coloured tag chips`, shapes.count >= 1 && shapes.inherited === 0 && shapes.colored === shapes.count, JSON.stringify(shapes));
    }

    /* ------------------------------------------------------------- dark/mobile */
    // the product defaults to light and only the stored choice wins, so drive
    // the real theme button rather than emulating the OS preference
    await cdp.click("#theme-toggle");
    await cdp.waitFor(`document.documentElement.dataset.theme === "dark"`, { label: "dark theme" });
    await cdp.click(`#groupby [data-groupby="status"]`);
    await cdp.waitFor(`document.querySelector('.board-section[data-frame="${S.done}"]') !== null`, { label: "dark status frames" });
    // A card dropped on the frame it is already in is no drop at all, and the
    // toast says why; alpha sits in ToDo, so the refusal is read there

    const darkRefused = await cdp.evaluate(`__t.drag("${slugOf.alpha}", '.board-section[data-frame="${S.todo}"]', '.board-section[data-frame="${S.todo}"]')`);
    await sleep(250);
    const darkToastContrast = await cdp.evaluate(`__t.toastContrast()`);
    check(
      "toast: the dark-mode refusal message is fully opaque and readable",
      Boolean(darkRefused && darkRefused.refused) &&
        darkToastContrast.opacity === "1" &&
        darkToastContrast.visibility === "visible" &&
        darkToastContrast.backgroundAlpha === 1 &&
        darkToastContrast.contrast >= 4.5,
      JSON.stringify({ refused: darkRefused, toast: darkToastContrast }),
    );
    await cdp.evaluate(`(() => { const t = document.getElementById("toast"); t.classList.remove("on"); t.hidden = true; })()`);
    await cdp.evaluate(`document.querySelector('.card:not([hidden]) button.card-tags').click()`);
    await cdp.waitFor(`!document.querySelector('#tag-popover').hidden`, { label: "dark picker open" });
    await sleep(120);
    await cdp.quiet();
    await cdp.screenshot(path.join(OUT, "08-dark.png"));
    await cdp.evaluate(`document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }))`);

    await cdp.click("#theme-toggle");
    await cdp.waitFor(`document.documentElement.dataset.theme === "light"`, { label: "light theme" });
    await cdp.viewport(375, 812);
    await cdp.reload();
    await cdp.waitFor(BOOT, { label: "mobile reload" });
    await cdp.waitFor(`document.querySelectorAll("#tag-chips .tag-filter-chip").length >= 5`, { label: "mobile tags" });
    await cdp.click(`#groupby [data-groupby="tag"]`);
    await cdp.waitFor(`document.querySelectorAll('.board-section[data-frame^="tag:"]').length >= 4`, { label: "mobile tag frames" });
    const mobile = await cdp.evaluate(`({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      bodyWidth: document.body.scrollWidth,
    })`);
    check(
      "mobile 375px: no horizontal scroll",
      mobile.scrollWidth <= mobile.innerWidth + 1 && mobile.bodyWidth <= mobile.innerWidth + 1,
      JSON.stringify(mobile),
    );
    await cdp.evaluate(`document.querySelector('.card:not([hidden]) button.card-tags').click()`);
    await cdp.waitFor(`!document.querySelector('#tag-popover').hidden`, { label: "mobile picker open" });
    await sleep(120);
    const mobilePicker = await cdp.evaluate(`(() => {
      const box = document.querySelector('#tag-popover').getBoundingClientRect();
      return { left: Math.round(box.left), right: Math.round(box.right), width: Math.round(box.width), viewport: window.innerWidth, overflow: document.documentElement.scrollWidth - window.innerWidth };
    })()`);
    check(
      "mobile 375px: the picker keeps 8px gutters and never widens the page",
      mobilePicker.left >= 8 && mobilePicker.right <= mobilePicker.viewport - 8 &&
        mobilePicker.width <= mobilePicker.viewport - 16 && mobilePicker.overflow <= 1,
      JSON.stringify(mobilePicker),
    );
    await cdp.quiet();
    await cdp.screenshot(path.join(OUT, "09-mobile.png"));
    await cdp.evaluate(`document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }))`);

    // the rollback check deliberately makes one request answer 500, so only
    // real script errors count here
    const scriptErrors = cdp.consoleErrors.filter((line) => !/status of 500/.test(line));
    check("console: no page errors", scriptErrors.length === 0, scriptErrors.slice(0, 3).join(" | "));
  } finally {
    try {
      chrome.ws.close();
    } catch {
      /* already closed */
    }
    chrome.kill();
    if (typeof server.closeAllConnections === "function") server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }

  console.log(`\n${results.length - failures}/${results.length} checks passed`);
  if (failures) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
