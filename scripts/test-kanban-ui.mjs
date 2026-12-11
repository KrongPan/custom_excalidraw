#!/usr/bin/env node
/**
 * Headless browser test for the Kanban catalogue layout: the fourth view
 * button, columns by กลุ่ม and by Tag, per-room column tags, compact cards,
 * dragging between columns, the touch/keyboard ย้ายไป… menu, filters and the
 * narrow/dark renderings.
 *
 * It renders the real catalogue page with gallery/page.mjs, serves it beside a
 * small in-memory stub of the documented tag API, and drives headless Chrome
 * over CDP — the same harness style as test-catalog-groups.mjs.
 *
 * Usage: node scripts/test-kanban-ui.mjs
 * Needs: node 22+ (global WebSocket), a local Chrome. Exits non-zero on failure.
 * Screenshots land in SCRATCH/kanban (override with OUT_DIR).
 */
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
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
const G1 = "grp_design";
const G2 = "grp_research";
const T = { todo: "tag_todo", doing: "tag_doing", done: "tag_done", urgent: "tag_urgent" };

const slugOf = { alpha: "alpha-board", beta: "beta-board", gamma: "gamma-board", delta: "delta-board" };

function fixture() {
  const tags = [
    { id: T.todo, name: "ToDo", color: "rose", order: 0, kanban: true },
    { id: T.doing, name: "InProgress", color: "blue", order: 1, kanban: true },
    { id: T.done, name: "Done", color: "teal", order: 2, kanban: true },
    { id: T.urgent, name: "ด่วน", color: "amber", order: 3, kanban: false },
  ];
  const groups = [
    { id: G1, name: "งานออกแบบ", color: "violet", tags: [T.done] },
    { id: G2, name: "งานวิจัย", color: "teal", tags: [] },
  ];
  const boards = [
    { slug: slugOf.alpha, title: "ผังระบบหลัก", type: "excalidraw", groupId: G1, tags: [T.todo], updated: "2026-12-10T06:00:00Z" },
    { slug: slugOf.beta, title: "ฐานข้อมูลลูกค้า", type: "drawdb", groupId: G2, tags: [T.doing], updated: "2026-12-10T11:00:00Z" },
    { slug: slugOf.gamma, title: "โน้ตวางแผน", type: "excalidraw", groupId: "", tags: [], updated: "2026-12-10T09:00:00Z" },
    { slug: slugOf.delta, title: "ผังกระบวนการ", type: "excalidraw", groupId: G1, tags: [T.doing, T.urgent], updated: "2026-12-10T12:00:00Z" },
  ];
  return { tags, groups, boards, nextTag: 1, log: [], failNext: null, missing: [] };
}

function tagDetail(state, id) {
  return state.tags.find((tag) => tag.id === id) || null;
}

function groupById(state, id) {
  return state.groups.find((group) => group.id === id) || null;
}

function effective(state, board) {
  const out = [];
  for (const id of board.tags) {
    const tag = tagDetail(state, id);
    if (tag) out.push({ ...tagView(tag, state), source: "board", sourceId: null });
  }
  const group = groupById(state, board.groupId);
  if (group) {
    for (const id of group.tags) {
      if (out.some((entry) => entry.id === id)) continue;
      const tag = tagDetail(state, id);
      if (tag) out.push({ ...tagView(tag, state), source: "group", sourceId: group.id });
    }
  }
  return out;
}

function readonlyTag(tag) {
  return { id: tag.id, name: tag.name, color: tag.color, order: tag.order };
}

function tagView(tag, state) {
  let boardCount = 0;
  let groupCount = 0;
  for (const board of state.boards) if (board.tags.includes(tag.id)) boardCount += 1;
  for (const group of state.groups) if (group.tags.includes(tag.id)) groupCount += 1;
  return { ...readonlyTag(tag), kanban: Boolean(tag.kanban), boardCount, groupCount };
}

function groupView(state, group) {
  return {
    id: group.id,
    name: group.name,
    color: group.color,
    count: state.boards.filter((board) => board.groupId === group.id).length,
    tagDetails: group.tags.map((id) => readonlyTag(tagDetail(state, id))).filter(Boolean),
  };
}

