#!/usr/bin/env node
/**
 * Headless browser test for the Kanban catalogue layout: the fourth view
 * button, one column per status in status order, Tag as the other axis,
 * compact cards, dragging between columns (one status PUT), the touch/keyboard
 * ย้ายไป… menu, filters, and the narrow/dark renderings.
 *
 * It renders the real catalogue page with gallery/page.mjs, serves it beside a
 * small in-memory stub of the documented status and tag API, and drives headless Chrome
 * over CDP — the same harness style as test-catalog-groups.mjs.
 *
 * Usage: node scripts/test-kanban-ui.mjs
 * Needs: node 22+ (global WebSocket), a local Chrome. Exits non-zero on failure.
 * Screenshots land in SCRATCH/kanban (override with OUT_DIR).
 */
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { renderPage } from "../gallery/page.mjs";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const OUT =
  process.env.OUT_DIR ||
  "/private/tmp/claude-501/-Users-aixt-panpan-orca-projects-Excalidraw/7c670097-062f-4898-adf8-b4aa5a0baf0d/scratchpad/kanban";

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
const T = { urgent: "tag_urgent" };
const S = { todo: "sts_todo", doing: "sts_doing", done: "sts_done" };

const slugOf = { alpha: "alpha-board", beta: "beta-board", gamma: "gamma-board", delta: "delta-board" };

/* Phase one: the board status. A Kanban column is a status, so the fixture no
   longer needs groups or a separate set of "column tags" — ด่วน stays a plain
   tag, and every card carries its status badge. */
function fixture() {
  const statuses = [
    { id: S.todo, name: "ToDo", color: "rose", order: 0 },
    { id: S.doing, name: "InProgress", color: "blue", order: 1 },
    { id: S.done, name: "Done", color: "teal", order: 2 },
  ];
  const tags = [{ id: T.urgent, name: "ด่วน", color: "amber", order: 0 }];
  const boards = [
    { slug: slugOf.alpha, title: "ผังระบบหลัก", type: "excalidraw", statusId: S.todo, tags: [], updated: "2026-12-10T06:00:00Z" },
    { slug: slugOf.beta, title: "ฐานข้อมูลลูกค้า", type: "drawdb", statusId: S.doing, tags: [], updated: "2026-12-10T11:00:00Z" },
    { slug: slugOf.gamma, title: "โน้ตวางแผน", type: "excalidraw", statusId: S.doing, tags: [], updated: "2026-12-10T09:00:00Z" },
    { slug: slugOf.delta, title: "ผังกระบวนการ", type: "excalidraw", statusId: S.doing, tags: [T.urgent], updated: "2026-12-10T12:00:00Z" },
  ];
  return { statuses, tags, boards, nextTag: 1, log: [], failNext: null, missing: [] };
}

function tagDetail(state, id) {
  return state.tags.find((tag) => tag.id === id) || null;
}

function statusDetail(state, id) {
  return state.statuses.find((status) => status.id === id) || null;
}

function statusView(status) {
  return { id: status.id, name: status.name, color: status.color, order: status.order };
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
  return { id: tag.id, name: tag.name, color: tag.color, order: tag.order, kanban: Boolean(tag.kanban) };
}

function tagView(tag, state) {
  let boardCount = 0;
  for (const board of state.boards) if (board.tags.includes(tag.id)) boardCount += 1;
  return { ...readonlyTag(tag), boardCount };
}

