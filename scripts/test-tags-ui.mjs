#!/usr/bin/env node
/**
 * Headless browser test for room tags: the vocabulary dialog, board and group
 * pickers, inherited chips, the tag filter, all three ดูตาม modes, and dragging
 * a board between group and tag frames.
 *
 * It renders the real catalogue page with gallery/page.mjs, serves it beside a
 * small in-memory stub of the documented tag API, and drives headless Chrome
 * over CDP — the same harness style as test-catalog-groups.mjs.
 *
 * Usage: node scripts/test-tags-ui.mjs
 * Needs: node 22+ (global WebSocket), a local Chrome. Exits non-zero on failure.
 * Screenshots land in SCRATCH/tags-ui (override with OUT_DIR).
 */
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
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
const G1 = "grp_design";
const G2 = "grp_research";
const T = { todo: "tag_todo", doing: "tag_doing", done: "tag_done", urgent: "tag_urgent" };

const slugOf = { alpha: "alpha-board", beta: "beta-board", gamma: "gamma-board", delta: "delta-board" };

function fixture() {
  const tags = [
    { id: T.todo, name: "ToDo", color: "rose", order: 0 },
    { id: T.doing, name: "InProgress", color: "blue", order: 1 },
    { id: T.done, name: "Done", color: "teal", order: 2 },
    { id: T.urgent, name: "ด่วน", color: "amber", order: 3 },
  ];
  const groups = [
    { id: G1, name: "งานออกแบบ", color: "violet", tags: [T.done] },
    { id: G2, name: "งานวิจัย", color: "teal", tags: [] },
  ];
  const boards = [
    { slug: slugOf.alpha, title: "ผังระบบหลัก", type: "excalidraw", groupId: G1, tags: [T.todo] },
    { slug: slugOf.beta, title: "ฐานข้อมูลลูกค้า", type: "drawdb", groupId: G2, tags: [T.doing] },
    { slug: slugOf.gamma, title: "โน้ตวางแผน", type: "excalidraw", groupId: "", tags: [] },
    { slug: slugOf.delta, title: "ผังกระบวนการ", type: "excalidraw", groupId: G1, tags: [T.doing, T.urgent] },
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
  return { ...readonlyTag(tag), boardCount, groupCount };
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
    updated: new Date("2026-12-10T08:00:00Z").toISOString(),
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
    updated: new Date("2026-12-10T08:00:00Z").toISOString(),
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
          cards: () => [...document.querySelectorAll(".card")].filter((c) => !c.hidden),
          cardIn: (sel, slug) => {
            const box = document.querySelector(sel);
            return box ? box.querySelector('.card[data-slug="' + slug + '"]') : null;
          },
          chipSlugs: (id) => [...document.querySelectorAll('#tag-chips [data-tag="' + id + '"]')].map((b) => b.dataset.tag),
          visibleSlugs: () => [...new Set([...document.querySelectorAll(".card:not([hidden])")].map((c) => c.dataset.slug))],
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
    await cdp.waitFor(BOOT, { label: "catalogue rendered" });
    await cdp.waitFor(
      `document.querySelectorAll("#tag-chips .tag-filter-chip").length === 5 && !document.querySelector(".tag-pick").hidden`,
      { label: "tags loaded" },
    );

    /* ------------------------------------------------------- chips on cards */
    const alphaChips = await cdp.evaluate(`(() => {
      const card = document.querySelector('.card[data-slug="${slugOf.alpha}"]');
      return [...card.querySelectorAll(".tag-chips .tag-chip")].map((chip) => ({
        name: chip.dataset.name, source: chip.dataset.source, inherited: chip.classList.contains("inherited"),
        title: chip.title, color: chip.dataset.color,
      }));
    })()`);
    check(
      "cards: tags render with their colour and name",
      alphaChips.length >= 2 && alphaChips[0].name === "ToDo" && alphaChips[0].color === "rose",
      JSON.stringify(alphaChips),
    );
    const inheritedChip = alphaChips.find((chip) => chip.name === "Done");
    check(
      "cards: inherited tag is marked, outlined and explains its group",
      Boolean(inheritedChip && inheritedChip.source === "group" && inheritedChip.inherited && inheritedChip.title === "มาจากกลุ่ม งานออกแบบ"),
      JSON.stringify(inheritedChip),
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
    const inheritedOption = picker.options.find((row) => row.name === "Done");
    check(
      "picker: inherited tags show checked and disabled with a group note",
      Boolean(inheritedOption && inheritedOption.checked && inheritedOption.disabled) && /ที่กลุ่ม/.test(picker.note),
      JSON.stringify(picker),
    );
    await cdp.quiet();
    await cdp.screenshot(path.join(OUT, "02-tag-picker-board-inherited.png"));

    await cdp.evaluate(`(() => {
      const menu = document.querySelector('#tag-popover');
      const input = [...menu.querySelectorAll(".tag-option")].find((row) => row.querySelector(".opt-name").textContent === "ด่วน").querySelector("input");
      input.click();
    })()`);
    await cdp.waitFor(`__t.cardIn('.board-section[data-group="${G1}"]', "${slugOf.alpha}").querySelectorAll('.tag-chips .tag-chip').length >= 3`, {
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
    await cdp.waitFor(`[...__t.cardIn('.board-section[data-group="${G1}"]', "${slugOf.alpha}").querySelectorAll(".tag-chips .tag-chip")].every((chip) => chip.dataset.name !== "ด่วน")`, {
      label: "own tag removed",
    });
    check(
      "picker: unchecking a tag removes it from the board",
      wrote("DELETE", `/api/boards/${slugOf.alpha}/tags/${T.urgent}`) &&
        !state.boards.find((board) => board.slug === slugOf.alpha).tags.includes(T.urgent),
      JSON.stringify(state.boards.find((board) => board.slug === slugOf.alpha).tags),
    );

    /* --------------------------------------------------------- group picker */
    const groupHead = await cdp.evaluate(`(() => {
      const head = document.querySelector('.board-section[data-group="${G1}"] .sect-head');
      return [...head.querySelectorAll(".tag-chip")].map((chip) => chip.dataset.name);
    })()`);
    check("groups: the header shows the group's own tags", groupHead.includes("Done"), JSON.stringify(groupHead));
    await cdp.click(`.board-section[data-group="${G1}"] .sect-tag-btn`);
    await cdp.waitFor(`!document.querySelector('#tag-popover').hidden`, {
      label: "group picker open",
    });
    await cdp.evaluate(`(() => {
      const menu = document.querySelector('#tag-popover');
      const input = [...menu.querySelectorAll(".tag-option")].find((row) => row.querySelector(".opt-name").textContent === "InProgress").querySelector("input");
      input.click();
    })()`);
    await cdp.waitFor(`document.querySelector('.board-section[data-group="${G1}"] .sect-head .sect-tags .tag-chip[data-name="InProgress"]') !== null`, {
      label: "group tag added",
    });
    check("groups: the picker adds a tag to the group", wrote("POST", `/api/groups/${G1}/tags`));
    await sleep(300);

    // add and remove one more group tag, so removal is covered without
    // disturbing the Done/InProgress inheritance the later checks rely on
    if (await cdp.evaluate(`document.querySelector('#tag-popover').hidden`)) {
      await cdp.click(`.board-section[data-group="${G1}"] .sect-tag-btn`);
      await cdp.waitFor(`!document.querySelector('#tag-popover').hidden`, {
        label: "group picker reopened for add",
      });
    }
    await cdp.evaluate(`(() => {
      const menu = document.querySelector('#tag-popover');
      const input = [...menu.querySelectorAll(".tag-option")].find((row) => row.querySelector(".opt-name").textContent === "ด่วน").querySelector("input");
      input.click();
    })()`);
    await cdp.waitFor(`document.querySelector('.board-section[data-group="${G1}"] .sect-head .sect-tags .tag-chip[data-name="ด่วน"]') !== null`, {
      label: "temporary group tag added",
    });
    await sleep(300);
    const groupMenuOpen = !(await cdp.evaluate(`document.querySelector('#tag-popover').hidden`));
    if (!groupMenuOpen) {
      await cdp.click(`.board-section[data-group="${G1}"] .sect-tag-btn`);
      await cdp.waitFor(`!document.querySelector('#tag-popover').hidden`, {
        label: "group picker reopened",
      });
    }
    await cdp.evaluate(`(() => {
      const menu = document.querySelector('#tag-popover');
      const input = [...menu.querySelectorAll(".tag-option")].find((row) => row.querySelector(".opt-name").textContent === "ด่วน").querySelector("input");
      input.click();
    })()`);
    await cdp.waitFor(`document.querySelector('.board-section[data-group="${G1}"] .sect-head .sect-tags .tag-chip[data-name="ด่วน"]') === null`, {
      label: "temporary group tag removed",
    });
    check("groups: unchecking a tag removes it from the group", wrote("DELETE", `/api/groups/${G1}/tags/${T.urgent}`));

    await cdp.click(`.card[data-slug="${slugOf.alpha}"] button.card-tags`);
    await cdp.waitFor(`!document.querySelector('#tag-popover').hidden`, {
      label: "board picker reopened",
    });
    const nowInherited = await cdp.evaluate(`(() => {
      const menu = document.querySelector('#tag-popover');
      const row = [...menu.querySelectorAll(".tag-option")].find((entry) => entry.querySelector(".opt-name").textContent === "InProgress");
      return row ? { checked: row.querySelector("input").checked, disabled: row.querySelector("input").disabled } : null;
    })()`);
    check(
      "picker: a group tag turns checked and disabled on the board",
      Boolean(nowInherited && nowInherited.checked && nowInherited.disabled),
      JSON.stringify(nowInherited),
    );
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
    await cdp.click(`#tag-chips .tag-filter-chip[data-tag="${T.todo}"]`);
    await cdp.waitFor(`document.querySelectorAll(".card:not([hidden])").length === 1`, { label: "tag filter applied" });
    const filtered = await cdp.evaluate(`__t.visibleSlugs()`);
    check("filter: a tag narrows the room to the boards that carry it", JSON.stringify(filtered) === JSON.stringify([slugOf.alpha]), JSON.stringify(filtered));
    await cdp.click(`#tag-chips .tag-filter-chip[data-tag="all"]`);
    await cdp.waitFor(`document.querySelectorAll(".card:not([hidden])").length >= 4`, { label: "filter cleared" });

    // Done reaches alpha and delta only through their shared group, so this
    // also proves the filter works on inherited tags.
    await cdp.click(`#tag-chips .tag-filter-chip[data-tag="${T.done}"]`);
    await cdp.waitFor(`__t.visibleSlugs().length === 2 && __t.visibleSlugs().includes("${slugOf.alpha}")`, {
      label: "inherited tag filter applied",
    });
    const inheritedFiltered = await cdp.evaluate(`__t.visibleSlugs()`);
    check(
      "filter: an inherited tag also narrows the room",
      JSON.stringify([...inheritedFiltered].sort()) === JSON.stringify([slugOf.alpha, slugOf.delta].sort()),
      JSON.stringify(inheritedFiltered),
    );
    await cdp.click(`#tag-chips .tag-filter-chip[data-tag="all"]`);
    await cdp.waitFor(`document.querySelectorAll(".card:not([hidden])").length >= 4`, { label: "inherited filter cleared" });

    /* ------------------------------------------------------------ ดูตาม กลุ่ม */
    await cdp.click(`#groupby [data-groupby="group"]`);
    await cdp.waitFor(`document.querySelector('.board-section[data-section-kind="group"]') !== null`, { label: "group mode" });
    const groupKeys = await cdp.evaluate(`__t.keys()`);
    check(
      "ดูตาม กลุ่ม: one frame per group plus ไม่มีกลุ่ม",
      JSON.stringify(groupKeys) === JSON.stringify([G1, G2, "__none__"]),
      JSON.stringify(groupKeys),
    );
    check(
      "ดูตาม กลุ่ม: a board appears exactly once",
      (await cdp.evaluate(`__t.visibleSlugs().length`)) === 4,
      String(await cdp.evaluate(`__t.visibleSlugs()`)),
    );
    const storedGroup = await cdp.evaluate(`localStorage.getItem("boards-group-by:${ROOM}")`);
    check(
      "ดูตาม กลุ่ม: the choice is remembered for the room",
      storedGroup === "group",
      `${storedGroup} / ${await cdp.evaluate(`JSON.stringify(Object.entries(localStorage))`)}`,
    );
    await cdp.quiet();
    await cdp.screenshot(path.join(OUT, "04-groupby-group.png"));

    /* -------------------------------------------------------------- ดูตาม tag */
    await cdp.click(`#groupby [data-groupby="tag"]`);
    await cdp.waitFor(`document.querySelectorAll('.board-section[data-section-kind="tag"]').length === 5`, {
      label: "tag mode frames",
    });
    const tagFrames = await cdp.evaluate(`(() => [...document.querySelectorAll('.board-section[data-section-kind="tag"]')].map((s) => ({ key: s.dataset.group, label: s.dataset.name, count: s.querySelector(".sect-count").textContent })))()`);
    check(
      "ดูตาม Tag: one frame per tag plus ไม่มี tag",
      tagFrames.length === 5 && tagFrames[tagFrames.length - 1].label === "ไม่มี tag",
      JSON.stringify(tagFrames),
    );
    const alphaCopies = await cdp.evaluate(`[...document.querySelectorAll('.card[data-slug="${slugOf.alpha}"]')].filter((c) => !c.closest(".board-section").hidden).length`);
    check("ดูตาม Tag: a board with several tags appears in each of those frames", alphaCopies >= 3, `${alphaCopies} copies`);
    check(
      "ดูตาม Tag: the choice is remembered separately",
      (await cdp.evaluate(`localStorage.getItem("boards-group-by:${ROOM}")`)) === "tag",
    );
    await cdp.quiet();
    await cdp.screenshot(path.join(OUT, "05-groupby-tag.png"));

    /* -------------------------------------------------------------- drag tag */
    const held = await cdp.evaluate(`__t.dragBegin("${slugOf.beta}", '.board-section[data-group="tag:${T.doing}"]', '.board-section[data-group="tag:${T.todo}"]')`);
    check(
      "drag: the target tag frame highlights while dragging",
      Boolean(held && held.ok && held.highlighted),
      JSON.stringify(held),
    );
    await writeFile(path.join(OUT, "06-drag-highlight.png"), Buffer.from(await (async () => {
      const { data } = await cdp.send("Page.captureScreenshot", { format: "png" });
      return data;
    })(), "base64"));
    await cdp.evaluate(`__t.dragCancel()`);
    await cdp.waitFor(`document.querySelector(".board-section.drop-target") === null`, { label: "drag highlight cleared" });
    const highlight = await cdp.evaluate(`__t.drag("${slugOf.beta}", '.board-section[data-group="tag:${T.doing}"]', '.board-section[data-group="tag:${T.todo}"]')`);
    check(
      "drag by tag: the swap still happens after the highlighted pause",
      Boolean(highlight && highlight.ok),
      JSON.stringify(highlight),
    );
    await cdp.waitFor(`document.querySelector('.board-section[data-group="tag:${T.todo}"] .card[data-slug="${slugOf.beta}"]') !== null`, {
      label: "swap applied",
    });
    const swapWrite = log().find((entry) => entry.path.endsWith(`/api/boards/${slugOf.beta}/tags/swap`));
    check(
      "drag by tag: swapping moves the board to the target frame",
      Boolean(swapWrite && swapWrite.body.from === T.doing && swapWrite.body.to === T.todo) &&
        state.boards.find((board) => board.slug === slugOf.beta).tags.includes(T.todo) &&
        !state.boards.find((board) => board.slug === slugOf.beta).tags.includes(T.doing),
      JSON.stringify(swapWrite && swapWrite.body),
    );

    await cdp.evaluate(`__t.drag("${slugOf.gamma}", '.board-section[data-group="__notag__"]', '.board-section[data-group="tag:${T.urgent}"]')`);
    await cdp.waitFor(`document.querySelector('.board-section[data-group="tag:${T.urgent}"] .card[data-slug="${slugOf.gamma}"]') !== null`, {
      label: "tag added from no tag",
    });
    check(
      "drag from ไม่มี tag: dropping adds the target tag",
      wrote("POST", `/api/boards/${slugOf.gamma}/tags`) &&
        state.boards.find((board) => board.slug === slugOf.gamma).tags.includes(T.urgent),
    );

    await cdp.evaluate(`__t.drag("${slugOf.beta}", '.board-section[data-group="tag:${T.todo}"]', '.board-section[data-group="__notag__"]')`);
        await cdp.waitFor(`document.querySelector('.board-section[data-group="__notag__"] .card[data-slug="${slugOf.beta}"]') !== null`, {
      label: "beta filed under no tag",
    });
    check(
      "drag into ไม่มี tag: dropping removes the source tag",
      wrote("DELETE", `/api/boards/${slugOf.beta}/tags/${T.todo}`) &&
        state.boards.find((board) => board.slug === slugOf.beta).tags.length === 0,
      JSON.stringify(state.boards.find((board) => board.slug === slugOf.beta).tags),
    );

    /* ---------------------------------------------------- refused inherited */
    const swapsBefore = log().filter((entry) => entry.path.endsWith("/swap")).length;
    await cdp.evaluate(`(() => { const t = document.getElementById("toast"); t.hidden = true; t.textContent = ""; })()`);
    const refused = await cdp.evaluate(`__t.drag("${slugOf.alpha}", '.board-section[data-group="tag:${T.done}"]', '.board-section[data-group="tag:${T.todo}"]')`);
    await cdp.waitFor(`/มาจากกลุ่ม/.test(document.getElementById("toast").textContent)`, { label: "refusal toast" });
    const refusalText = await cdp.evaluate(`document.getElementById("toast").textContent`);
    check(
      "drag: an inherited tag is refused with a Thai pointer to the group",
      Boolean(refused && refused.ok && refused.refused) &&
        /มาจากกลุ่ม งานออกแบบ/.test(refusalText) &&
        log().filter((entry) => entry.path.endsWith("/swap")).length === swapsBefore,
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
    await cdp.screenshot(path.join(OUT, "07-refused-inherited.png"));

    /* ------------------------------------------------------- drag by group */
    await cdp.click(`#groupby [data-groupby="group"]`);
    await cdp.waitFor(`document.querySelector('.board-section[data-group="${G2}"]') !== null`, { label: "back to group mode" });
    await cdp.evaluate(`__t.drag("${slugOf.gamma}", '.board-section[data-group="__none__"]', '.board-section[data-group="${G2}"]')`);
    await cdp.waitFor(`document.querySelector('.board-section[data-group="${G2}"] .card[data-slug="${slugOf.gamma}"]') !== null`, {
      label: "group drop applied",
    });
    const patch = log().find((entry) => entry.method === "PATCH" && entry.path === `/api/boards/${slugOf.gamma}/meta`);
    check(
      "drag by group: dropping moves the board into that group",
      Boolean(patch && patch.body.groupId === G2) &&
        state.boards.find((board) => board.slug === slugOf.gamma).groupId === G2,
      JSON.stringify(patch && patch.body),
    );

    /* -------------------------------------------------------------- rollback */
    state.failNext = { method: "POST", prefix: `/api/boards/${slugOf.beta}/tags` };
    await cdp.evaluate(`(() => { const t = document.getElementById("toast"); t.hidden = true; t.textContent = ""; })()`);
    await cdp.click(`.card[data-slug="${slugOf.beta}"] button.card-tags`);
    await cdp.waitFor(`!document.querySelector('#tag-popover').hidden`, {
      label: "beta picker open",
    });
    await cdp.evaluate(`(() => {
      const menu = document.querySelector('#tag-popover');
      const input = [...menu.querySelectorAll(".tag-option")].find((row) => row.querySelector(".opt-name").textContent === "ToDo").querySelector("input");
      input.click();
    })()`);
    await cdp.waitFor(`/คืนค่าเดิม/.test(document.getElementById("toast").textContent)`, { label: "rollback toast" });
    const rollbackText = await cdp.evaluate(`document.getElementById("toast").textContent`);
    const betaChips = await cdp.evaluate(`[...document.querySelectorAll('.card[data-slug="${slugOf.beta}"] .tag-chips .tag-chip')].map((chip) => chip.dataset.name)`);
    check(
      "rollback: a failed save puts the chips back and explains",
      /คืนค่าเดิม/.test(rollbackText) && !betaChips.includes("ToDo"),
      `${rollbackText} / ${JSON.stringify(betaChips)}`,
    );

    /* --------------------------------------------------------- tag manager */
    await cdp.evaluate(`document.body.click()`);
    await sleep(100);
    await cdp.click("#tag-manage");
    await cdp.waitFor(`!document.getElementById("tag-modal").hidden`, { label: "tag manager open" });
    const manager = await cdp.evaluate(`(() => ({
      rows: [...document.querySelectorAll("#tag-list .tag-row")].map((row) => row.dataset.tagId),
      labels: [...document.querySelectorAll("#tag-list .tag-row .tag-row-title")].map((el) => el.textContent),
    }))()`);
    check("manager: lists the room's tags in order", manager.rows.length === 4 && manager.labels[0] === "ToDo", JSON.stringify(manager));
    await cdp.waitFor(`document.getElementById("toast").hidden`, { label: "toast cleared before manager screenshot" });
    await cdp.screenshot(path.join(OUT, "03-tag-manager.png"));

    await cdp.evaluate(`(() => {
      const input = document.getElementById("tag-name-input");
      input.value = "รีวิว";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      document.getElementById("tag-create").click();
    })()`);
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

    await cdp.click(`#tag-list .tag-row[data-tag-id="${T.todo}"] [data-tag-act="down"]`);
    await cdp.waitFor(`document.querySelector("#tag-list .tag-row:first-child")?.dataset.tagId === "${T.doing}"`, {
      label: "tag reordered",
    });
    check("manager: reorders tags", state.tags[0].id === T.doing, JSON.stringify(state.tags.map((tag) => tag.id)));

    await cdp.click(`#tag-list .tag-row[data-tag-id="tag_new_1"] [data-tag-act="del"]`);
    await cdp.waitFor(`!document.getElementById("tag-del-modal").hidden`, { label: "delete confirm" });
    const delDetail = await cdp.evaluate(`document.getElementById("tag-del-detail").textContent`);
    check("manager: deleting shows how many boards and groups use the tag", /กระดาน/.test(delDetail) && /กลุ่ม/.test(delDetail), delDetail);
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
      check(`${view}: cards still show coloured tag chips and inherited outline`, shapes.count >= 2 && shapes.inherited >= 1 && shapes.colored >= 1, JSON.stringify(shapes));
    }

    /* ------------------------------------------------------------- dark/mobile */
    // the product defaults to light and only the stored choice wins, so drive
    // the real theme button rather than emulating the OS preference
    await cdp.click("#theme-toggle");
    await cdp.waitFor(`document.documentElement.dataset.theme === "dark"`, { label: "dark theme" });
    await cdp.click(`#groupby [data-groupby="tag"]`);
    await cdp.waitFor(`document.querySelector('.board-section[data-group="tag:${T.done}"]') !== null`, { label: "dark tag frames" });
    const darkRefused = await cdp.evaluate(`__t.drag("${slugOf.alpha}", '.board-section[data-group="tag:${T.done}"]', '.board-section[data-group="tag:${T.todo}"]')`);
    await cdp.waitFor(`/มาจากกลุ่ม/.test(document.getElementById("toast").textContent)`, { label: "dark refusal toast" });
    await sleep(250);
    const darkToastContrast = await cdp.evaluate(`__t.toastContrast()`);
    check(
      "toast: the dark-mode refusal message is fully opaque and readable",
      Boolean(darkRefused && darkRefused.refused) &&
        darkToastContrast.opacity === "1" &&
        darkToastContrast.visibility === "visible" &&
        darkToastContrast.backgroundAlpha === 1 &&
        darkToastContrast.contrast >= 4.5,
      JSON.stringify(darkToastContrast),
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
    await cdp.waitFor(`document.querySelectorAll('.board-section[data-section-kind="tag"]').length >= 4`, { label: "mobile tag frames" });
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