function boardView(state, board) {
  return {
    id: board.slug,
    title: board.title,
    type: board.type,
    bytes: 4200,
    elements: 12,
    updated: new Date(board.updated || "2026-12-10T08:00:00Z").toISOString(),
    groupId: board.groupId || null,
    groupIds: board.groupId ? [board.groupId] : [],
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
    if (req.method === "GET" && pathname === "/api/boards") {
      json(200, { boards: state.boards.map((board) => boardView(state, board)) });
      return;
    }
    if (req.method === "GET" && pathname === "/api/groups") {
      json(200, { groups: state.groups.map((group) => groupView(state, group)) });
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
        kanban: false,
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
      if (body.kanban !== undefined) tag.kanban = Boolean(body.kanban);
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
      for (const group of state.groups) group.tags = group.tags.filter((entry) => entry !== id);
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
    const boardTag = pathname.match(/^\/api\/boards\/([^/]+)\/tags\/([^/]+)$/);
    if (boardTag && req.method === "DELETE") {
      if (log("DELETE", null)) return;
      const board = state.boards.find((entry) => entry.slug === boardTag[1]);
      if (!board) return json(404, { error: "board missing" });
      const id = boardTag[2];
      if (!board.tags.includes(id)) {
        const inherited = effective(state, board).find((tag) => tag.id === id && tag.source === "group");
        return json(409, { error: inherited ? "cannot remove inherited tag" : "tag not on board" });
      }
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
      if (!board.tags.includes(body.from)) {
        const inherited = effective(state, board).find((tag) => tag.id === body.from && tag.source === "group");
        return json(409, { error: inherited ? "cannot swap inherited tag" : "tag not on board" });
      }
      if (!tagDetail(state, body.to)) return json(404, { error: "tag missing" });
      board.tags = board.tags.filter((entry) => entry !== body.from);
      if (!board.tags.includes(body.to)) board.tags.push(body.to);
      json(200, { tags: effective(state, board) });
      return;
    }
    const groupTags = pathname.match(/^\/api\/groups\/([^/]+)\/tags$/);
    if (groupTags && req.method === "POST") {
      const body = await readBody(req);
      if (log("POST", body)) return;
      const group = groupById(state, groupTags[1]);
      if (!group) return json(404, { error: "group missing" });
      if (!group.tags.includes(body.tagId)) group.tags.push(body.tagId);
      json(200, { tags: groupView(state, group).tagDetails });
      return;
    }
    const groupTag = pathname.match(/^\/api\/groups\/([^/]+)\/tags\/([^/]+)$/);
    if (groupTag && req.method === "DELETE") {
      if (log("DELETE", null)) return;
      const group = groupById(state, groupTag[1]);
      if (!group) return json(404, { error: "group missing" });
      group.tags = group.tags.filter((entry) => entry !== groupTag[2]);
      json(200, { tags: groupView(state, group).tagDetails });
      return;
    }
    const meta = pathname.match(/^\/api\/boards\/([^/]+)\/meta$/);
    if (meta && (req.method === "PATCH" || req.method === "GET")) {
      const board = state.boards.find((entry) => entry.slug === meta[1]);
      if (!board) return json(404, { error: "board missing" });
      if (req.method === "PATCH") {
        const body = await readBody(req);
        if (log("PATCH", body)) return;
        if (body.groupId !== undefined) board.groupId = body.groupId || "";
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
    updated: new Date(board.updated || "2026-12-10T08:00:00Z").toISOString(),
    mtime: 1765353600000 + index,
    elements: 12,
    frames: 0,
    weight: "small",
    thumb: false,
    groupId: board.groupId || "",
    tagDetails: effective(state, board),
  }));
  const catalogue = {
    rooms: [{ id: ROOM, name: "ห้องทดสอบ", color: "violet", everyone: true, role: "owner", boardCount: entries.length }],
    roomId: ROOM,
    tags: state.tags.map((tag) => tagView(tag, state)),
    groupNames: Object.fromEntries(state.groups.map((group) => [group.id, group.name])),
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
      key: s.dataset.group,
      kind: s.dataset.sectionKind,
      name: s.dataset.name || "",
      hidden: s.hidden,
      count: Number(s.querySelector(".sect-count")?.textContent || 0),
      width: Math.round(s.getBoundingClientRect().width),
    })))()`);
  const slugsIn = (key) =>
    cdp.evaluate(`[...document.querySelectorAll('.board-section[data-group="${key}"] .card:not([hidden])')].map((c) => c.dataset.slug)`);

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
          keys: () => [...document.querySelectorAll(".board-section")].map((s) => s.dataset.group),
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
    await cdp.waitFor(BOOT, { label: "catalogue rendered" });
    await cdp.waitFor(`document.querySelectorAll("#tag-chips .tag-filter-chip").length === 5`, {
      label: "tags loaded",
    });

    /* ------------------------------- a stored "none" falls back to กลุ่ม */
    await cdp.evaluate(`localStorage.setItem("boards-group-by:${ROOM}", "none")`);
    await cdp.reload();
    await cdp.waitFor(BOOT, { label: "catalogue reloaded" });
    await cdp.waitFor(`document.querySelectorAll('.board-section[data-section-kind="group"]').length === 3`, {
      label: "group sections after legacy none",
    });
    const legacyBy = await cdp.evaluate(`({
      noneButton: Boolean(document.querySelector('#groupby [data-groupby="none"]')),
      group: document.querySelector('#groupby [data-groupby="group"]').getAttribute("aria-checked"),
      stored: localStorage.getItem("boards-group-by:${ROOM}"),
      sections: document.querySelectorAll('.board-section[data-section-kind="group"]').length,
    })`);
    check(
      "layout: a stored ไม่จัดกลุ่ม falls back to กลุ่ม and is cleared",
      legacyBy.noneButton === false && legacyBy.group === "true" && legacyBy.stored === null && legacyBy.sections === 3,
      JSON.stringify(legacyBy),
    );

    /* ------------------------------------------ layout switch and the 4th view */
    // กลุ่ม is the default axis; Kanban keeps its group columns.
    await cdp.click(`.view-btn[data-view="kanban"]`);
    await cdp.waitFor(`document.body.dataset.view === "kanban"`, { label: "kanban view" });
    await cdp.waitFor(`document.querySelectorAll('.board-section[data-section-kind="group"]').length === 3`, {
      label: "group columns",
    });
    const kanbanGroupCols = await cdp.evaluate(`({
      groupby: document.querySelector('#groupby [data-groupby="group"]').getAttribute("aria-checked"),
      tag: document.querySelector('#groupby [data-groupby="tag"]').getAttribute("aria-checked"),
      view: document.querySelector('.view-btn[data-view="kanban"]').getAttribute("aria-checked"),
      storedView: localStorage.getItem("boards-view"),
      cols: document.getElementById("kanban-cols") && !document.getElementById("kanban-cols").hidden,
      sections: document.querySelectorAll('.board-section[data-section-kind="group"]').length,
    })`);
    check(
      "layout: the 4th view keeps กลุ่ม with its group columns",
      kanbanGroupCols.groupby === "true" && kanbanGroupCols.tag === "false" && kanbanGroupCols.view === "true" &&
        kanbanGroupCols.storedView === "kanban" && kanbanGroupCols.cols === false && kanbanGroupCols.sections === 3,
      JSON.stringify(kanbanGroupCols),
    );

    // Tag remains the other axis and gives the Kanban tag columns.
    await cdp.click(`#groupby [data-groupby="tag"]`);
    await cdp.waitFor(`document.querySelectorAll('.board-section[data-section-kind="tag"]').length === 4`, {
      label: "tag columns",
    });
    const tagAxis = await cdp.evaluate(`({
      groupby: document.querySelector('#groupby [data-groupby="tag"]').getAttribute("aria-checked"),
      storedBy: localStorage.getItem("boards-group-by:${ROOM}"),
      cols: document.getElementById("kanban-cols") && !document.getElementById("kanban-cols").hidden,
    })`);
    check(
      "layout: Tag switches Kanban to tag columns and is remembered",
      tagAxis.groupby === "true" && tagAxis.storedBy === "tag" && tagAxis.cols === true,
      JSON.stringify(tagAxis),
    );

    const tagCols = await sections();
    check(
      "columns by tag: one per Kanban tag plus ไม่มี tag, in tag order",
      tagCols.length === 4 &&
        tagCols[0].key === "tag:" + T.todo &&
        tagCols[1].key === "tag:" + T.doing &&
        tagCols[2].key === "tag:" + T.done &&
        tagCols[3].key === "__notag__" &&
        tagCols[3].name === "ไม่มี tag",
      JSON.stringify(tagCols.map((col) => [col.key, col.name, col.count])),
    );
    check(
      "default columns: ToDo / InProgress / Done, and ด่วน is not a column until picked",
      !tagCols.some((col) => col.key === "tag:" + T.urgent),
      JSON.stringify(tagCols.map((col) => col.name)),
    );
    const cardShape = await cdp.evaluate(`(() => {
      const card = document.querySelector('.board-section[data-group="tag:${T.doing}"] .card[data-slug="${slugOf.delta}"]');
      return {
        title: card.querySelector(".card-head h2")?.textContent,
        badge: card.querySelector(".type-badge")?.textContent,
        chips: [...card.querySelectorAll(".tag-chips .tag-chip")].map((c) => c.dataset.name),
        inherited: card.querySelectorAll(".tag-chips .tag-chip.inherited").length,
        preview: Boolean(card.querySelector("a.shot")),
        open: Boolean(card.querySelector(".actions .primary")),
        move: Boolean(card.querySelector("button.card-menu-btn")),
        height: Math.round(card.getBoundingClientRect().height),
      };
    })()`);
    check(
      "compact card: title, type badge, preview, open link, chips and the move menu",
      cardShape.title === "ผังกระบวนการ" &&
        cardShape.badge === "Excalidraw" &&
        cardShape.chips.includes("InProgress") &&
        cardShape.inherited >= 1 &&
        cardShape.preview &&
        cardShape.open &&
        cardShape.move &&
        cardShape.height <= 190,
      JSON.stringify(cardShape),
    );
    const order = await slugsIn("tag:" + T.doing);
    check(
      "order: most recently updated first inside a column",
      JSON.stringify(order) === JSON.stringify([slugOf.delta, slugOf.beta]),
      JSON.stringify(order),
    );
    check(
      "board with two column tags appears in both columns",
      (await slugsIn("tag:" + T.doing)).includes(slugOf.delta) &&
        (await slugsIn("tag:" + T.done)).includes(slugOf.delta),
      JSON.stringify({ doing: await slugsIn("tag:" + T.doing), done: await slugsIn("tag:" + T.done) }),
    );
    await cdp.quiet();
    await cdp.screenshot(path.join(OUT, "01-desktop-by-tag.png"));

    /* --------------------------------------------------- sidebar collapse */
    const sidebarOpen = await cdp.evaluate(`(() => {
      const side = document.querySelector(".side");
      return {
        width: Math.round(side.getBoundingClientRect().width),
        main: Math.round(document.querySelector(".main").getBoundingClientRect().width),
        name: getComputedStyle(document.querySelector(".room-row-name")).display !== "none",
        collapse: getComputedStyle(document.getElementById("side-collapse")).display !== "none",
      };
    })()`);
    await cdp.click("#side-collapse");
    await cdp.waitFor(`document.documentElement.dataset.side === "collapsed"`, { label: "sidebar collapsed" });
    await sleep(260);
    const sidebarCollapsed = await cdp.evaluate(`(() => {
      const side = document.querySelector(".side");
      return {
        width: Math.round(side.getBoundingClientRect().width),
        main: Math.round(document.querySelector(".main").getBoundingClientRect().width),
        name: getComputedStyle(document.querySelector(".room-row-name")).display,
        count: getComputedStyle(document.querySelector(".room-row-count")).display,
        label: getComputedStyle(document.querySelector(".room-act-label")).display,
        stored: localStorage.getItem("boards-sidebar"),
        tooltip: document.querySelector(".room-row").getAttribute("title"),
        collapseLabel: (() => { const el = document.getElementById("side-collapse"); return { label: el.getAttribute("aria-label"), title: el.getAttribute("title"), expanded: el.getAttribute("aria-expanded") }; })(),
        actions: [...document.querySelectorAll(".room-act")].map((el) => ({ title: el.getAttribute("title"), label: el.querySelector(".room-act-label") && getComputedStyle(el.querySelector(".room-act-label")).display })),
        initials: [...document.querySelectorAll(".room-initial")].map((el) => { const r = el.getBoundingClientRect(); return { text: el.textContent, display: getComputedStyle(el).display, left: Math.round(r.left), right: Math.round(r.right) }; }),
        brandImg: getComputedStyle(document.querySelector(".side-brand img")).display,
        brand: (() => { const r = document.querySelector(".side-brand").getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width) }; })(),
        sideRect: (() => { const r = document.querySelector(".side").getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right) }; })(),
      };
    })()`);
    check(
      "sidebar: collapses to a 56px rail and gives the space to the boards",
      sidebarOpen.width >= 200 && sidebarOpen.collapse && sidebarCollapsed.width === 56 &&
        sidebarCollapsed.main > sidebarOpen.main + 150 && sidebarCollapsed.name === "none" &&
        sidebarCollapsed.count === "none" && sidebarCollapsed.label === "none",
      JSON.stringify({ open: sidebarOpen, collapsed: sidebarCollapsed }),
    );
    check(
      "sidebar: the collapsed choice is remembered",
      sidebarCollapsed.stored === "collapsed" && Boolean(sidebarCollapsed.tooltip) &&
        sidebarCollapsed.collapseLabel.label === "ขยายแถบห้อง" && sidebarCollapsed.collapseLabel.title === "ขยายแถบห้อง" &&
        sidebarCollapsed.collapseLabel.expanded === "false" &&
        sidebarCollapsed.actions.length === 2 && sidebarCollapsed.actions.every((el) => el.title && el.label === "none") &&
        sidebarCollapsed.initials.length > 0 && sidebarCollapsed.initials.every((el) => el.display !== "none" && el.text),
      JSON.stringify({ stored: sidebarCollapsed.stored, tooltip: sidebarCollapsed.tooltip, collapse: sidebarCollapsed.collapseLabel, actions: sidebarCollapsed.actions }),
    );
    await cdp.quiet();
    await cdp.screenshot(path.join(OUT, "07-sidebar-collapsed.png"));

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

    /* ------------------------------------------------------------ by group */
    await cdp.click(`#groupby [data-groupby="group"]`);
    await cdp.waitFor(`document.querySelector('.board-section[data-group="${G1}"]') !== null`, { label: "group columns" });
    const groupCols = await sections();
    check(
      "columns by กลุ่ม: one per group plus ไม่มีกลุ่ม",
      groupCols.length === 3 &&
        groupCols[0].key === G1 &&
        groupCols[1].key === G2 &&
        groupCols[2].key === "__none__" &&
        groupCols[2].name === "ไม่มีกลุ่ม",
      JSON.stringify(groupCols.map((col) => [col.key, col.name])),
    );
    check(
      "columns by กลุ่ม: a board is drawn once, in its own group",
      (await slugsIn(G1)).includes(slugOf.alpha) &&
        (await slugsIn("__none__")).includes(slugOf.gamma) &&
        (await cdp.evaluate(`document.querySelectorAll('.card[data-slug="${slugOf.alpha}"]').length`)) === 1,
      JSON.stringify({ g1: await slugsIn(G1), none: await slugsIn("__none__") }),
    );
    await cdp.quiet();
    await cdp.screenshot(path.join(OUT, "02-desktop-by-group.png"));

    await cdp.evaluate(`__t.drag("${slugOf.gamma}", '.board-section[data-group="__none__"]', '.board-section[data-group="${G2}"]')`);
    await cdp.waitFor(`document.querySelector('.board-section[data-group="${G2}"] .card[data-slug="${slugOf.gamma}"]') !== null`, {
      label: "group drop applied",
    });
    const metaPatch = log().find((entry) => entry.method === "PATCH" && entry.path === `/api/boards/${slugOf.gamma}/meta`);
    check(
      "drag by group: dropping moves the board's group",
      Boolean(metaPatch && metaPatch.body.groupId === G2) &&
        state.boards.find((board) => board.slug === slugOf.gamma).groupId === G2,
      JSON.stringify(metaPatch && metaPatch.body),
    );

    /* -------------------------------------------------------------- by tag */
    await cdp.click(`#groupby [data-groupby="tag"]`);
    await cdp.waitFor(`document.querySelectorAll('.board-section[data-section-kind="tag"]').length === 4`, {
      label: "back to tag columns",
    });

    const swap = await cdp.evaluate(`__t.drag("${slugOf.beta}", '.board-section[data-group="tag:${T.doing}"]', '.board-section[data-group="tag:${T.todo}"]')`);
    await cdp.waitFor(`document.querySelector('.board-section[data-group="tag:${T.todo}"] .card[data-slug="${slugOf.beta}"]') !== null`, {
      label: "tag swap applied",
    });
    const swapWrite = log().find((entry) => entry.path.endsWith(`/api/boards/${slugOf.beta}/tags/swap`));
    check(
      "drag by tag: drop swaps the source column tag for the target tag",
      Boolean(swap && swap.highlighted) &&
        Boolean(swapWrite && swapWrite.body.from === T.doing && swapWrite.body.to === T.todo) &&
        state.boards.find((board) => board.slug === slugOf.beta).tags.includes(T.todo) &&
        !state.boards.find((board) => board.slug === slugOf.beta).tags.includes(T.doing),
      JSON.stringify(swapWrite && swapWrite.body),
    );

    await cdp.evaluate(`__t.drag("${slugOf.gamma}", '.board-section[data-group="__notag__"]', '.board-section[data-group="tag:${T.done}"]')`);
    await cdp.waitFor(`document.querySelector('.board-section[data-group="tag:${T.done}"] .card[data-slug="${slugOf.gamma}"]') !== null`, {
      label: "tag added from ไม่มี tag",
    });
    check(
      "drop from ไม่มี tag: adds the target tag",
      wrote("POST", `/api/boards/${slugOf.gamma}/tags`) &&
        state.boards.find((board) => board.slug === slugOf.gamma).tags.includes(T.done),
      JSON.stringify(state.boards.find((board) => board.slug === slugOf.gamma).tags),
    );

    await cdp.evaluate(`__t.drag("${slugOf.beta}", '.board-section[data-group="tag:${T.todo}"]', '.board-section[data-group="__notag__"]')`);
    await cdp.waitFor(`document.querySelector('.board-section[data-group="__notag__"] .card[data-slug="${slugOf.beta}"]') !== null`, {
      label: "beta filed under no tag",
    });
    await cdp.waitFor(`/เอา tag/.test(document.getElementById("toast").textContent)`, {
      label: "beta tag removal settled",
    });
    check(
      "drop into ไม่มี tag: removes the source tag",
      wrote("DELETE", `/api/boards/${slugOf.beta}/tags/${T.todo}`) &&
        state.boards.find((board) => board.slug === slugOf.beta).tags.length === 0,
      JSON.stringify(state.boards.find((board) => board.slug === slugOf.beta).tags),
    );

    /* --------------------------------------------------- inherited refusal */
    const swapsBefore = log().filter((entry) => entry.path.endsWith("/swap")).length;
    await cdp.evaluate(`(() => { const t = document.getElementById("toast"); t.hidden = true; t.textContent = ""; })()`);
    const refused = await cdp.evaluate(`__t.drag("${slugOf.alpha}", '.board-section[data-group="tag:${T.done}"]', '.board-section[data-group="tag:${T.todo}"]')`);
    await cdp.waitFor(`/มาจากกลุ่ม/.test(document.getElementById("toast").textContent)`, { label: "refusal toast" });
    const refusal = await cdp.evaluate(`document.getElementById("toast").textContent`);
    check(
      "inherited tag: the drag is refused, names the group and rolls back",
      Boolean(refused && refused.refused) &&
        /มาจากกลุ่ม งานออกแบบ/.test(refusal) &&
        log().filter((entry) => entry.path.endsWith("/swap")).length === swapsBefore &&
        (await slugsIn("tag:" + T.done)).includes(slugOf.alpha) &&
        state.boards.find((board) => board.slug === slugOf.alpha).tags.includes(T.todo),
      refusal,
    );

    /* ------------------------------------------------------- ย้ายไป… menu */
    const openKanbanMenu = async (sectionKey, slug) => {
      await cdp.click(`.board-section[data-group="${sectionKey}"] .card[data-slug="${slug}"] button.card-menu-btn`);
      await cdp.waitFor("document.getElementById('card-menu').hidden === false", { label: "card menu open" });
      await cdp.click('#card-menu [data-action="open-kanban"]');
      await cdp.waitFor("document.getElementById('card-menu').dataset.view === 'kanban'", { label: "column picker" });
    };
    await cdp.quiet();
    await openKanbanMenu(`tag:${T.done}`, slugOf.gamma);
    await cdp.click('#card-menu [data-action="kanban-move"][data-value=""]');
    await cdp.waitFor(`document.querySelector('.board-section[data-group="__notag__"] .card[data-slug="${slugOf.gamma}"]') !== null`, {
      label: "menu removed tag",
    });
    check(
      "ย้ายไป…: choosing ไม่มี tag removes the source tag like a drop",
      wrote("DELETE", `/api/boards/${slugOf.gamma}/tags/${T.done}`) &&
        !state.boards.find((board) => board.slug === slugOf.gamma).tags.includes(T.done),
      JSON.stringify(state.boards.find((board) => board.slug === slugOf.gamma).tags),
    );
    await openKanbanMenu("__notag__", slugOf.gamma);
    const menuOptions = await cdp.evaluate(`(() => {
      return [...document.querySelectorAll('#card-menu [data-action="kanban-move"]')].map((b) => ({ label: b.textContent.trim(), to: b.dataset.value }));
    })()`);
    check(
      "ย้ายไป…: the menu lists every other column",
      menuOptions.length === 3 &&
        menuOptions.some((entry) => entry.to === T.todo) &&
        !menuOptions.some((entry) => entry.to === ""),
      JSON.stringify(menuOptions),
    );
    await cdp.click(`#card-menu [data-action="kanban-move"][data-value="${T.todo}"]`);
    await cdp.waitFor(`document.querySelector('.board-section[data-group="tag:${T.todo}"] .card[data-slug="${slugOf.gamma}"]') !== null`, {
      label: "menu added tag",
    });
    check(
      "ย้ายไป…: choosing a column adds that tag from ไม่มี tag",
      state.boards.find((board) => board.slug === slugOf.gamma).tags.includes(T.todo),
      JSON.stringify(state.boards.find((board) => board.slug === slugOf.gamma).tags),
    );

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
      filteredCols.length === 4 && filteredCols.every((col) => !col.hidden),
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

    await cdp.click(`#tag-chips .tag-filter-chip[data-tag="${T.todo}"]`);
    await cdp.waitFor(`__t.visibleSlugs().length === 2`, { label: "tag filter" });
    const tagFiltered = (await cdp.evaluate(`__t.visibleSlugs()`)).sort();
    check(
      "filters: the tag filter still applies to effective tags",
      JSON.stringify(tagFiltered) === JSON.stringify([slugOf.alpha, slugOf.gamma].sort()),
      JSON.stringify(tagFiltered),
    );
    await cdp.click(`#tag-chips .tag-filter-chip[data-tag="all"]`);
    await cdp.waitFor(`__t.visibleSlugs().length === 4`, { label: "tag filter cleared" });

    /* ------------------------------------------------- columns in the manager */
    await cdp.click("#kanban-cols");
    await cdp.waitFor(`!document.getElementById("tag-modal").hidden`, { label: "column picker open" });
    const toggles = await cdp.evaluate(`(() => [...document.querySelectorAll("#tag-list .tag-row .tag-row-kanban input")].map((input) => ({
      id: input.dataset.tagId, checked: input.checked,
    })))()`);
    check(
      "column picker: one แสดงเป็นคอลัมน์ Kanban toggle per tag, matching the flags",
      toggles.length === 4 &&
        toggles.find((row) => row.id === T.todo)?.checked === true &&
        toggles.find((row) => row.id === T.urgent)?.checked === false,
      JSON.stringify(toggles),
    );
    await cdp.screenshot(path.join(OUT, "04-column-picker.png"));

    await cdp.evaluate(`document.querySelector('#tag-list .tag-row[data-tag-id="${T.urgent}"] .tag-row-kanban input').click()`);
    await cdp.waitFor(`document.querySelector('.board-section[data-group="tag:${T.urgent}"]') !== null`, {
      label: "column added",
    });
    const toggleWrite = log().find((entry) => entry.method === "PATCH" && entry.path === `/api/rooms/${ROOM}/tags/${T.urgent}`);
    check(
      "column picker: toggling a tag on adds its column and saves the flag",
      Boolean(toggleWrite && toggleWrite.body.kanban === true) &&
        state.tags.find((tag) => tag.id === T.urgent).kanban === true &&
        (await sections()).length === 5,
      JSON.stringify(toggleWrite && toggleWrite.body),
    );
    await cdp.evaluate(`document.querySelector('#tag-list .tag-row[data-tag-id="${T.urgent}"] .tag-row-kanban input').click()`);
    await cdp.waitFor(`document.querySelector('.board-section[data-group="tag:${T.urgent}"]') === null`, {
      label: "column removed",
    });
    check(
      "column picker: toggling it off removes the column",
      state.tags.find((tag) => tag.id === T.urgent).kanban === false,
      String(state.tags.find((tag) => tag.id === T.urgent).kanban),
    );
    await cdp.click("#tag-close");
    await cdp.waitFor(`document.getElementById("tag-modal").hidden`, { label: "column picker closed" });

    // the ordinary tag manager carries the same toggle, per tag
    await cdp.click("#tag-manage");
    await cdp.waitFor(`!document.getElementById("tag-modal").hidden`, { label: "tag manager open" });
    check(
      "tag manager: every row carries the Kanban toggle too",
      (await cdp.evaluate(`document.querySelectorAll("#tag-list .tag-row .tag-row-kanban input").length`)) === 4,
    );
    await cdp.click("#tag-close");
    await cdp.waitFor(`document.getElementById("tag-modal").hidden`, { label: "tag manager closed" });

    /* --------------------------------------------- highlight and auto-scroll */
    await cdp.evaluate(`window.__t.dragBegin("${slugOf.beta}", '.board-section[data-group="__notag__"]', '.board-section[data-group="tag:${T.done}"]')`);
    await cdp.waitFor(`document.querySelector('.board-section[data-group="tag:${T.done}"]').classList.contains("drop-target")`, {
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

    /* ------------------------------------------------------------ dark mode */
    await cdp.click("#theme-toggle");
    await cdp.waitFor(`document.documentElement.dataset.theme === "dark"`, { label: "dark theme" });
    const darkRead = await cdp.evaluate(`({
      header: __t.contrast('.board-section[data-group="tag:${T.todo}"] .sect-head h2', '.board-section[data-group="tag:${T.todo}"]'),
      title: __t.contrast('.board-section[data-group="tag:${T.todo}"] .card-head h2'),
    })`);
    check(
      "dark mode: column headers and card titles stay readable",
      darkRead.header && darkRead.header.contrast >= 4.5 && darkRead.title && darkRead.title.contrast >= 4.5,
      JSON.stringify(darkRead),
    );
    await cdp.quiet();
    await cdp.screenshot(path.join(OUT, "06-dark.png"));
    await cdp.click("#side-collapse");
    await cdp.waitFor(`document.documentElement.dataset.side === "collapsed"`, { label: "dark sidebar collapsed" });
    await sleep(240);
    await cdp.quiet();
    await cdp.screenshot(path.join(OUT, "09-sidebar-dark-collapsed.png"));
    await cdp.evaluate(`document.getElementById("side-collapse").click()`);
    await cdp.waitFor(`document.documentElement.dataset.side !== "collapsed"`, { label: "dark sidebar expanded" });
    await sleep(240);
    await cdp.quiet();
    await cdp.screenshot(path.join(OUT, "10-sidebar-dark-expanded.png"));
    await cdp.click("#theme-toggle");
    await cdp.waitFor(`document.documentElement.dataset.theme === "light"`, { label: "light theme" });

    /* --------------------------------------------------------------- mobile */
    await cdp.viewport(390, 844);
    await cdp.reload();
    await cdp.waitFor(BOOT, { label: "mobile reload" });
    await cdp.waitFor(`document.body.dataset.view === "kanban"`, { label: "kanban remembered" });
    await cdp.waitFor(`document.querySelectorAll('.board-section[data-section-kind="tag"]').length === 4`, {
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