function boardView(state, board) {
  const status = statusDetail(state, board.statusId);
  return {
    id: board.slug,
    title: board.title,
    type: board.type,
    bytes: 4200,
    elements: 12,
    updated: new Date(board.updated || "2026-12-10T08:00:00Z").toISOString(),
    tags: effective(state, board).map((tag) => tag.id),
    tagDetails: effective(state, board),
    statusId: status ? status.id : "",
    statusName: status ? status.name : "",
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
        state.failNext = null;
        json(500, { error: "injected failure" });
        return true;
      }
      return false;
    };

    if (req.method === "GET" && (pathname === "/" || pathname === "/index.html")) {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(state.html);
      return;
    }
    // the catalogue's behaviour module, served as the app serves it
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
      // the real endpoint answers in the statuses' own order
      const ordered = [...state.statuses].sort((a, b) => a.order - b.order);
      json(200, { statuses: ordered.map(statusView) });
      return;
    }
    // the status manager renames, recolors and reorders through one PATCH
    const statusEdit = pathname.match(/^\/api\/rooms\/([^/]+)\/statuses\/([^/]+)$/);
    if (statusEdit && req.method === "PATCH") {
      const body = await readBody(req);
      if (log("PATCH", body)) return;
      const status = state.statuses.find((entry) => entry.id === statusEdit[2]);
      if (!status) return json(404, { error: "status missing" });
      if (typeof body.name === "string" && body.name.trim()) status.name = body.name.trim();
      if (typeof body.color === "string") status.color = body.color;
      if (Array.isArray(body.order)) {
        const known = state.statuses.map((entry) => entry.id);
        const order = body.order.filter((id) => known.includes(id));
        for (const id of known.filter((id) => !order.includes(id)).sort()) order.push(id);
        order.forEach((id, index) => { state.statuses.find((entry) => entry.id === id).order = index; });
      }
      json(200, { status: statusView(status) });
      return;
    }
    if (req.method === "GET" && pathname === "/api/rooms/" + ROOM + "/tags") {
      json(200, { tags: state.tags.map((tag) => tagView(tag, state)) });
      return;
    }
    // the board's whole status: "ย้ายไป…" and a drag both end here
    const boardStatus = pathname.match(/^\/api\/boards\/([^/]+)\/status$/);
    if (boardStatus && req.method === "PUT") {
      const body = await readBody(req);
      if (log("PUT", body)) return;
      const board = state.boards.find((entry) => entry.slug === boardStatus[1]);
      if (!board) return json(404, { error: "board missing" });
      const status = statusDetail(state, body.statusId);
      if (!status) return json(400, { error: 'expected "statusId" to be a status id' });
      board.statusId = status.id;
      json(200, { board: boardView(state, board) });
      return;
    }
    // the tag manager ticks "คอลัมน์" through one PATCH on the room's tag
    const tagEdit = pathname.match(/^\/api\/rooms\/([^/]+)\/tags\/([^/]+)$/);
    if (tagEdit && req.method === "PATCH") {
      const body = await readBody(req);
      if (log("PATCH", body)) return;
      const tag = state.tags.find((entry) => entry.id === tagEdit[2]);
      if (!tag) return json(404, { error: "tag missing" });
      if (typeof body.name === "string" && body.name.trim()) tag.name = body.name.trim();
      if (typeof body.color === "string") tag.color = body.color;
      if (typeof body.kanban === "boolean") tag.kanban = body.kanban;
      json(200, { tag: tagView(tag, state) });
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
    updated: new Date(board.updated || "2026-12-10T08:00:00Z").toISOString(),
    mtime: 1765353600000 + index,
    elements: 12,
    frames: 0,
    weight: "small",
    thumb: false,
    statusId: board.statusId,
    statusName: statusDetail(state, board.statusId)?.name || "",
    tagDetails: effective(state, board),
  }));
  const catalogue = {
    rooms: [{ id: ROOM, name: "ห้องทดสอบ", color: "violet", everyone: true, role: "owner", boardCount: entries.length }],
    roomId: ROOM,
    tags: state.tags.map((tag) => tagView(tag, state)),
    statuses: [...state.statuses].sort((a, b) => a.order - b.order).map(statusView),
    canEditStatuses: true,
    canEditTags: true,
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
  const sections = () =>
    cdp.evaluate(`(() => [...document.querySelectorAll(".board-section")].map((s) => ({
      key: s.dataset.frame || "",
      kind: s.dataset.sectionKind,
      name: s.dataset.name || "",
      hidden: s.hidden,
      count: Number(s.querySelector(".sect-count")?.textContent || 0),
      width: Math.round(s.getBoundingClientRect().width),
    })))()`);
  const slugsIn = (key) =>
    cdp.evaluate(`[...document.querySelectorAll('.board-section[data-frame="${key}"] .card:not([hidden])')].map((c) => c.dataset.slug)`);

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
          keys: () => [...document.querySelectorAll(".board-section")].map((s) => s.dataset.frame),
          visibleSlugs: () => [...new Set([...document.querySelectorAll(".card:not([hidden])")].map((c) => c.dataset.slug))],
          drag: (slug, fromSel, toSel) => {
            const from = document.querySelector(fromSel);
            const to = document.querySelector(toSel);
            if (!from || !to) return { ok: false, why: "column missing" };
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
            if (!from || !to) return { ok: false, why: "column missing" };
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
          // A real drop lands on whatever is under the pointer, not only on a
          // column header: this aims at the empty space below the last card.
          dropAt: (slug, fromSel, toSel, viewportRatio) => {
            const from = document.querySelector(fromSel);
            const to = document.querySelector(toSel);
            if (!from || !to) return { ok: false, why: "column missing" };
            const card = from.querySelector('.card[data-slug="' + slug + '"]');
            if (!card) return { ok: false, why: "card missing" };
            const box = to.getBoundingClientRect();
            const x = box.left + box.width / 2;
            const y = Math.round(window.innerHeight * viewportRatio);
            const hit = document.elementFromPoint(x, y);
            if (!hit) return { ok: false, why: "nothing at the drop point", x, y };
            const section = hit.closest(".board-section");
            const dt = new DataTransfer();
            card.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: dt }));
            hit.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: dt }));
            const highlighted = Boolean(section && section.classList.contains("drop-target"));
            hit.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
            card.dispatchEvent(new DragEvent("dragend", { bubbles: true, cancelable: true, dataTransfer: dt }));
            return {
              ok: true,
              x,
              y,
              viewport: window.innerHeight,
              columnBottom: Math.round(box.bottom),
              columnHeight: Math.round(box.height),
              column: section ? section.dataset.frame : null,
              hit: hit.className || hit.tagName,
              highlighted,
            };
          },
          contrast: (selector, backdrop) => {
            const el = document.querySelector(selector);
            const box = backdrop ? document.querySelector(backdrop) : el.parentElement;
            if (!el || !box) return null;
            const parse = (value) => (String(value).match(/[\\d.]+/g) || []).map(Number).slice(0, 3);
            const lum = (rgb) => {
              const parts = rgb.map((v) => {
                const c = v / 255;
                return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
              });
              return 0.2126 * parts[0] + 0.7152 * parts[1] + 0.0722 * parts[2];
            };
            const a = lum(parse(getComputedStyle(el).color));
            const b = lum(parse(getComputedStyle(box).backgroundColor));
            const [hi, lo] = [a, b].sort((x, y) => y - x);
            return { fg: getComputedStyle(el).color, bg: getComputedStyle(box).backgroundColor, contrast: Number(((hi + 0.05) / (lo + 0.05)).toFixed(2)) };
          },
        };
      `,
    });
    await cdp.viewport(1440, 900);
    await cdp.mediaScheme("light");
    await cdp.navigate(base + "/index.html");
    try { await cdp.waitFor(BOOT, { label: "catalogue rendered" }); } catch (e) { console.log('DBG', state.missing.join(','), cdp.consoleErrors.slice(-3).join(' / ')); throw e; }
    await cdp.waitFor(`document.querySelectorAll("#tag-chips .tag-filter-chip").length >= 1`, {
      label: "tags loaded",
    });

    /* ------------------------------- a stored "none" falls back to สถานะ */
    await cdp.evaluate(`localStorage.setItem("boards-group-by:${ROOM}", "none")`);
    await cdp.reload();
    await cdp.waitFor(BOOT, { label: "catalogue reloaded" });
    try {
      await cdp.waitFor(`document.querySelectorAll('.board-section[data-section-kind="status"]').length === 3`, {
        label: "status sections after legacy none",
      });
      // readGroupBy ignores anything but "status"/"tag", so the stale key just
      // stops mattering; nothing has to rewrite storage during boot
      await cdp.waitFor(`document.querySelector('#groupby [data-groupby="status"]').getAttribute("aria-checked") === "true"`, {
        label: "legacy None read as สถานะ",
      });
    } catch (e) {
      console.log('DBG', state.missing.join(','), JSON.stringify(await cdp.evaluate(`({ secs: [...document.querySelectorAll('.board-section')].map((s) => s.dataset.frame + ':' + s.dataset.sectionKind), stored: localStorage.getItem('boards-group-by:${ROOM}')  })`)).slice(0, 400));
      throw e;
    }
    const legacyBy = await cdp.evaluate(`({
      noneButton: Boolean(document.querySelector('#groupby [data-groupby="none"]')),
      status: document.querySelector('#groupby [data-groupby="status"]').getAttribute("aria-checked"),
      stored: localStorage.getItem("boards-group-by:${ROOM}"),
      sections: document.querySelectorAll('.board-section[data-section-kind="status"]').length,
    })`);
    check(
      "layout: a stored ไม่จัดกลุ่ม reads as สถานะ",
      legacyBy.noneButton === false && legacyBy.status === "true" && legacyBy.stored === "none" && legacyBy.sections === 3,
      JSON.stringify(legacyBy),
    );

    /* ------------------------------------------ layout switch and the 4th view */
    // สถานะ is the default axis; Kanban keeps its status columns.
    await cdp.click(`.view-btn[data-view="kanban"]`);
    await cdp.waitFor(`document.body.dataset.view === "kanban"`, { label: "kanban view" });
    await cdp.waitFor(`document.querySelectorAll('.board-section[data-section-kind="status"]').length === 3`, {
      label: "status columns",
    });
    const kanbanStatusCols = await cdp.evaluate(`({
      groupby: document.querySelector('#groupby [data-groupby="status"]').getAttribute("aria-checked"),
      tag: document.querySelector('#groupby [data-groupby="tag"]').getAttribute("aria-checked"),
      view: document.querySelector('.view-btn[data-view="kanban"]').getAttribute("aria-checked"),
      storedView: localStorage.getItem("boards-view"),
      sections: document.querySelectorAll('.board-section[data-section-kind="status"]').length,
    })`);
    check(
      "layout: the 4th view keeps สถานะ with its status columns",
      kanbanStatusCols.groupby === "true" && kanbanStatusCols.tag === "false" && kanbanStatusCols.view === "true" &&
        kanbanStatusCols.storedView === "kanban" && kanbanStatusCols.sections === 3,
      JSON.stringify(kanbanStatusCols),
    );

    // Tag remains the other axis and gives the Kanban tag columns.
    await cdp.click(`#groupby [data-groupby="tag"]`);
    // in Kanban only a tag flagged as a column gets a frame, and ด่วน is a
    // plain label here (the tag manager section below flags it and gets its
    // frame then); ไม่มี tag always stands
    await cdp.waitFor(`document.querySelectorAll('.board-section[data-section-kind="tag"]').length === 1`, {
      label: "tag columns",
    });
    const tagAxis = await cdp.evaluate(`({
      groupby: document.querySelector('#groupby [data-groupby="tag"]').getAttribute("aria-checked"),
      storedBy: localStorage.getItem("boards-group-by:${ROOM}"),
    })`);
    check(
      "layout: Tag switches Kanban to tag columns and is remembered",
      tagAxis.groupby === "true" && tagAxis.storedBy === "tag",
      JSON.stringify(tagAxis),
    );

    const tagCols = await sections();
    check(
      "columns by tag: a plain tag gets no column, so ไม่มี tag holds every board",
      tagCols.length === 1 && tagCols[0].key === "__notag__" && tagCols[0].count === 4,
      JSON.stringify(tagCols.map((col) => [col.key, col.name, col.count])),
    );
    // ...but a tag flagged as a column does get its frame. The box lives in the
    // tag manager, so the helper opens it, ticks the box and closes it again.
    const toggleUrgentColumn = async (on) => {
      const open = await cdp.evaluate(`(() => document.getElementById("tag-manage") && document.getElementById("tag-manage").getAttribute("aria-expanded"))()`);
      if (open !== "true") await cdp.click("#tag-manage");
      await cdp.waitFor(`document.querySelector('.tag-row[data-tag-id="${T.urgent}"] .tag-row-kanban input') !== null`, { label: "tag manager open" });
      // a collapsed Kanban card clips the manager, so a mouse click would miss
      // the box; a real click() on the input still runs the change handler
      await cdp.evaluate(`(() => {
        const box = document.querySelector('.tag-row[data-tag-id="${T.urgent}"] .tag-row-kanban input');
        if (box.checked !== ${on}) box.click();
      })()`);
      await cdp.waitFor(`document.querySelector('.tag-row[data-tag-id="${T.urgent}"] .tag-row-kanban input').checked === ${on}`, { label: `ด่วน column ticked ${on}` });
    };
    await toggleUrgentColumn(true);
    await cdp.waitFor(`document.querySelectorAll('.board-section[data-section-kind="tag"]').length === 2`, {
      label: "tag column once flagged",
    });
    const flagged = await sections();
    check(
      "columns by tag: flagging ด่วน as a column brings its frame back with its board",
      flagged.length === 2 && flagged[0].key === "tag:" + T.urgent && flagged[0].count === 1 &&
        flagged[1].key === "__notag__" && flagged[1].count === 3,
      JSON.stringify(flagged.map((col) => [col.key, col.count])),
    );
    await toggleUrgentColumn(false);
    await cdp.waitFor(`document.querySelectorAll('.board-section[data-section-kind="tag"]').length === 1`, {
      label: "tag column unflagged",
    });
    await toggleUrgentColumn(true);
    await cdp.waitFor(`document.querySelectorAll('.board-section[data-section-kind="tag"]').length === 2`, {
      label: "tag column flagged again",
    });
    const cardShape = await cdp.evaluate(`(() => {
      const card = document.querySelector('.board-section[data-frame="tag:${T.urgent}"] .card[data-slug="${slugOf.delta}"]');
      return {
        title: card.querySelector(".card-head h2")?.textContent,
        badge: card.querySelector(".type-badge")?.textContent,
        chips: [...card.querySelectorAll(".tag-chips .tag-chip")].map((c) => c.dataset.name),
        status: card.querySelector(".status-chip")?.dataset.name,
        preview: Boolean(card.querySelector("a.shot")),
        open: Boolean(card.querySelector(".actions .primary")),
        move: Boolean(card.querySelector("button.card-menu-btn")),
        height: Math.round(card.getBoundingClientRect().height),
      };
    })()`);
    check(
      "compact card: title, type badge, status badge, preview, open link, chips and the move menu",
      cardShape.title === "ผังกระบวนการ" &&
        cardShape.badge === "Excalidraw" &&
        cardShape.chips.includes("ด่วน") &&
        cardShape.status === "InProgress" &&
        cardShape.preview &&
        cardShape.open &&
        cardShape.move &&
        cardShape.height <= 190,
      JSON.stringify(cardShape),
    );
    check(
      "board with a tag appears under that tag's column only",
      (await slugsIn("tag:" + T.urgent)).includes(slugOf.delta) &&
        !(await slugsIn("__notag__")).includes(slugOf.delta),
      JSON.stringify({ urgent: await slugsIn("tag:" + T.urgent), none: await slugsIn("__notag__") }),
    );

    // the manager is a dialog; Escape closes it before the axis switch is
    // reachable again
    await cdp.evaluate(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
    await cdp.waitFor(`document.getElementById("tag-modal").hidden === true`, { label: "tag manager closed" });

    /* ----------------------------------------------------- back to status */
    // the status axis comes first: one column per status, in order, and a
    // drag writes the board's whole status in one PUT
    await cdp.click(`#groupby [data-groupby="status"]`);
    await cdp.waitFor(`document.querySelectorAll('.board-section[data-section-kind="status"]').length === 3`, {
      label: "status columns",
    });
    const statusCols = await sections();
    check(
      "columns by สถานะ: one per status in order, and no ไม่มีสถานะ column",
      statusCols.length === 3 &&
        statusCols[0].key === S.todo &&
        statusCols[1].key === S.doing &&
        statusCols[2].key === S.done &&
        !statusCols.some((col) => col.name === "ไม่มีสถานะ"),
      JSON.stringify(statusCols.map((col) => [col.key, col.name, col.count])),
    );
    check(
      "columns by สถานะ: every board sits in its one status column",
      (await slugsIn(S.todo)).join() === [slugOf.alpha].join() &&
        (await slugsIn(S.doing)).length === 3 &&
        (await slugsIn(S.done)).length === 0,
      JSON.stringify({ todo: await slugsIn(S.todo), doing: await slugsIn(S.doing), done: await slugsIn(S.done) }),
    );
    const order = await slugsIn(S.doing);
    check(
      "order: most recently updated first inside a column",
      JSON.stringify(order) === JSON.stringify([slugOf.delta, slugOf.beta, slugOf.gamma]),
      JSON.stringify(order),
    );

    // A short/empty column is the hard case: the drop point is 80% down the
    // viewport, well below the last card, so only a column that is as tall as
    // the viewport (or the scroll area) can catch it.
    const doneBox = await cdp.evaluate(`(() => {
      const box = document.querySelector('.board-section[data-frame="${S.done}"]').getBoundingClientRect();
      return { top: Math.round(box.top), bottom: Math.round(box.bottom), height: Math.round(box.height), viewport: window.innerHeight };
    })()`);
    const bottomDrop = await cdp.evaluate(
      `__t.dropAt("${slugOf.gamma}", '.board-section[data-frame="${S.doing}"]', '.board-section[data-frame="${S.done}"]', 0.8)`,
    );
    await sleep(200);
    check(
      "kanban: the empty Done column reaches the bottom of the viewport",
      doneBox.bottom >= Math.round(doneBox.viewport * 0.8),
      JSON.stringify(doneBox),
    );
    check(
      "kanban: a drop at 80% viewport height lands in the empty column and writes its status",
      Boolean(bottomDrop.ok) &&
        bottomDrop.column === S.done &&
        bottomDrop.highlighted === true &&
        state.boards.find((board) => board.slug === slugOf.gamma).statusId === S.done &&
        log().filter((entry) => entry.method === "PUT" && entry.path === `/api/boards/${slugOf.gamma}/status`).length === 1,
      JSON.stringify(bottomDrop),
    );
    await cdp.quiet();
    await cdp.screenshot(path.join(OUT, "02-desktop-by-status.png"));

    // the rail starts expanded, so the first click collapses it and the next
    // one brings it back
    await cdp.evaluate(`document.getElementById("side-collapse").click()`);
    await cdp.waitFor(`document.documentElement.dataset.side === "collapsed"`, { label: "sidebar collapsed" });
    await cdp.evaluate(`document.getElementById("side-collapse").click()`);
    await cdp.waitFor(`document.documentElement.dataset.side !== "collapsed"`, { label: "sidebar expanded" });
    await sleep(260);
    await cdp.quiet();
    await cdp.screenshot(path.join(OUT, "08-sidebar-expanded.png"));
    await cdp.evaluate(`document.getElementById("side-collapse").click()`);
    await cdp.waitFor(`document.documentElement.dataset.side === "collapsed"`, { label: "sidebar collapsed again" });
    await cdp.reload();
    await cdp.waitFor(BOOT, { label: "reload with collapsed sidebar" });
    await sleep(120);
    const persisted = await cdp.evaluate(`(() => ({
      side: document.documentElement.dataset.side,
      width: Math.round(document.querySelector(".side").getBoundingClientRect().width),
      name: getComputedStyle(document.querySelector(".room-row-name")).display,
    }))()`);
    check(
      "sidebar: the rail survives a reload and leaves room names hidden",
      persisted.side === "collapsed" && persisted.width === 56 && persisted.name === "none",
      JSON.stringify(persisted),
    );
    await cdp.evaluate(`document.getElementById("side-collapse").click()`);
    await cdp.waitFor(`document.documentElement.dataset.side !== "collapsed"`, { label: "sidebar expanded after reload" });
    await sleep(260);

    /* ---------------------------------------------------- drag by status */
    // status writes persist in this room, so earlier steps may already have
    // left gamma in Done: drag it out first, then back, and keep the writes plain
    const gammaNow = () =>
      cdp.evaluate(`document.querySelector('.card[data-slug="${slugOf.gamma}"]')?.closest('.board-section')?.dataset.frame ?? ""`);
    let gammaFrom = await gammaNow();
    if (gammaFrom === S.done) {
      await cdp.evaluate(
        `__t.drag("${slugOf.gamma}", '.board-section[data-frame="${S.done}"]', '.board-section[data-frame="${S.doing}"]')`,
      );
      await cdp.waitFor(`document.querySelector('.board-section[data-frame="${S.doing}"] .card[data-slug="${slugOf.gamma}"]') !== null`, {
        label: "gamma back in InProgress",
      });
      gammaFrom = await gammaNow();
      const beforeCount = log().length;
      // the two writes below are the only ones this check counts
      globalThis.__dragLogStart = beforeCount;
    }
    check(
      "drag by status: there is a board to drag from a status column",
      gammaFrom !== "" && gammaFrom !== S.done,
      JSON.stringify(gammaFrom),
    );
    await cdp.evaluate(
      `__t.drag("${slugOf.gamma}", '.board-section[data-frame="${gammaFrom}"]', '.board-section[data-frame="${S.done}"]')`,
    );
    await cdp.waitFor(`document.querySelector('.board-section[data-frame="${S.done}"] .card[data-slug="${slugOf.gamma}"]') !== null`, {
      label: "status drop applied",
    });
    const statusPuts = log()
      .slice(globalThis.__dragLogStart ?? 0)
      .filter((entry) => entry.method === "PUT" && entry.path === `/api/boards/${slugOf.gamma}/status`);
    check(
      "drag by status: dropping writes the board's status once",
      statusPuts.length === 1 &&
        statusPuts[0].body.statusId === S.done &&
        state.boards.find((board) => board.slug === slugOf.gamma).statusId === S.done,
      JSON.stringify(statusPuts.map((entry) => entry.body)),
    );
    const badgeAfterDrop = await cdp.evaluate(`(() => {
      const chip = document.querySelector('.board-section[data-frame="${S.done}"] .card[data-slug="${slugOf.gamma}"] .status-chip');
      return chip ? { name: chip.dataset.name, role: chip.dataset.role, tag: chip.tagName } : null;
    })()`);
    check(
      "drag by status: the moved card's badge follows its status",
      Boolean(badgeAfterDrop) && badgeAfterDrop.name === "Done" && badgeAfterDrop.tag === "BUTTON" &&
        badgeAfterDrop.role === "status-trigger",
      JSON.stringify(badgeAfterDrop),
    );

    /* -------------------------------------------------------------- by tag */
    // ด่วน was flagged as a column above and never unflagged on the server, so
    // the tag axis still shows exactly its frame and ไม่มี tag
    await cdp.click(`#groupby [data-groupby="tag"]`);
    await cdp.waitFor(`document.querySelectorAll('.board-section[data-section-kind="tag"]').length === 2`, {
      label: "back to tag columns",
    });

    // a status drag is the only drag: the status is a board's whole state, so
    // the Tag view is read-only and a drop there writes nothing. The status of
    // a card can still change from its own badge (see the badge section).
    const tagsSnapshot = JSON.stringify(state.boards.map((board) => board.tags));
    const dragRefused = await cdp.evaluate(`__t.drag("${slugOf.delta}", '.board-section[data-frame="tag:${T.urgent}"]', '.board-section[data-frame="__notag__"]')`);
    await sleep(250);
    check(
      "drop in the Tag view: nothing moves, no tag is written",
      dragRefused.ok === true &&
        JSON.stringify(state.boards.map((board) => board.tags)) === tagsSnapshot &&
        !wrote("POST", `/api/boards/${slugOf.delta}/tags`) &&
        !wrote("DELETE", `/api/boards/${slugOf.delta}/tags`) &&
        Boolean(await cdp.evaluate(`document.querySelector('.board-section[data-frame="tag:${T.urgent}"] .card[data-slug="${slugOf.delta}"]') !== null`)),
      JSON.stringify({ drag: dragRefused, log: log().slice(-3) }),
    );

    /* ------------------------------------------------------- ย้ายไป… menu */
    // the touch/keyboard twin of a drop on the status axis: one row per other
    // status, and nothing for "no status" — every board has one now
    const openKanbanMenu = async (sectionKey, slug) => {
      // the Tag-view menu steps below left delta's menu open, and one trigger
      // press on an open menu would read as an outside press and close it
      if (!(await cdp.evaluate("document.getElementById('card-menu').hidden"))) {
        await cdp.evaluate(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
        await cdp.waitFor("document.getElementById('card-menu').hidden === true", { label: "card menu closed" });
      }
      await cdp.click(`.board-section[data-frame="${sectionKey}"] .card[data-slug="${slug}"] button.card-menu-btn`);
      await cdp.waitFor("document.getElementById('card-menu').hidden === false", { label: "card menu open" });
      await cdp.click('#card-menu [data-action="open-status"]');
      await cdp.waitFor("document.getElementById('card-menu').dataset.view === 'status'", { label: "status picker" });
    };
    // the Tag view is read-only: no tag is written by dragging, but the card
    // menu still offers the board's own move — a touch or keyboard user has
    // no drag, and a status is a board field, not a column
    await cdp.click(`.board-section[data-frame="tag:${T.urgent}"] .card[data-slug="${slugOf.delta}"] button.card-menu-btn`);
    await cdp.waitFor("document.getElementById('card-menu').hidden === false", { label: "tag-view card menu" });
    const tagMenuActions = await cdp.evaluate(`[...document.querySelectorAll('#card-menu [data-action]')].map((row) => row.dataset.action)`);
    check(
      "card menu in the Tag view: ย้ายไปสถานะ is offered, the column picker is not",
      // the move is offered in every view (a card menu is the touch and
      // keyboard way in), but the column picker only exists in the status view
      tagMenuActions.includes("open-status") && !tagMenuActions.includes("commit-status"),
      JSON.stringify(tagMenuActions),
    );
    await cdp.evaluate(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
    await cdp.click(`#groupby [data-groupby="status"]`);
    await cdp.waitFor(`document.querySelectorAll('.board-section[data-section-kind="status"]').length === 3`, {
      label: "status columns again",
    });
    // the menu follows the board, so it opens from Done and offers the other two
    await cdp.waitFor(`document.querySelector('.board-section[data-frame="${S.done}"] .card[data-slug="${slugOf.gamma}"]') !== null`, { label: "gamma in Done" });
    // every board has a status now, so the menu opens from the board's own
    // column and offers the other two: one row per status, and no "clear" row
    const gammaFrame = await cdp.evaluate(
      `document.querySelector('.card[data-slug="${slugOf.gamma}"]')?.closest('.board-section')?.dataset.frame ?? ""`,
    );
    await openKanbanMenu(gammaFrame, slugOf.gamma);
    // the picker lists every status and ticks the one the board is in (a
    // radio idiom), so the move it offers is "the other two"
    const doneRows = await cdp.evaluate(
      `[...document.querySelectorAll('#card-menu [data-action="commit-status"]')].map((b) => [b.dataset.value, b.getAttribute('aria-checked')])`,
    );
    const doneOptions = doneRows.filter(([, checked]) => checked === "false").map(([value]) => value);
    check(
      "ย้ายไปสถานะ: the menu follows the badge drag and offers the other statuses",
      gammaFrame === S.done &&
        doneRows.length === 3 &&
        doneOptions.length === 2 &&
        doneOptions.includes(S.todo) &&
        doneOptions.includes(S.doing) &&
        doneRows.some(([value, checked]) => value === S.done && checked === "true"),
      JSON.stringify(doneRows),
    );
    const gammaPutsBefore = log().filter((entry) => entry.path === `/api/boards/${slugOf.gamma}/status`).length;
    // the row commits on its press settling (see cardMenuRow), so drive a real
    // pointer at the row's centre, as test-tags-ui does for the same menu
    const todoRowAt = await cdp.evaluate(`(() => {
      const box = document.querySelector('#card-menu [data-action="commit-status"][data-value="${S.todo}"]').getBoundingClientRect();
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    })()`);
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
      await cdp.send("Input.dispatchMouseEvent", {
        type,
        x: todoRowAt.x,
        y: todoRowAt.y,
        button: type === "mouseMoved" ? "none" : "left",
        buttons: type === "mousePressed" ? 1 : 0,
        clickCount: 1,
      });
      await sleep(40);
    }
    await cdp.waitFor(`document.querySelector('.board-section[data-frame="${S.todo}"] .card[data-slug="${slugOf.gamma}"]') !== null`, {
      label: "menu moved status",
    });
    check(
      "ย้ายไปสถานะ: choosing a status writes it once",
      state.boards.find((board) => board.slug === slugOf.gamma).statusId === S.todo &&
        log().filter((entry) => entry.path === `/api/boards/${slugOf.gamma}/status`).length === gammaPutsBefore + 1,
      JSON.stringify(state.boards.find((board) => board.slug === slugOf.gamma).statusId),
    );
    await cdp.click(`#groupby [data-groupby="tag"]`);
    await cdp.waitFor(`document.querySelectorAll('.board-section[data-section-kind="tag"]').length === 2`, {
      label: "tag columns again",
    });

    /* -------------------------------------------------------------- filters */
    await cdp.evaluate(`(() => {
      const input = document.getElementById("q");
      input.value = "ฐาน";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    await cdp.waitFor(`__t.visibleSlugs().length === 1 && __t.visibleSlugs()[0] === "${slugOf.beta}"`, { label: "search filter" });
    const filteredCols = await sections();
    check(
      "filters: search still narrows the room while Kanban keeps its columns",
      filteredCols.length === 2 && filteredCols.every((col) => !col.hidden),
      JSON.stringify(filteredCols.map((col) => [col.name, col.count, col.hidden])),
    );
    await cdp.evaluate(`(() => {
      const input = document.getElementById("q");
      input.value = "";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    await cdp.waitFor(`__t.visibleSlugs().length === 4`, { label: "search cleared" });

    await cdp.click(`#type-filter .type-btn[data-type="drawdb"]`);
    await cdp.waitFor(`__t.visibleSlugs().length === 1 && __t.visibleSlugs()[0] === "${slugOf.beta}"`, { label: "type filter" });
    check("filters: the type filter still applies", true);
    await cdp.click(`#type-filter .type-btn[data-type="all"]`);
    await cdp.waitFor(`__t.visibleSlugs().length === 4`, { label: "type cleared" });

    // no drop in the read-only Tag view cleared it, so d่วน stays exactly the
    // one board it started on
    await cdp.click(`#tag-chips .tag-filter-chip[data-tag="${T.urgent}"]`);
    await cdp.waitFor(`__t.visibleSlugs().length === 1`, { label: "tag filter" });
    const tagFiltered = (await cdp.evaluate(`__t.visibleSlugs()`)).sort();
    check(
      "filters: the tag filter still applies to a board's own tags",
      JSON.stringify(tagFiltered) === JSON.stringify([slugOf.delta]),
      JSON.stringify(tagFiltered),
    );
    await cdp.click(`#tag-chips .tag-filter-chip[data-tag="all"]`);
    await cdp.waitFor(`__t.visibleSlugs().length === 4`, { label: "tag filter cleared" });

    /* ------------------------------------------------- the tag manager */
    // a status is not a tag: its ORDER is the column order, edited in the status
    // manager, and the tag manager lists only the room's tags
    await cdp.click("#tag-manage");
    await cdp.waitFor(`!document.getElementById("tag-modal").hidden`, { label: "tag manager open" });
    const manager = await cdp.evaluate(`({
      tags: [...document.querySelectorAll("#tag-list .tag-row[data-tag-id]")].map((row) => row.dataset.tagId),
      statuses: document.querySelectorAll("#tag-list .status-row-item").length,
    })`);
    check(
      "tag manager: lists the room's tags and none of its statuses",
      manager.tags.length === 1 && manager.tags[0] === T.urgent && manager.statuses === 0,
      JSON.stringify(manager),
    );
    await cdp.screenshot(path.join(OUT, "04-tag-manager.png"));
    await cdp.click("#tag-close");
    await cdp.waitFor(`document.getElementById("tag-modal").hidden`, { label: "tag manager closed" });

    // the status manager owns the columns: an order move repaints the Kanban
    await cdp.click(`#groupby [data-groupby="status"]`);
    await cdp.waitFor(`document.querySelectorAll('.board-section[data-section-kind="status"]').length === 3`, {
      label: "status columns for the manager",
    });
    await cdp.click("#status-manage");
    await cdp.waitFor(`!document.getElementById("status-modal").hidden`, { label: "status manager open" });
    await cdp.click(`#status-list .status-row-item[data-status-id="${S.done}"] [data-status-act="up"]`);
    await cdp.waitFor(`JSON.stringify(__t.keys()) === JSON.stringify(["${S.todo}", "${S.done}", "${S.doing}"])`, {
      label: "column order after moving Done up",
    });
    check(
      "status manager: reordering statuses reorders the columns",
      Boolean(log().find((entry) => entry.method === "PATCH" && entry.path === `/api/rooms/${ROOM}/statuses/${S.done}`)),
      JSON.stringify(log().filter((entry) => entry.path.includes("/statuses/")).slice(-1)),
    );
    await cdp.click("#status-close");
    await cdp.waitFor(`document.getElementById("status-modal").hidden`, { label: "status manager closed" });
    // the drag chrome below belongs to the status axis, the only axis a card
    // can move along; with room for more columns to the right
    await cdp.click(`#groupby [data-groupby="status"]`);
    await cdp.waitFor(`document.querySelectorAll('.board-section[data-section-kind="status"]').length === 3`, {
      label: "status columns for the rest",
    });
    // auto-scroll needs a strip wider than its columns; a 1440px page holds
    // three 280px statuses, so the drag chrome is exercised on a phone-width
    // viewport, where the Kanban strip scrolls
    await cdp.viewport(390, 844);
    await cdp.waitFor(`window.innerWidth < 500`, { label: "narrow viewport" });
    await cdp.click(`#groupby [data-groupby="status"]`);
    await cdp.waitFor(`document.querySelectorAll('.board-section[data-section-kind="status"]').length === 3`, {
      label: "status columns for the drag chrome",
    });
    const stripRoom = await cdp.evaluate(`(() => {
      const strip = document.getElementById("sections");
      return strip.scrollWidth - strip.clientWidth;
    })()`);
    check("drag: the strip has a column past the right edge to scroll to", stripRoom > 0, String(stripRoom));

    // the drop highlight on the column being dragged to, on that same strip
    await cdp.evaluate(`window.__t.dragBegin("${slugOf.alpha}", '.board-section[data-frame="${S.todo}"]', '.board-section[data-frame="${S.done}"]')`);
    await cdp.waitFor(`document.querySelector('.board-section[data-frame="${S.done}"]').classList.contains("drop-target")`, {
      label: "drop highlight",
    });
    await cdp.quiet();
    await cdp.screenshot(path.join(OUT, "03-during-drag.png"));
    const autoScroll = await cdp.evaluate(`(() => {
      const strip = document.getElementById("sections");
      strip.scrollLeft = 0;
      const held = window.__heldDrag;
      const box = strip.getBoundingClientRect();
      for (let i = 0; i < 40; i += 1) {
        strip.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: held.dt, clientX: box.right - 6, clientY: box.top + 60 }));
      }
      return { left: strip.scrollLeft, max: strip.scrollWidth - strip.clientWidth };
    })()`);
    check(
      "drag: the board area auto-scrolls near its right edge",
      autoScroll.max > 0 && autoScroll.left > 0,
      JSON.stringify(autoScroll),
    );
    await cdp.evaluate(`__t.dragCancel()`);
    await cdp.waitFor(`document.querySelector(".board-section.drop-target") === null`, { label: "highlight cleared" });
    await cdp.evaluate(`document.getElementById("sections").scrollLeft = 0`);
    await cdp.viewport(1440, 900);
    await cdp.waitFor(`window.innerWidth > 900`, { label: "wide viewport again" });
    // a resize moves the header bars, and the toggle may have landed under
    // something on the phone layout: aim again from a settled page
    await sleep(300);
    await cdp.evaluate(`document.getElementById("theme-toggle").click()`);
    await cdp.waitFor(`document.documentElement.dataset.theme === "dark"`, { label: "dark theme" });

    /* ------------------------------------------------------------ dark mode */
    // on the status axis, where the drag section left the page
    const darkRead = await cdp.evaluate(`({
      header: __t.contrast('.board-section[data-frame="${S.done}"] .sect-head h2', '.board-section[data-frame="${S.done}"]'),
      title: __t.contrast('.board-section[data-frame="${S.todo}"] .card-head h2'),
    })`);
    check(
      "dark mode: column headers and card titles stay readable",
      darkRead.header && darkRead.header.contrast >= 4.5 && darkRead.title && darkRead.title.contrast >= 4.5,
      JSON.stringify(darkRead),
    );
    await cdp.quiet();
    await cdp.screenshot(path.join(OUT, "06-dark.png"));
    await cdp.evaluate(`document.getElementById("side-collapse").click()`);
    await cdp.waitFor(`document.documentElement.dataset.side === "collapsed"`, { label: "dark sidebar collapsed" });
    await sleep(240);
    await cdp.quiet();
    await cdp.screenshot(path.join(OUT, "09-sidebar-dark-collapsed.png"));
    await cdp.evaluate(`document.getElementById("side-collapse").click()`);
    await cdp.waitFor(`document.documentElement.dataset.side !== "collapsed"`, { label: "dark sidebar expanded" });
    await sleep(240);
    await cdp.quiet();
    await cdp.screenshot(path.join(OUT, "10-sidebar-dark-expanded.png"));
    await cdp.evaluate(`document.getElementById("theme-toggle").click()`);
    await cdp.waitFor(`document.documentElement.dataset.theme === "light"`, { label: "light theme" });

    /* --------------------------------------------------------------- mobile */
    await cdp.viewport(390, 844);
    await cdp.reload();
    await cdp.waitFor(BOOT, { label: "mobile reload" });
    await cdp.waitFor(`document.body.dataset.view === "kanban"`, { label: "kanban remembered" });
    // the axis is remembered too: the status manager above left สถานะ selected
    await cdp.waitFor(`document.querySelectorAll('.board-section[data-section-kind="status"]').length === 3`, {
      label: "mobile columns",
    });
    const mobileSidebar = await cdp.evaluate(`(() => ({
      collapse: getComputedStyle(document.getElementById("side-collapse")).display,
      sideWidth: Math.round(document.querySelector(".side").getBoundingClientRect().width),
      toggle: getComputedStyle(document.getElementById("side-toggle")).display,
      stored: localStorage.getItem("boards-sidebar"),
    }))()`);
    check(
      "mobile 390px: the drawer stays a drawer with no desktop collapse control",
      mobileSidebar.collapse === "none" && mobileSidebar.toggle !== "none" && mobileSidebar.sideWidth > 200,
      JSON.stringify(mobileSidebar),
    );
    const mobile = await cdp.evaluate(`(() => {
      const strip = document.getElementById("sections");
      const col = document.querySelector(".board-section");
      return {
        width: Math.round(col.getBoundingClientRect().width),
        viewport: window.innerWidth,
        scrollWidth: strip.scrollWidth,
        clientWidth: strip.clientWidth,
        snap: getComputedStyle(strip).scrollSnapType,
        align: getComputedStyle(col).scrollSnapAlign,
        pageOverflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    })()`);
    check(
      "mobile 390px: columns are 85vw with horizontal scroll snap and no page overflow",
      Math.abs(mobile.width - Math.round(mobile.viewport * 0.85)) <= 2 &&
        mobile.scrollWidth > mobile.clientWidth &&
        /x/.test(mobile.snap) &&
        mobile.align === "start" &&
        mobile.pageOverflow <= 1,
      JSON.stringify(mobile),
    );
    await cdp.quiet();
    await cdp.screenshot(path.join(OUT, "05-mobile.png"));
    await cdp.viewport(1440, 900);
    await cdp.waitFor(`window.innerWidth > 900`, { label: "desktop viewport for the final checks" });
    await sleep(250);

    check("console: every request the page made has a route", state.missing.length === 0, state.missing.join(", "));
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
  console.error(error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
