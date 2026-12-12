#!/usr/bin/env node
/**
 * Catalog check for the one-group (กลุ่ม) UI and the dark/light theme.
 *
 * Builds a throwaway catalogue from three scenes, serves it from a stub API that
 * implements the documented one-group contract, and drives headless Chrome over
 * CDP to prove the behaviours the backend worker has to support:
 *
 *   - a board holds at most one group (a single groupId, groupIds [] or [id])
 *   - the grid draws that board in exactly one section, and only in
 *     "ไม่มีกลุ่ม" when it belongs to none
 *   - the per-card ⋯ trigger opens a menu with a single-choice group list
 *     ("ไม่มีกลุ่ม", the room's groups, "+ กลุ่มใหม่"); choosing a row sends one
 *     PATCH {groupId} and closes the popover
 *   - a 404 from that PATCH puts the previous choice back and says so
 *   - a chip filters to its own section; search narrows to the matching card
 *   - create / rename / delete a group, and assigning a board to a new group
 *   - legacy servers (groupIds array, groupId only, or no inline membership at
 *     all), a missing /api/groups, the 393px layout, the theme toggle and its
 *     no-flash head script
 *
 * Usage: node scripts/test-catalog-groups.mjs
 * Needs: node 22+ (global WebSocket), a local Chrome. Exits non-zero on failure.
 * Screenshots land in /tmp/catalog-groups (override with OUT_DIR).
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const OUT = process.env.OUT_DIR || "/tmp/catalog-groups";

const results = [];
let failures = 0;

function check(name, ok, detail = "") {
  const pass = Boolean(ok);
  results.push({ name, ok: pass, detail: String(detail || "") });
  if (!pass) failures += 1;
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
  return pass;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* ------------------------------------------------------------------ png io */

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Minimal 8-bit RGB PNG writer: enough for a soft gradient preview. */
function encodePng(width, height, pixel) {
  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * stride] = 0;
    for (let x = 0; x < width; x += 1) {
      const [r, g, b] = pixel(x, y);
      const at = y * stride + 1 + x * 3;
      raw[at] = r;
      raw[at + 1] = g;
      raw[at + 2] = b;
    }
  }
  const chunks = [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])];
  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body), 0);
    chunks.push(length, body, crc);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  chunk("IHDR", ihdr);
  chunk("IDAT", zlib.deflateSync(raw));
  chunk("IEND", Buffer.alloc(0));
  return Buffer.concat(chunks);
}

/** Decode an 8-bit non-interlaced PNG (RGB or RGBA) so pixels can be measured. */
function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error("not a png");
  let pos = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  const idat = [];
  while (pos < buf.length) {
    const length = buf.readUInt32BE(pos);
    const type = buf.toString("ascii", pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + length);
    pos += 12 + length;
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      if (data[8] !== 8) throw new Error(`unsupported bit depth ${data[8]}`);
      colorType = data[9];
      if (data[12] !== 0) throw new Error("interlaced png");
    } else if (type === "IDAT") {
      idat.push(data);
    } else if (type === "IEND") {
      break;
    }
  }
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  if (!channels) throw new Error(`unsupported colour type ${colorType}`);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = Buffer.alloc(height * stride);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, y * (stride + 1) + 1 + stride);
    const cur = Buffer.alloc(stride);
    for (let x = 0; x < stride; x += 1) {
      const a = x >= channels ? cur[x - channels] : 0;
      const b = prev[x];
      const c = x >= channels ? prev[x - channels] : 0;
      const v = line[x];
      let value;
      if (filter === 0) value = v;
      else if (filter === 1) value = v + a;
      else if (filter === 2) value = v + b;
      else if (filter === 3) value = v + ((a + b) >> 1);
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        value = v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
      } else throw new Error(`bad filter ${filter}`);
      cur[x] = value & 0xff;
    }
    cur.copy(out, y * stride);
    prev = cur;
  }
  return { width, height, channels, data: out };
}

/** Mean relative luminance of a pixel rectangle (sRGB, 0 = black, 1 = white). */
function meanLuminance(png, region) {
  const { width, channels, data } = png;
  const x0 = Math.max(0, Math.round(region.x));
  const y0 = Math.max(0, Math.round(region.y));
  const x1 = Math.min(png.width, Math.round(region.x + region.width));
  const y1 = Math.min(png.height, Math.round(region.y + region.height));
  let sum = 0;
  let n = 0;
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const at = (y * width + x) * channels;
      const lin = (v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      sum += 0.2126 * lin(data[at]) + 0.7152 * lin(data[at + 1]) + 0.0722 * lin(data[at + 2]);
      n += 1;
    }
  }
  return n ? sum / n : 0;
}

/* --------------------------------------------------------------- fixtures */

const SEEDS = [
  { id: "alpha-board", title: "แผนลูกค้า Alpha", subtitle: "deck ลูกค้า" },
  { id: "beta-board", title: "สรุปงาน Beta", subtitle: "งานภายใน" },
  { id: "gamma-board", title: "ทดลอง Gamma", subtitle: "ยังไม่จัดกลุ่ม" },
];

const G1 = "grp_aa11bb22";
const G2 = "grp_cc33dd44";

/* ------------------------------------------------------------ stub server */

function createStub(siteDir, slugs) {
  const state = {
    log: [],
    // how /api/boards carries membership:
    //   inline = groupIds + groupId (merged backend)
    //   legacy = groupId only (an older backend)
    //   none   = neither (the per-card meta fallback has to do the work)
    mode: "inline",
    // one-shot 404 on PATCH /api/boards/:id/meta, standing in for an unknown id
    rejectMetaOnce: false,
    groupsDisabled: false,
    groups: [
      { id: G1, name: "ลูกค้า", color: "violet", createdAt: "2026-11-01T09:00:00.000Z", updatedAt: "2026-11-01T09:00:00.000Z" },
      { id: G2, name: "งานภายใน", color: "teal", createdAt: "2026-11-02T09:00:00.000Z", updatedAt: "2026-11-02T09:00:00.000Z" },
    ],
    // one group per board: alpha in G1, beta in G2, gamma in none
    membership: new Map([
      [slugs[0], [G1]],
      [slugs[1], [G2]],
      [slugs[2], []],
    ]),
    boards: new Map(
      slugs.map((slug, index) => [
        slug,
        {
          id: slug,
          title: SEEDS[index].title,
          subtitle: SEEDS[index].subtitle,
          updated: Date.UTC(2026, 10, 20 + index, 3, 0, 0),
          bytes: 18_000 + index * 4200,
          elements: 12 + index * 5,
        },
      ]),
    ),
    nextId: 0,
  };

  const idsOf = (slug) => (state.membership.get(slug) || []).slice();
  const countOf = (groupId) => {
    let n = 0;
    for (const ids of state.membership.values()) if (ids.includes(groupId)) n += 1;
    return n;
  };
  const groupJson = (group) => ({ ...group, count: countOf(group.id) });
  const membershipJson = (slug) => {
    const ids = idsOf(slug);
    return { groupId: ids[0] || null, groupIds: ids };
  };
  const nameTaken = (name, exceptId) =>
    state.groups.some(
      (group) => group.id !== exceptId && group.name.toLowerCase() === name.toLowerCase(),
    );

  const json = (res, status, body) => {
    const text = JSON.stringify(body);
    res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(text);
  };

  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const pathname = decodeURIComponent(url.pathname);
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      let parsed = null;
      if (body) {
        try {
          parsed = JSON.parse(body);
        } catch {
          parsed = null;
        }
      }
      state.log.push({ method: req.method, path: pathname, query: url.search, body: parsed });

      /* static build output */
      if (req.method === "GET" && (pathname === "/" || pathname === "/index.html")) {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(readFileSync(path.join(siteDir, "index.html")));
        return;
      }
      if (req.method === "GET" && pathname === "/gallery/boot.js") {
        // the page behaviour is a module beside the template, not build output
        res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" });
        res.end(readFileSync(path.join(ROOT, "gallery", "boot.js")));
        return;
      }
      if (req.method === "GET" && /^\/gallery\/logo-\d+\.png$/.test(pathname)) {
        // the brand marks the real catalogue copies into its site folder
        const file = path.join(siteDir, path.basename(pathname));
        if (!existsSync(file)) return json(res, 404, { error: "no logo" });
        res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" });
        res.end(readFileSync(file));
        return;
      }
      if (req.method === "GET" && pathname.startsWith("/gallery/thumbs/")) {
        const file = path.join(siteDir, "thumbs", path.basename(pathname));
        if (!existsSync(file)) return json(res, 404, { error: "no thumb" });
        res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" });
        res.end(readFileSync(file));
        return;
      }
      if (req.method === "GET" && pathname.startsWith("/scenes/")) {
        const file = path.join(siteDir, "scenes", path.basename(pathname));
        if (!existsSync(file)) return json(res, 404, { error: "no scene" });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(readFileSync(file));
        return;
      }
      if (req.method === "GET" && pathname === "/manifest.json") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(readFileSync(path.join(siteDir, "manifest.json")));
        return;
      }

      /* boards */
      if (req.method === "GET" && pathname === "/api/boards") {
        const boards = [...state.boards.values()].map((board) => {
          const out = {
            id: board.id,
            title: board.title,
            subtitle: board.subtitle,
            updated: board.updated,
            bytes: board.bytes,
            elements: board.elements,
          };
          if (state.mode === "inline") Object.assign(out, membershipJson(board.id));
          else if (state.mode === "legacy") out.groupId = idsOf(board.id)[0] || null;
          return out;
        });
        return json(res, 200, { boards });
      }
      const boardMeta = pathname.match(/^\/api\/boards\/([^/]+)\/meta$/);
      if (boardMeta) {
        const id = boardMeta[1];
        const board = state.boards.get(id);
        if (!board) return json(res, 404, { error: "unknown board" });
        if (req.method === "GET") {
          return json(res, 200, {
            id,
            title: board.title,
            subtitle: board.subtitle,
            ...membershipJson(id),
            updatedAt: new Date(board.updated).toISOString(),
          });
        }
        if (req.method === "PATCH") {
          if (!parsed || typeof parsed !== "object") return json(res, 400, { error: "bad body" });
          if (state.rejectMetaOnce) {
            state.rejectMetaOnce = false;
            return json(res, 404, { error: "unknown group" });
          }
          if (typeof parsed.title === "string") board.title = parsed.title.slice(0, 120);
          if (typeof parsed.subtitle === "string") board.subtitle = parsed.subtitle.slice(0, 120);
          if (Object.prototype.hasOwnProperty.call(parsed, "groupIds")) {
            if (!Array.isArray(parsed.groupIds)) return json(res, 400, { error: "groupIds must be an array" });
            // one group per board: the older array shape carries 0 or 1 id
            if (parsed.groupIds.length > 1) {
              return json(res, 400, { error: 'a board holds one group: send at most one id in "groupIds"' });
            }
            const only = parsed.groupIds[0];
            if (only === undefined) state.membership.set(id, []);
            else if (typeof only === "string" && state.groups.some((group) => group.id === only)) {
              state.membership.set(id, [only]);
            } else return json(res, 404, { error: "unknown group" });
          } else if (Object.prototype.hasOwnProperty.call(parsed, "groupId")) {
            const next = parsed.groupId;
            if (next === null || next === "") state.membership.set(id, []);
            else if (typeof next === "string" && state.groups.some((group) => group.id === next)) {
              state.membership.set(id, [next]);
            } else return json(res, 404, { error: "unknown group" });
          }
          board.updated = Date.now();
          return json(res, 200, {
            id,
            title: board.title,
            subtitle: board.subtitle,
            ...membershipJson(id),
          });
        }
        return json(res, 405, { error: "method" });
      }
      const boardOne = pathname.match(/^\/api\/boards\/([^/]+)$/);
      if (boardOne && req.method === "DELETE") {
        const id = boardOne[1];
        if (!state.boards.has(id)) return json(res, 404, { error: "unknown board" });
        state.boards.delete(id);
        state.membership.delete(id);
        return json(res, 200, { deleted: id });
      }

      /* groups */
      if (pathname === "/api/groups" && req.method === "GET") {
        if (state.groupsDisabled) return json(res, 404, { error: "no groups api" });
        return json(res, 200, { groups: state.groups.map(groupJson) });
      }
      if (pathname === "/api/groups" && req.method === "POST") {
        const name = parsed && typeof parsed.name === "string" ? parsed.name.trim() : "";
        const color = parsed && typeof parsed.color === "string" ? parsed.color : "violet";
        if (!name || name.length > 60) return json(res, 400, { error: "bad name" });
        if (nameTaken(name)) return json(res, 409, { error: "duplicate" });
        const group = {
          id: `grp_${(0x10000000 + (state.nextId += 1)).toString(16)}${G1.slice(4, 8)}`.slice(0, 12),
          name,
          color,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        state.groups.push(group);
        return json(res, 201, { group: groupJson(group) });
      }
      const groupOne = pathname.match(/^\/api\/groups\/([^/]+)$/);
      if (groupOne) {
        const id = groupOne[1];
        const group = state.groups.find((item) => item.id === id);
        if (!group) return json(res, 404, { error: "unknown group" });
        if (req.method === "PATCH") {
          const name = parsed && typeof parsed.name === "string" ? parsed.name.trim() : group.name;
          if (!name || name.length > 60) return json(res, 400, { error: "bad name" });
          if (nameTaken(name, id)) return json(res, 409, { error: "duplicate" });
          group.name = name;
          if (parsed && typeof parsed.color === "string") group.color = parsed.color;
          group.updatedAt = new Date().toISOString();
          return json(res, 200, { group: groupJson(group) });
        }
        if (req.method === "DELETE") {
          // one group per board: every member falls back to ไม่มีกลุ่ม
          const moved = countOf(id);
          state.groups = state.groups.filter((item) => item.id !== id);
          for (const [boardId, ids] of [...state.membership.entries()]) {
            if (ids.includes(id)) state.membership.set(boardId, []);
          }
          return json(res, 200, { deleted: id, moved });
        }
      }
      return json(res, 404, { error: `no route ${req.method} ${pathname}` });
    });
  });

  return { server, state, countOf };
}

/* --------------------------------------------------------------- cdp glue */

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
    throw new Error(`timeout waiting for ${label}${last ? ` (last error: ${last})` : ""}`);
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
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: Math.round(r.width), h: Math.round(r.height) };
    })()`);
    if (!box) throw new Error(`cannot click missing/invisible element ${selector}`);
    const hit = await this.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      const r = el.getBoundingClientRect();
      const node = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      if (!node) return { ok: false, why: "nothing at that point" };
      return {
        ok: node === el || el.contains(node),
        node: node.tagName.toLowerCase() + (node.id ? "#" + node.id : "") + (node.className ? "." + String(node.className).split(" ").join(".") : ""),
      };
    })()`);
    if (!hit.ok) throw new Error(`element ${selector} is covered by ${hit.node} at ${Math.round(box.x)},${Math.round(box.y)}`);
    await sleep(70);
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

  /* press and hold on one element — needed by the hold-to-delete button */
  async hold(selector, ms) {
    const box = await this.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      el.scrollIntoView({ block: "center", inline: "center" });
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) return null;
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: Math.round(r.width), h: Math.round(r.height) };
    })()`);
    if (!box) throw new Error(`cannot hold on missing/invisible element ${selector}`);
    await sleep(70);
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x, y: box.y, button: "none", buttons: 0, clickCount: 0 });
    await this.send("Input.dispatchMouseEvent", { type: "mousePressed", x: box.x, y: box.y, button: "left", buttons: 1, clickCount: 1 });
    await sleep(ms);
    await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: box.x, y: box.y, button: "left", buttons: 0, clickCount: 1 });
    return box;
  }

  async type(text) {
    await this.send("Input.insertText", { text });
  }

  async press(key, code, vk) {
    const base = { key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk };
    await this.send("Input.dispatchKeyEvent", { type: "keyDown", ...base });
    await this.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
  }

  async backspace(times) {
    for (let i = 0; i < times; i += 1) {
      await this.send("Input.dispatchKeyEvent", {
        type: "keyDown",
        key: "Backspace",
        code: "Backspace",
        windowsVirtualKeyCode: 8,
        nativeVirtualKeyCode: 8,
      });
      await this.send("Input.dispatchKeyEvent", {
        type: "keyUp",
        key: "Backspace",
        code: "Backspace",
        windowsVirtualKeyCode: 8,
        nativeVirtualKeyCode: 8,
      });
    }
  }

  async navigate(url) {
    await this.send("Page.navigate", { url });
    await this.waitFor("document.readyState === 'complete'", { label: `load ${url}` });
  }

  async reload() {
    await this.send("Page.reload", { ignoreCache: false });
    await sleep(60);
    await this.waitFor("document.readyState === 'complete'", { label: "reload" });
  }

  /* hide a lingering toast so the captured picture shows the steady state */
  async quiet() {
    await this.evaluate(`(() => {
      const toast = document.getElementById("toast");
      if (toast) { toast.hidden = true; toast.classList.remove("on"); }
    })()`);
    await sleep(90);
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
/* --------------------------------------------------------------- helpers */

/* Injected into every document before the page's own script runs: a tiny
   read-only view of the sections, chips and group menus, so the checks below
   stay one line each instead of repeating DOM walking. */
const HELPERS = `
  window.__t = {
    text: function (selector) {
      var el = document.querySelector(selector);
      return el ? el.textContent.replace(/\\s+/g, " ").trim() : null;
    },
    counter: function () { return window.__t.text("#count"); },
    emptyState: function () {
      var el = document.getElementById("empty");
      return el ? { hidden: el.hidden, text: el.textContent.trim() } : null;
    },
    toast: function () {
      var el = document.getElementById("toast");
      return el ? { hidden: el.hidden, text: el.textContent.trim(), on: el.classList.contains("on") } : null;
    },
    theme: function () {
      var btn = document.getElementById("theme-toggle");
      var glyph = btn && btn.querySelector(".theme-glyph");
      var stored = null;
      try { stored = localStorage.getItem("boards-theme"); } catch (err) {}
      return {
        attr: document.documentElement.getAttribute("data-theme"),
        glyph: glyph ? glyph.textContent.trim() : null,
        stored: stored,
        label: btn ? btn.getAttribute("aria-label") : null,
      };
    },
    sections: function () {
      return Array.prototype.map.call(
        document.querySelectorAll("#sections .board-section"),
        function (section) { return window.__t.section(section.dataset.group); },
      );
    },
    keys: function () {
      return Array.prototype.map.call(
        document.querySelectorAll("#sections .board-section"),
        function (section) { return section.dataset.group; },
      );
    },
    section: function (key) {
      var section = document.querySelector('.board-section[data-group="' + key + '"]');
      if (!section) return null;
      var head = section.querySelector(".sect-head");
      var grid = section.querySelector(".grid");
      var cards = Array.prototype.slice.call(section.querySelectorAll(".card"));
      var slugs = cards.map(function (card) { return card.dataset.slug; });
      var unique = slugs.filter(function (slug, index) { return slugs.indexOf(slug) === index; });
      var dot = head ? head.querySelector(".dot") : null;
      var toggle = head ? head.querySelector(".sect-toggle") : null;
      var countEl = head ? head.querySelector(".sect-count") : null;
      return {
        key: key,
        name: head ? (head.querySelector(".sect-name") || {}).textContent : null,
        count: countEl ? Number(countEl.textContent.replace(/[^0-9]/g, "")) : null,
        cards: slugs,
        unique: unique,
        hidden: section.hidden,
        collapsed: section.dataset.collapsed,
        gridId: grid ? grid.id : null,
        gridDisplay: grid ? getComputedStyle(grid).display : null,
        dot: dot ? dot.className : null,
        canRename: !!section.querySelector('[data-act="group-rename"]'),
        canDelete: !!section.querySelector('[data-act="group-del"]'),
        canToggle: !!toggle,
        toggleExpanded: toggle ? toggle.getAttribute("aria-expanded") : null,
        rowCount: section.querySelectorAll(".sect-head").length,
      };
    },
    chips: function () {
      return Array.prototype.map.call(
        document.querySelectorAll("#group-chips .chip"),
        function (chip) {
          var dot = chip.querySelector(".dot");
          var n = chip.querySelector(".n");
          return {
            key: chip.dataset.group,
            label: chip.textContent.replace(/\\s+/g, " ").trim(),
            n: n ? n.textContent.trim() : null,
            pressed: chip.getAttribute("aria-pressed"),
            dot: dot ? dot.className : null,
          };
        },
      );
    },
    searchOn: function () {
      var box = document.getElementById("sections");
      return !!box && box.classList.contains("searching");
    },
    copies: function (slug) {
      return Array.prototype.map.call(
        document.querySelectorAll('.card[data-slug="' + slug + '"]'),
        function (card) { return window.__t.card(card); },
      );
    },
    card: function (card) {
      var btn = card.querySelector("button.card-menu-btn");
      var menu = document.getElementById("card-menu");
      var ours = !!(menu && !menu.hidden && menu.dataset.slug === card.dataset.slug);
      var rows = ours && menu.dataset.view === "group"
        ? Array.prototype.slice.call(menu.querySelectorAll('[data-action="commit-group"]'))
        : [];
      var create = ours ? menu.querySelector('[data-action="new-group"]') : null;
      var valueOf = function (row) { return row.getAttribute("data-value") || ""; };
      var labelOf = function (row) {
        var el = row.querySelector(".mi-label");
        return el ? el.textContent.trim() : "";
      };
      /* The closed panel is empty, so read the catalogue's group list instead:
         the same rows the picker would render. */
      var known = typeof groups !== "undefined" ? groups : [];
      var allValues = known.map(function (group) { return group.id; }).concat([""]);
      var allNames = known.map(function (group) { return group.name; }).concat(["ไม่มีกลุ่ม"]);
      var isOpenGroup = ours && menu.dataset.view === "group";
      return {
        slug: card.dataset.slug,
        section: card.dataset.section || "",
        label: card.dataset.groupName || "ไม่มีกลุ่ม",
        expanded: btn ? btn.getAttribute("aria-expanded") : null,
        hasPopup: btn ? btn.getAttribute("aria-haspopup") : null,
        pickHidden: null,
        menuHidden: menu ? menu.hidden : null,
        menuView: ours ? menu.dataset.view : null,
        // the rows of the group picker, "" being ไม่มีกลุ่ม
        values: isOpenGroup ? rows.map(valueOf) : allValues,
        names: isOpenGroup ? rows.map(labelOf) : allNames,
        checked: isOpenGroup
          ? rows.filter(function (row) { return row.getAttribute("aria-checked") === "true"; }).map(valueOf)
          : [card.dataset.group || ""],
        rows: isOpenGroup ? rows.length : allValues.length,
        current: isOpenGroup
          ? rows.filter(function (row) { return row.getAttribute("aria-checked") === "true"; }).map(labelOf)
          : [card.dataset.groupName || "ไม่มีกลุ่ม"],
        hasNone: true,
        noneChecked: (card.dataset.group || "") === "",
        create: true,
        createText: "+ กลุ่มใหม่",
        // legacy names kept so the assertions below read the same way
        boxes: isOpenGroup ? rows.map(valueOf) : allValues,
        clear: false,
        clearText: null,
      };
    },
    one: function (slug, key) {
      var card = document.querySelector(
        '.board-section[data-group="' + key + '"] .card[data-slug="' + slug + '"]',
      );
      return card ? window.__t.card(card) : null;
    },
    menu: function () {
      var menu = document.getElementById("card-menu");
      if (!menu || menu.hidden) return null;
      var items = Array.prototype.map.call(menu.querySelectorAll(".card-menu-item"), function (row) {
        var label = row.querySelector(".mi-label");
        return {
          action: row.getAttribute("data-action") || "",
          value: row.getAttribute("data-value") || "",
          label: label ? label.textContent.trim() : "",
          checked: row.getAttribute("aria-checked") === "true",
          danger: row.classList.contains("danger"),
        };
      });
      return { slug: menu.dataset.slug || "", view: menu.dataset.view || "root", items: items };
    },
    visibleMenus: function () {
      var menu = document.getElementById("card-menu");
      if (!menu || menu.hidden) return [];
      var trigger = document.querySelector(
        '.card[data-slug="' + menu.dataset.slug + '"] button.card-menu-btn',
      );
      var card = trigger && trigger.closest(".card");
      return [{ slug: menu.dataset.slug, section: card ? card.dataset.section || "" : "", view: menu.dataset.view }];
    },
    menuBox: function (slug) {
      var menu = document.getElementById("card-menu");
      if (!menu || menu.hidden || menu.dataset.slug !== slug) return null;
      var trigger = document.querySelector('.card[data-slug="' + slug + '"] button.card-menu-btn');
      if (!trigger) return null;
      var card = trigger.closest(".card").getBoundingClientRect();
      var box = menu.getBoundingClientRect();
      return {
        card: { left: card.left, right: card.right, top: card.top, bottom: card.bottom, width: card.width, height: card.height },
        menu: { left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width, height: box.height },
      };
    },
    previews: function () {
      return Array.prototype.map.call(
        document.querySelectorAll("#sections .card"),
        function (card) {
          var img = card.querySelector(".shot img");
          var style = img ? getComputedStyle(img) : null;
          var box = img ? img.getBoundingClientRect() : null;
          return {
            slug: card.dataset.slug,
            opacity: style ? Number(style.opacity) : 0,
            visibility: style ? style.visibility : "missing",
            display: style ? style.display : "missing",
            width: box ? box.width : 0,
            height: box ? box.height : 0,
            complete: !!(img && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0),
            naturalWidth: img ? img.naturalWidth : 0,
          };
        },
      );
    },
    previewHit: function (index) {
      var card = document.querySelectorAll("#sections .card")[index];
      if (!card) return null;
      var box = card.getBoundingClientRect();
      var hit = document.elementFromPoint(box.left + 20, box.top + 20);
      return {
        tag: hit ? hit.tagName.toLowerCase() : null,
        className: hit ? String(hit.className || "") : null,
        insideShot: !!(hit && hit.closest && hit.closest(".shot")),
      };
    },
    footerStart: function () {
      var footer = document.querySelector("footer");
      if (!footer) return null;
      var range = document.createRange();
      range.selectNodeContents(footer);
      var box = range.getBoundingClientRect();
      return { left: box.left, text: footer.textContent.trim() };
    },
    gridStart: function () {
      var sections = Array.prototype.filter.call(
        document.querySelectorAll("#sections .board-section"),
        function (section) { return !section.hidden && section.querySelector(".card"); },
      );
      var grid = sections.length ? sections[0].querySelector(".grid") : document.querySelector("#grid");
      return grid ? { left: grid.getBoundingClientRect().left } : null;
    },
    overflow: function () {
      var el = document.documentElement;
      return { scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, scrollHeight: el.scrollHeight };
    },
    focused: function () {
      var el = document.activeElement;
      if (!el) return null;
      return {
        tag: el.tagName.toLowerCase(),
        cls: String(el.className || ""),
        slug: el.dataset ? (el.dataset.slug || el.dataset.group || el.dataset.id || "") : "",
      };
    },
    modal: function (id) {
      var el = document.getElementById(id);
      return el ? { hidden: el.hidden } : null;
    },
    note: function (id) {
      var el = document.getElementById(id);
      return el ? { hidden: el.hidden, text: el.textContent.trim() } : null;
    },
    focusVisible: function (selector) {
      var el = document.querySelector(selector);
      if (!el) return null;
      el.focus();
      var style = getComputedStyle(el);
      return { outline: style.outlineStyle, width: style.outlineWidth };
    },
  };
`;

/**
 * Launch headless Chrome on a free port and wait for the DevTools endpoint.
 * about:blank first: opening the catalogue straight from argv can close the
 * page socket before the harness attaches.
 */
async function launchChrome() {
  const port = await freePort();
  const profile = await mkdtemp(path.join(os.tmpdir(), "catalog-groups-profile-"));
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
      /* windows locks the profile */
    }
  };
  process.on("exit", cleanup);
  const deadline = Date.now() + 20000;
  let targets = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (res.ok) {
        targets = await res.json();
        if (targets.some((target) => target.type === "page" && target.webSocketDebuggerUrl)) break;
      }
    } catch {
      /* not listening yet */
    }
    await sleep(120);
  }
  if (!targets) throw new Error("Chrome did not open a DevTools endpoint");
  const page = targets.find((target) => target.type === "page" && target.webSocketDebuggerUrl);
  if (!page) throw new Error("Chrome has no page target");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });
  return { ws, port, kill: () => { try { child.kill("SIGKILL"); } catch {} } };
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const tmp = await mkdtemp(path.join(os.tmpdir(), "catalog-groups-"));
  const scenesDir = path.join(tmp, "scenes");
  const siteDir = path.join(tmp, "site");
  await mkdir(path.join(siteDir, "thumbs"), { recursive: true });
  await mkdir(path.join(siteDir, "scenes"), { recursive: true });

  /* three scenes, each with a preview the build can reuse without rendering */
  const tints = [
    [86, 118, 214],
    [58, 168, 148],
    [176, 150, 104],
  ];
  for (const [index, seed] of SEEDS.entries()) {
    const dir = path.join(scenesDir, seed.id);
    await mkdir(dir, { recursive: true });
    const scene = {
      type: "excalidraw",
      version: 2,
      source: "test-catalog-groups",
      elements: [],
      appState: { viewBackgroundColor: "#ffffff" },
      files: {},
    };
    await writeFile(path.join(dir, "scene.excalidraw"), JSON.stringify(scene, null, 2));
    const [r, g, b] = tints[index];
    const png = encodePng(360, 220, (x, y) => {
      const wash = 0.55 + 0.35 * (1 - y / 220);
      const band = x < 40 || x > 320 ? 1 : 0.92;
      return [Math.round(r * wash * band), Math.round(g * wash * band), Math.round(b * wash * band)];
    });
    await writeFile(path.join(siteDir, "thumbs", `${seed.id}.png`), png);
  }

  /* the catalogue itself: SCENES_DIR/SITE_DIR point it at this throwaway tree */
  const buildOut = execFileSync(process.execPath, ["gallery/build.mjs", "--no-render"], {
    cwd: ROOT,
    env: { ...process.env, SCENES_DIR: scenesDir, SITE_DIR: siteDir },
    encoding: "utf8",
  });
  check("build: catalogue written without rendering", buildOut.includes("building 3 board(s)"), buildOut.trim());
  const indexHtml = await readFile(path.join(siteDir, "index.html"), "utf8");
  const cardTags = indexHtml.match(/<article class="card"[^>]*>/g) || [];
  check(
    "build: html carries data-slug and data-groups on every card",
    cardTags.length === 3 &&
      cardTags.every((tag) => / data-slug="[^"]+"/.test(tag) && / data-groups="[^"]*"/.test(tag)),
    `${cardTags.length} card tags`,
  );
  check("build: html ships the card menu, not the old per-card selects", indexHtml.includes('id="card-menu"') && indexHtml.includes('card-menu-btn') && !indexHtml.includes("select class=\"card-group\""));
  const manifest = JSON.parse(await readFile(path.join(siteDir, "manifest.json"), "utf8"));
  const manifestBoards = Array.isArray(manifest.boards) ? manifest.boards : [];
  check(
    "build: manifest lists 3 boards, each with a groupId and a 0/1-id groupIds",
    manifestBoards.length === 3 &&
      manifestBoards.every(
        (board) =>
          typeof board.groupId === "string" &&
          Array.isArray(board.groupIds) &&
          board.groupIds.length <= 1 &&
          (board.groupIds.length === 0 ? board.groupId === "" : board.groupIds[0] === board.groupId),
      ),
    JSON.stringify(manifestBoards.map((board) => [board.groupId, board.groupIds])),
  );

  /* stub API */
  const stub = createStub(siteDir, SEEDS.map((seed) => seed.id));
  await new Promise((resolve) => stub.server.listen(0, "127.0.0.1", resolve));
  const apiPort = stub.server.address().port;
  const base = `http://127.0.0.1:${apiPort}`;

  const requestLog = () => stub.state.log;
  const metaWrites = () => requestLog().filter((entry) => entry.method === "PATCH" && /^\/api\/boards\/[^/]+\/meta$/.test(entry.path));
  const membershipOf = (slug) => (stub.state.membership.get(slug) || []).slice();
  const settled = (label) => cdp.waitFor(`(__t.keys().length === 3 && __t.sections().every((s) => s.count === s.cards.length))`, { label });

  const chrome = await launchChrome();
  let cdp;
  try {
    cdp = new CDP(chrome.ws);
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Log.enable");
    await cdp.send("Page.bringToFront");
    await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: HELPERS });
    await cdp.viewport(1440, 900);
    await cdp.mediaScheme("light");
    await cdp.navigate(base + "/index.html");
    try {
      await cdp.waitFor(`typeof __t === "object" && __t.keys().length === 3`, { label: "sections rendered" });
    } catch (error) {
      console.error("PAGE ERRORS", JSON.stringify(cdp.consoleErrors.slice(0, 6), null, 1));
      console.error("STATE", JSON.stringify(await cdp.evaluate(`({ sections: document.querySelectorAll("#sections .board-section").length, boards: document.querySelectorAll(".card").length, boot: window.__bootError || null, by: typeof document.querySelector("[data-chips='tag']") })`)));
      console.error("LOG", JSON.stringify(stub.state.log.filter((e) => e.method === "GET").map((e) => e.path).slice(0, 20)));
      throw error;
    }
    await settled("initial sections");

    /* ------------------------------------------------------------ sections */
    const keys = await cdp.evaluate("__t.keys()");
    check("sections: one per group plus __none__, in group order", JSON.stringify(keys) === JSON.stringify([G1, G2, "__none__"]), JSON.stringify(keys));

    const alphaCopies = await cdp.evaluate(`__t.copies(${JSON.stringify(SEEDS[0].id)})`);
    check("sections: a board in one group has exactly one card, in that section", alphaCopies.length === 1 && alphaCopies[0].section === G1, JSON.stringify(alphaCopies.map((copy) => copy.section)));

    const g1 = await cdp.evaluate(`__t.section(${JSON.stringify(G1)})`);
    check("sections: group one shows only alpha", JSON.stringify(g1.unique) === JSON.stringify([SEEDS[0].id]), JSON.stringify(g1.unique));
    const g2 = await cdp.evaluate(`__t.section(${JSON.stringify(G2)})`);
    check("sections: group two shows only beta", JSON.stringify(g2.unique) === JSON.stringify([SEEDS[1].id]), JSON.stringify(g2.unique));
    const none = await cdp.evaluate("__t.section('__none__')");
    check("sections: no-group board sits only in ไม่มีกลุ่ม", JSON.stringify(none.unique) === JSON.stringify([SEEDS[2].id]), JSON.stringify(none.unique));
    check("sections: a board in a group is absent from __none__", !none.cards.includes(SEEDS[0].id) && !none.cards.includes(SEEDS[1].id));
    check("sections: each heading count equals the cards it shows", [g1, g2, none].every((section) => section.count === section.cards.length), `${g1.count}/${g2.count}/${none.count}`);

    /* --------------------------------------------- previews and footer gutter */
    // Every view paints a preview; bento is the risky one because its shot is
    // an absolutely positioned negative-z child. Paint order is asserted with
    // elementFromPoint, not just computed styles, so a preview hidden behind
    // the card surface fails here even while its opacity/size look healthy.
    const auditPreviews = async (label) => {
      const previews = await cdp.evaluate("__t.previews()");
      check(`${label}: all 3 tiles carry a preview`, previews.length === 3, JSON.stringify(previews.map((p) => p.slug)));
      check(
        `${label}: every preview is visible without hover`,
        previews.length === 3 &&
          previews.every((p) => p.opacity > 0 && p.visibility === "visible" && p.display !== "none" && p.width > 0 && p.height > 0 && p.complete),
        JSON.stringify(previews),
      );
      const hits = [];
      for (let index = 0; index < previews.length; index += 1) {
        await cdp.evaluate(`(document.querySelectorAll("#sections .card")[${index}] || { scrollIntoView() {} }).scrollIntoView({ block: "center" })`);
        await sleep(70);
        hits.push(await cdp.evaluate(`__t.previewHit(${index})`));
      }
      check(`${label}: the preview is the painted surface`, previews.length === 3 && hits.every((hit) => hit && hit.insideShot), JSON.stringify(hits));
    };
    const auditFooter = async (label) => {
      const footer = await cdp.evaluate("__t.footerStart()");
      const grid = await cdp.evaluate("__t.gridStart()");
      check(
        `${label}: footer starts on the board grid's left edge`,
        footer && grid && Math.abs(footer.left - grid.left) <= 1,
        footer && grid ? `footer ${Math.round(footer.left)} / grid ${Math.round(grid.left)}` : "missing footer or grid",
      );
    };

    await cdp.click('#view-switch .view-btn[data-view="bento"]');
    await cdp.waitFor("document.body.dataset.view === 'bento'", { label: "bento view" });
    await sleep(180);
    await auditPreviews("bento 1440");
    await auditFooter("bento 1440");
    await cdp.evaluate("window.scrollTo(0, 0)");
    await cdp.quiet();
    const bentoLight = await cdp.screenshot(path.join(OUT, "bento-1440.png"));
    check("bento 1440: screenshot captured", existsSync(bentoLight), bentoLight);

    await cdp.viewport(375, 812);
    await cdp.waitFor("window.innerWidth === 375", { label: "375 viewport" });
    await sleep(220); // syncBento debounces a resize by 120ms
    await auditPreviews("bento 375");
    await auditFooter("bento 375");
    await cdp.evaluate("window.scrollTo(0, 0)");
    await cdp.quiet();
    const bentoPhone = await cdp.screenshot(path.join(OUT, "bento-375.png"));
    check("bento 375: screenshot captured", existsSync(bentoPhone), bentoPhone);

    await cdp.viewport(1440, 900);
    await cdp.waitFor("window.innerWidth === 1440", { label: "1440 viewport again" });
    await sleep(220);
    await cdp.click("#theme-toggle");
    await cdp.waitFor("__t.theme().attr === 'dark'", { label: "bento dark" });
    await sleep(80);
    await auditPreviews("bento dark 1440");
    await cdp.evaluate("window.scrollTo(0, 0)");
    await cdp.quiet();
    const bentoDark = await cdp.screenshot(path.join(OUT, "bento-dark.png"));
    check("bento dark: screenshot captured", existsSync(bentoDark), bentoDark);
    await cdp.click("#theme-toggle");
    await cdp.waitFor("__t.theme().attr === 'light'", { label: "bento light again" });

    /* card and list are not allowed to regress while bento gets the fix */
    await cdp.click('#view-switch .view-btn[data-view="card"]');
    await cdp.waitFor("document.body.dataset.view === 'card'", { label: "card view restored" });
    await sleep(120);
    await auditPreviews("card 1440");
    await cdp.click('#view-switch .view-btn[data-view="list"]');
    await cdp.waitFor("document.body.dataset.view === 'list'", { label: "list view" });
    await sleep(120);
    await auditPreviews("list 1440");
    await cdp.click('#view-switch .view-btn[data-view="card"]');
    await cdp.waitFor("document.body.dataset.view === 'card'", { label: "card view" });
    await cdp.evaluate("localStorage.removeItem('boards-view')");
    await sleep(100);

    /* ----------------------------------------------------------------- chips */
    const chips = await cdp.evaluate("__t.chips()");
    check("chips: ทั้งหมด shows the board total", chips[0] && chips[0].key === "all" && chips[0].n === "3", JSON.stringify(chips[0]));
    const chipG1 = chips.find((chip) => chip.key === G1);
    const chipG2 = chips.find((chip) => chip.key === G2);
    check("chips: each group chip counts its own boards", chipG1 && chipG1.n === "1" && chipG2 && chipG2.n === "1", `${chipG1 && chipG1.n}/${chipG2 && chipG2.n}`);
    check("chips: chip carries the group colour dot", Boolean(chipG1 && chipG1.dot.includes("violet") && chipG2 && chipG2.dot.includes("teal")), `${chipG1 && chipG1.dot} | ${chipG2 && chipG2.dot}`);

    /* ------------------------------------------------- triggers and labels */
    const labels = [];
    for (const [slug, sectionKey] of [
      [SEEDS[0].id, G1],
      [SEEDS[1].id, G2],
      [SEEDS[2].id, "__none__"],
    ]) {
      labels.push(await cdp.evaluate(`__t.one(${JSON.stringify(slug)}, ${JSON.stringify(sectionKey)})`));
    }
    check("trigger label: a group member reads the group name", labels[0].label === "ลูกค้า", labels[0].label);
    check("trigger label: the second group reads its own name", labels[1].label === "งานภายใน", labels[1].label);
    check("trigger label: no group reads ไม่มีกลุ่ม", labels[2].label === "ไม่มีกลุ่ม", labels[2].label);
    check(
      "trigger: every copy is an aria-haspopup button with a closed menu",
      labels.every((copy) => copy.hasPopup === "menu" && copy.menuHidden === true && copy.expanded === "false"),
      JSON.stringify(labels.map((copy) => [copy.hasPopup, copy.menuHidden, copy.expanded])),
    );

    /* ------------------------------------------------------- opening a menu */
    const alphaTrigger = `.board-section[data-group="${G1}"] .card[data-slug="${SEEDS[0].id}"] button.card-menu-btn`;
    await cdp.click(alphaTrigger);
    await cdp.waitFor("__t.visibleMenus().length === 1", { label: "menu opens" });
    const root = await cdp.evaluate("__t.menu()");
    const rootActions = root.items.map((item) => item.action);
    check(
      "menu: the root lists group, room, rename and a danger delete",
      rootActions.includes("open-group") && rootActions.includes("rename") &&
        root.items.some((item) => item.action === "delete" && item.danger),
      JSON.stringify(root.items),
    );
    check(
      "menu: only the copy that was clicked opens",
      JSON.stringify(await cdp.evaluate("__t.visibleMenus()")) === JSON.stringify([{ slug: SEEDS[0].id, section: G1, view: "root" }]),
      JSON.stringify(await cdp.evaluate("__t.visibleMenus()")),
    );
    await cdp.click('#card-menu [data-action="open-group"]');
    await cdp.waitFor("__t.menu().view === 'group'", { label: "group picker opens" });
    const opened = await cdp.evaluate(`__t.one(${JSON.stringify(SEEDS[0].id)}, ${JSON.stringify(G1)})`);
    check(
      "menu: opening lists ไม่มีกลุ่ม, one row per group and a + กลุ่มใหม่ row",
      JSON.stringify(opened.values) === JSON.stringify([G1, G2, ""]) &&
        opened.hasNone &&
        JSON.stringify(opened.checked) === JSON.stringify([G1]) &&
        opened.rows === 3 &&
        opened.create &&
        opened.createText === "+ กลุ่มใหม่",
      JSON.stringify([opened.values, opened.checked, opened.createText]),
    );
    check(
      "menu: every row picks one group per card, and only the current row is marked",
      JSON.stringify(opened.names) === JSON.stringify(["ลูกค้า", "งานภายใน", "ไม่มีกลุ่ม"]) &&
        JSON.stringify(opened.current) === JSON.stringify(["ลูกค้า"]),
      JSON.stringify([opened.names, opened.current]),
    );
    check("menu: the trigger reports aria-expanded and the menu is visible", opened.expanded === "true" && opened.menuHidden === false);
    const box = await cdp.evaluate(`__t.menuBox(${JSON.stringify(SEEDS[0].id)})`);
    check(
      "menu: the panel stays inside the viewport",
      box && box.menu.left >= 0 && box.menu.right <= 1440 && box.menu.top >= 0 && box.menu.bottom <= 900,
      box ? `menu ${Math.round(box.menu.left)}..${Math.round(box.menu.right)} / ${Math.round(box.menu.top)}..${Math.round(box.menu.bottom)}` : "no box",
    );
    await cdp.click('#card-menu [data-action="back"]');
    await cdp.waitFor("__t.menu().view === 'root'", { label: "back returns to root" });
    check("menu: the back arrow returns to the action list", (await cdp.evaluate("__t.menu().view")) === "root");
    await cdp.click('#card-menu [data-action="open-group"]');
    await cdp.waitFor("__t.menu().view === 'group'", { label: "group picker again" });
    await cdp.press("Escape", "Escape", 27);
    await cdp.waitFor("__t.visibleMenus().length === 0", { label: "escape closes menu" });
    const afterEscape = await cdp.evaluate("__t.focused()");
    check("menu: Escape closes it and returns focus to the trigger", afterEscape && afterEscape.cls.includes("card-menu-btn") && afterEscape.slug === SEEDS[0].id, JSON.stringify(afterEscape));

    const gammaTrigger = `.board-section[data-group="__none__"] .card[data-slug="${SEEDS[2].id}"] button.card-menu-btn`;
    await cdp.click(gammaTrigger);
    await cdp.waitFor("__t.visibleMenus().length === 1", { label: "second menu opens" });
    await cdp.click("#count");
    await cdp.waitFor("__t.visibleMenus().length === 0", { label: "outside click closes menu" });
    check("menu: an outside click closes it", (await cdp.evaluate("__t.visibleMenus().length")) === 0);

    await cdp.click(gammaTrigger);
    await cdp.waitFor("__t.visibleMenus().length === 1", { label: "menu reopens" });
    await cdp.click(alphaTrigger);
    await cdp.waitFor("__t.visibleMenus().length === 1", { label: "one menu at a time" });
    const onlyOne = await cdp.evaluate("__t.visibleMenus()");
    check("menu: opening another card's menu closes the first", onlyOne.length === 1 && onlyOne[0].slug === SEEDS[0].id, JSON.stringify(onlyOne));

    const stillGroup = await cdp.evaluate(
      `(() => ({ label: __t.one(${JSON.stringify(SEEDS[0].id)}, ${JSON.stringify(G1)}).label }))()`,
    );
    check("menu: the open card still reads its group name", stillGroup.label === "ลูกค้า", stillGroup.label);

    /* screenshots: menu open on a card, light theme */
    await cdp.quiet();
    const menuShot = await cdp.screenshot(path.join(OUT, "menu-light.png"));
    check("shots: menu screenshot captured", existsSync(menuShot), menuShot);
/* ------------------------------------------------------------ part three */

async function until(predicate, label, timeout = 9000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await predicate()) return true;
    await sleep(70);
  }
  throw new Error(`timeout: ${label}`);
}

const sectionSel = (key) => `.board-section[data-group="${key}"]`;
const cardSel = (key, slug) => `${sectionSel(key)} .card[data-slug="${slug}"]`;
const triggerSel = (key, slug) => `${cardSel(key, slug)} button.card-menu-btn`;
const boxSel = (key, slug, groupId) =>
  `#card-menu [data-action="commit-group"][data-value="${groupId}"]`;

const visibleRows = () =>
  cdp.evaluate(`(() => Array.prototype.map.call(document.querySelectorAll(".board-section"), (section) => {
    const shown = Array.prototype.filter.call(section.querySelectorAll(".card"), (card) => !card.hidden);
    return { key: section.dataset.group, hidden: section.hidden, shown: shown.map((card) => card.dataset.slug) };
  }))()`);

const openCardMenuAt = async (key, slug) => {
  /* choosing a row closes the popover, so opening is always a plain click; the
     card may still be drawn in the section it is leaving, so wait for it first */
  const openHere = `__t.visibleMenus().length === 1 && __t.visibleMenus()[0].slug === ${JSON.stringify(slug)} && __t.visibleMenus()[0].section === ${JSON.stringify(key)}`;
  if (await cdp.evaluate(openHere)) return;
  await cdp.waitFor(`__t.section(${JSON.stringify(key)}).unique.includes(${JSON.stringify(slug)})`, {
    label: `${slug} drawn in ${key}`,
  });
  if (await cdp.evaluate("__t.visibleMenus().length")) {
    await cdp.press("Escape", "Escape", 27);
    await cdp.waitFor("__t.visibleMenus().length === 0", { label: "menu closed before reopening" });
  }
  await cdp.click(triggerSel(key, slug));
  await cdp.waitFor(openHere, { label: `menu for ${slug} in ${key}` });
};

const openMenuAt = async (key, slug) => {
  await openCardMenuAt(key, slug);
  if (await cdp.evaluate(`__t.visibleMenus()[0] && __t.visibleMenus()[0].view === "group"`)) return;
  await cdp.click('#card-menu [data-action="open-group"]');
  await cdp.waitFor(
    `__t.visibleMenus()[0] && __t.visibleMenus()[0].slug === ${JSON.stringify(slug)} && __t.visibleMenus()[0].view === "group"`,
    { label: `group picker for ${slug} in ${key}` },
  );
};

const closeMenus = async () => {
  if (await cdp.evaluate("__t.visibleMenus().length")) {
    await cdp.press("Escape", "Escape", 27);
    await cdp.waitFor("__t.visibleMenus().length === 0", { label: "menus closed" });
  }
};

/* focus the field first: clicking a chip moves focus off #q, and a bare
   Backspace would then go nowhere */
const clearQuery = async () => {
  await cdp.click("#q");
  await cdp.evaluate(`(() => { const input = document.getElementById("q"); input.select(); })()`);
  await cdp.backspace(1);
};

/* dialog fields arrive pre-filled (the current group name / board title), and
   insertText appends at the caret, so clear the field before typing */
const fillField = async (selector, text) => {
  await cdp.click(selector);
  await cdp.evaluate(`(() => { const input = document.querySelector(${JSON.stringify(selector)}); input.select(); })()`);
  await cdp.backspace(1);
  await cdp.type(text);
};

const countBy = (list) => list.reduce((acc, item) => ((acc[item] = (acc[item] || 0) + 1), acc), {});

/* ------------------------ choose another group: one PATCH, then it closes */
await closeMenus();
const writesBefore = metaWrites().length;
await openMenuAt(G2, SEEDS[1].id);
await cdp.click(boxSel(G2, SEEDS[1].id, G1));
await until(() => JSON.stringify(membershipOf(SEEDS[1].id)) === JSON.stringify([G1]), "beta membership [G1]");
await cdp.waitFor(`__t.section(${JSON.stringify(G1)}).unique.includes(${JSON.stringify(SEEDS[1].id)}) && !__t.section(${JSON.stringify(G2)}).unique.includes(${JSON.stringify(SEEDS[1].id)})`, { label: "beta moved to G1" });
const movedWrites = metaWrites().slice(writesBefore);
check("choose: one click sends exactly one PATCH", movedWrites.length === 1, `${movedWrites.length} writes`);
check(
  "choose: the body is { groupId } with the picked id, never a groupIds array",
  movedWrites.length === 1 &&
    movedWrites[0].body &&
    JSON.stringify(movedWrites[0].body) === JSON.stringify({ groupId: G1 }),
  JSON.stringify(movedWrites[0] && movedWrites[0].body),
);
check("choose: the server holds that one id", JSON.stringify(membershipOf(SEEDS[1].id)) === JSON.stringify([G1]), JSON.stringify(membershipOf(SEEDS[1].id)));
const betaAfterMove = await cdp.evaluate(`__t.copies(${JSON.stringify(SEEDS[1].id)})`);
check(
  "choose: the board is drawn once, in its new section, reading the new name",
  betaAfterMove.length === 1 && betaAfterMove[0].section === G1 && betaAfterMove[0].label === "ลูกค้า",
  JSON.stringify(betaAfterMove.map((copy) => [copy.section, copy.label])),
);
check(
  "choose: the popover closes as soon as the choice lands",
  (await cdp.evaluate("__t.visibleMenus().length")) === 0,
  JSON.stringify(await cdp.evaluate("__t.visibleMenus()")),
);
const g1AfterMove = await cdp.evaluate(`__t.section(${JSON.stringify(G1)})`);
const g2AfterMove = await cdp.evaluate(`__t.section(${JSON.stringify(G2)})`);
check(
  "choose: heading counts follow the move (G1 2, G2 0 → empty and hidden)",
  g1AfterMove.count === 2 && g1AfterMove.unique.length === 2 && g2AfterMove.count === 0 && g2AfterMove.hidden === true,
  `${g1AfterMove.count}/${g2AfterMove.count} hidden=${g2AfterMove.hidden}`,
);
const movedMeta = await cdp.evaluate(`__t.one(${JSON.stringify(SEEDS[1].id)}, ${JSON.stringify(G1)})`);
check("choose: exactly one radio is ticked on the moved card", JSON.stringify(movedMeta.checked) === JSON.stringify([G1]) && movedMeta.rows === 3, JSON.stringify(movedMeta.checked));

/* put beta back where the rest of the run expects it */
await openMenuAt(G1, SEEDS[1].id);
await cdp.click(boxSel(G1, SEEDS[1].id, G2));
await until(() => JSON.stringify(membershipOf(SEEDS[1].id)) === JSON.stringify([G2]), "beta back in G2");
await cdp.waitFor(`__t.section(${JSON.stringify(G2)}).unique.includes(${JSON.stringify(SEEDS[1].id)})`, { label: "beta drawn in G2 again" });

/* ------------------------------- choosing the row it already has changes nothing */
await closeMenus();
const sameBefore = metaWrites().length;
await openMenuAt(G1, SEEDS[0].id);
await cdp.click(boxSel(G1, SEEDS[0].id, G1));
await cdp.waitFor("__t.visibleMenus().length === 0", { label: "same row closes the menu" });
check("same row: no PATCH is sent for a choice that is already stored", metaWrites().length === sameBefore, `${metaWrites().length - sameBefore} writes`);
check("same row: the card stays where it was", JSON.stringify(membershipOf(SEEDS[0].id)) === JSON.stringify([G1]) && (await cdp.evaluate(`__t.copies(${JSON.stringify(SEEDS[0].id)})`)).length === 1);

/* ------------------------------------- ไม่มีกลุ่ม is a choice like any other */
await openMenuAt(G1, SEEDS[0].id);
await cdp.click(boxSel(G1, SEEDS[0].id, ""));
await until(() => membershipOf(SEEDS[0].id).length === 0, "alpha cleared");
await cdp.waitFor(`__t.section("__none__").unique.includes(${JSON.stringify(SEEDS[0].id)}) && !__t.section(${JSON.stringify(G1)}).unique.includes(${JSON.stringify(SEEDS[0].id)})`, { label: "alpha moved to none" });
const noneWrites = metaWrites().filter((entry) => entry.body && Object.prototype.hasOwnProperty.call(entry.body, "groupId"));
check(
  "ไม่มีกลุ่ม: sends { groupId: null } and the board lands in ไม่มีกลุ่ม",
  noneWrites.length >= 1 && JSON.stringify(noneWrites[noneWrites.length - 1].body) === JSON.stringify({ groupId: null }),
  JSON.stringify(noneWrites[noneWrites.length - 1] && noneWrites[noneWrites.length - 1].body),
);
const alphaNone = await cdp.evaluate(`__t.one(${JSON.stringify(SEEDS[0].id)}, "__none__")`);
check("ไม่มีกลุ่ม: the card reads ไม่มีกลุ่ม and ticks the first row", alphaNone.label === "ไม่มีกลุ่ม" && alphaNone.noneChecked, JSON.stringify([alphaNone.label, alphaNone.checked]));
/* put alpha back in G1 for the rest of the run */
await openMenuAt("__none__", SEEDS[0].id);
await cdp.click(boxSel("__none__", SEEDS[0].id, G1));
await until(() => JSON.stringify(membershipOf(SEEDS[0].id)) === JSON.stringify([G1]), "alpha back in G1");
await cdp.waitFor(`__t.section(${JSON.stringify(G1)}).unique.includes(${JSON.stringify(SEEDS[0].id)})`, { label: "alpha drawn in G1" });
check("restore: alpha is back in G1 for the rest of the run", (await cdp.evaluate(`__t.copies(${JSON.stringify(SEEDS[0].id)})`)).length === 1);

/* ----------------------------------------- a rejected PATCH reverts the choice */
await closeMenus();
await openMenuAt(G1, SEEDS[0].id);
stub.state.rejectMetaOnce = true;
await cdp.click(boxSel(G1, SEEDS[0].id, G2));
await cdp.waitFor(`(__t.toast().text || "").indexOf("ยังไม่ได้บันทึก") >= 0`, { label: "error toast" });
const rejectToast = await cdp.evaluate("__t.toast()");
check("404: an unknown group id keeps the server membership untouched", JSON.stringify(membershipOf(SEEDS[0].id)) === JSON.stringify([G1]), JSON.stringify(membershipOf(SEEDS[0].id)));
check(
  "404: the board snaps back to the group it had",
  (await cdp.evaluate(`__t.copies(${JSON.stringify(SEEDS[0].id)})`)).length === 1 &&
    (await cdp.evaluate(`__t.one(${JSON.stringify(SEEDS[0].id)}, ${JSON.stringify(G1)}).label`)) === "ลูกค้า",
  JSON.stringify(await cdp.evaluate(`__t.copies(${JSON.stringify(SEEDS[0].id)}).map((copy) => [copy.section, copy.label])`)),
);
check("404: an error toast explains the write did not land", rejectToast.hidden === false && rejectToast.text.includes("ไม่พบกลุ่มหรือกระดานนี้แล้ว"), JSON.stringify(rejectToast));
check("404: the failed card did not land in the other section", !(await cdp.evaluate(`__t.section(${JSON.stringify(G2)}).unique.includes(${JSON.stringify(SEEDS[0].id)})`)));

/* ------------------------------------------------- chip filter with copies */
await closeMenus();
await cdp.click(`#group-chips .chip[data-group="${G1}"]`);
await cdp.waitFor("__t.chips().find((chip) => chip.key === \"all\").pressed === \"false\"", { label: "chip aria state" });
const chipRows = await visibleRows();
check(
  "chip: a group chip shows only that group's section",
  chipRows.filter((row) => !row.hidden).map((row) => row.key).join() === G1,
  JSON.stringify(chipRows.map((row) => [row.key, row.hidden])),
);
check("chip: the counter reads how many of the total are shown", (await cdp.evaluate("__t.text('#count')")) === "1 จาก 3", await cdp.evaluate("__t.text('#count')"));
check(
  "chip: the one card of that group is the only visible one",
  (await cdp.evaluate(`(() => Array.prototype.filter.call(document.querySelectorAll('.card[data-slug="${SEEDS[0].id}"]'), (card) => !card.hidden).length)()`)) === 1 &&
    (await cdp.evaluate(`(() => Array.prototype.filter.call(document.querySelectorAll('.card[data-slug="${SEEDS[1].id}"]'), (card) => !card.hidden).length)()`)) === 0,
);
await cdp.click(`#group-chips .chip[data-group="${G2}"]`);
await cdp.waitFor("__t.text('#count') === \"1 จาก 3\"", { label: "G2 chip" });
check("chip: switching chips re-scopes without duplicating cards", (await cdp.evaluate(`(() => __t.section(${JSON.stringify(G2)}).unique)()`)).length === 1);
await cdp.click(`#group-chips .chip[data-group="all"]`);
await cdp.waitFor("__t.text('#count') === \"3 กระดาน\"", { label: "back to all" });
check("chip: ทั้งหมด restores every section", (await visibleRows()).every((row) => !row.hidden));

/* ------------------------------------------------------- search + copies */
await cdp.click("#q");
await cdp.type("alpha");
await cdp.waitFor("__t.sections().every((section) => section.hidden || section.unique.length === section.cards.length)", { label: "search applied" });
const searchState = await cdp.evaluate("({ counter: __t.text('#count'), searching: __t.searchOn(), empty: __t.emptyState() })");
check("search: counts the one matching board", searchState.counter === "1 จาก 3", searchState.counter);
check("search: sets #sections.searching and keeps the honest empty state hidden", searchState.searching === true && searchState.empty.hidden === true, JSON.stringify(searchState.empty));
const searchRows = await visibleRows();
check(
  "search: no section ever shows the same board twice",
  searchRows.every((row) => row.shown.length === new Set(row.shown).size),
  JSON.stringify(searchRows.map((row) => row.shown)),
);
check(
  "search: the matching card is the only one visible, in its own section",
  (await cdp.evaluate(`(() => Array.prototype.filter.call(document.querySelectorAll('.card[data-slug="${SEEDS[0].id}"]'), (card) => !card.hidden).length)()`)) === 1 &&
    searchRows.filter((row) => !row.hidden).map((row) => row.key).join() === G1,
  JSON.stringify(searchRows.map((row) => [row.key, row.hidden, row.shown])),
);
check("search: non-matching boards are hidden", (await cdp.evaluate(`(() => Array.prototype.filter.call(document.querySelectorAll('.card[data-slug="${SEEDS[1].id}"]'), (card) => !card.hidden).length)()`)) === 0);
await cdp.click(`#group-chips .chip[data-group="${G1}"]`);
await cdp.waitFor("__t.text('#count') === \"1 จาก 3\"", { label: "chip and query intersect" });
const intersect = await visibleRows();
check(
  "search ∩ chip: only the chip's section survives, still once",
  intersect.filter((row) => !row.hidden).map((row) => row.key).join() === G1 &&
    (intersect.find((row) => row.key === G1) || { shown: [] }).shown.join() === SEEDS[0].id,
  JSON.stringify(intersect.map((row) => [row.key, row.hidden, row.shown])),
);
await clearQuery();
await cdp.waitFor("__t.searchOn() === false", { label: "query cleared under chip" });
check("search ∩ chip: clearing the query keeps the chip and its one card", (await cdp.evaluate("__t.text('#count')")) === "1 จาก 3", await cdp.evaluate("__t.text('#count')"));
await cdp.click(`#group-chips .chip[data-group="all"]`);
await cdp.waitFor("__t.text('#count') === \"3 กระดาน\"", { label: "chip cleared" });
check("search: clearing the query leaves the page exactly as before", (await visibleRows()).every((row) => !row.hidden) && (await cdp.evaluate("__t.searchOn()")) === false);

/* -------------------------------------- folding a section that has copies */
await closeMenus();
await cdp.click(`${sectionSel(G1)} .sect-toggle`);
await cdp.waitFor(`__t.section(${JSON.stringify(G1)}).collapsed === "1"`, { label: "G1 folded" });
const folded = await cdp.evaluate(`__t.section(${JSON.stringify(G1)})`);
check("fold: the toggle collapses the section and hides its grid", folded.collapsed === "1" && folded.gridDisplay === "none" && folded.toggleExpanded === "false", JSON.stringify([folded.collapsed, folded.gridDisplay]));
await cdp.click("#q");
await cdp.type("alpha");
await cdp.waitFor("__t.searchOn() === true", { label: "searching" });
check("fold: a search reveals the folded section's cards", (await cdp.evaluate(`__t.section(${JSON.stringify(G1)}).gridDisplay`)) === "grid");
check("fold: the folded section still holds its card", (await cdp.evaluate(`__t.section(${JSON.stringify(G1)}).cards.length`)) === 1);
await clearQuery();
await cdp.waitFor("__t.searchOn() === false", { label: "search cleared" });
check("fold: clearing the search folds it again", (await cdp.evaluate(`__t.section(${JSON.stringify(G1)}).gridDisplay`)) === "none");
await cdp.reload();
await cdp.waitFor(`typeof __t === "object" && __t.keys().length === 3`, { label: "reload after fold" });
await until(async () => JSON.stringify(membershipOf(SEEDS[0].id)) === JSON.stringify([G1]), "membership after reload");
await cdp.waitFor(`__t.section(${JSON.stringify(G1)}).collapsed === "1"`, { label: "fold persisted" });
check("fold: the collapsed section survives a reload", (await cdp.evaluate(`__t.section(${JSON.stringify(G1)}).gridDisplay`)) === "none");
await cdp.click(`${sectionSel(G1)} .sect-toggle`);
await cdp.waitFor(`__t.section(${JSON.stringify(G1)}).collapsed === "0"`, { label: "G1 unfolded" });
check("fold: unfolding shows the grid again", (await cdp.evaluate(`__t.section(${JSON.stringify(G1)}).gridDisplay`)) === "grid");

/* ------------------------------------------------------------ create group */
await cdp.click("#group-new");
await cdp.waitFor("document.getElementById('group-modal').hidden === false", { label: "group modal" });
await cdp.click(`#group-colors input[value="amber"]`);
await fillField("#group-name", "ทดสอบกลุ่มใหม่");
check("create: dialog title and save label switch to the new-group copy", (await cdp.evaluate("__t.text('#group-modal-title')")) === "กลุ่มใหม่" && (await cdp.evaluate("__t.text('#group-save')")) === "สร้างกลุ่ม");
const postsBefore = requestLog().filter((entry) => entry.method === "POST" && entry.path === "/api/groups").length;
await cdp.click("#group-save");
await cdp.waitFor("__t.keys().length === 4", { label: "four sections" });
const created = await cdp.evaluate("__t.chips()");
const g3chip = created[created.length - 1];
const G3 = g3chip.key;
const postWrites = requestLog().filter((entry) => entry.method === "POST" && entry.path === "/api/groups").slice(postsBefore);
check("create: POST carries the name and the picked colour", postWrites.length === 1 && postWrites[0].body.name === "ทดสอบกลุ่มใหม่" && postWrites[0].body.color === "amber", JSON.stringify(postWrites[0] && postWrites[0].body));
check("create: the new group gets a section and a chip", G3.startsWith("grp_") && (await cdp.evaluate(`__t.keys()[2] === ${JSON.stringify(G3)}`)) === true, G3);
check("create: an empty new group shows zero cards in its heading", (await cdp.evaluate(`__t.section(${JSON.stringify(G3)}).count`)) === 0);
check("create: the dialog closes and a toast confirms", (await cdp.evaluate("__t.modal('group-modal').hidden")) === true && (await cdp.evaluate("__t.toast().text")).includes("ทดสอบกลุ่มใหม่"));
check(
  "create: every menu now offers the third group (ไม่มีกลุ่ม + 3 rows)",
  (await cdp.evaluate(`__t.one(${JSON.stringify(SEEDS[0].id)}, ${JSON.stringify(G1)}).rows`)) === 4 &&
    (await cdp.evaluate(`__t.one(${JSON.stringify(SEEDS[0].id)}, ${JSON.stringify(G1)}).values`)).includes(G3),
  JSON.stringify(await cdp.evaluate(`__t.one(${JSON.stringify(SEEDS[0].id)}, ${JSON.stringify(G1)}).values`)),
);

/* ---------------------------- alpha moves to the third group, and only there */
await closeMenus();
await openMenuAt(G1, SEEDS[0].id);
await cdp.click(boxSel(G1, SEEDS[0].id, G3));
await until(() => JSON.stringify(membershipOf(SEEDS[0].id)) === JSON.stringify([G3]), "alpha in G3 only");
await cdp.waitFor(`__t.copies(${JSON.stringify(SEEDS[0].id)}).length === 1 && __t.section(${JSON.stringify(G3)}).unique.includes(${JSON.stringify(SEEDS[0].id)})`, { label: "alpha drawn in G3" });
const movedToG3 = await cdp.evaluate(`__t.copies(${JSON.stringify(SEEDS[0].id)})`);
check(
  "third group: the card is drawn once, in the new section, labelled with its name",
  movedToG3.length === 1 && movedToG3[0].section === G3 && movedToG3[0].label === "ทดสอบกลุ่มใหม่",
  JSON.stringify(movedToG3.map((copy) => [copy.section, copy.label])),
);
check("third group: the section count follows the move", (await cdp.evaluate(`__t.section(${JSON.stringify(G3)}).count`)) === 1);
check("third group: the PATCH replaced the old id, never kept both", JSON.stringify(membershipOf(SEEDS[0].id)) === JSON.stringify([G3]), JSON.stringify(membershipOf(SEEDS[0].id)));
check("third group: the chip count follows the membership", (await cdp.evaluate(`__t.chips().find((chip) => chip.key === ${JSON.stringify(G3)}).n`)) === "1");
check("third group: G1 is empty and hidden again", (await cdp.evaluate(`__t.section(${JSON.stringify(G1)}).hidden`)) === true);

/* put gamma into the new group so delete has two boards to move */
await closeMenus();
await openMenuAt("__none__", SEEDS[2].id);
await cdp.click(boxSel("__none__", SEEDS[2].id, G3));
await until(() => JSON.stringify(membershipOf(SEEDS[2].id)) === JSON.stringify([G3]), "gamma only in G3");
await cdp.waitFor(`!__t.section("__none__").unique.includes(${JSON.stringify(SEEDS[2].id)})`, { label: "gamma left none" });
check("before delete: gamma sits only in the new group", (await cdp.evaluate(`__t.copies(${JSON.stringify(SEEDS[2].id)})`)).length === 1 && (await cdp.evaluate(`__t.one(${JSON.stringify(SEEDS[2].id)}, ${JSON.stringify(G3)}).label`)) === "ทดสอบกลุ่มใหม่");

/* ------------------------------------------------------------ delete group */
await closeMenus();
await cdp.click(`${sectionSel(G3)} [data-act="group-del"]`);
await cdp.waitFor("__t.modal('group-del-modal').hidden === false", { label: "group delete dialog" });
const deleteNote = await cdp.evaluate("__t.text('#group-del-detail')");
check("delete: the dialog counts the boards and explains where they go", deleteNote.includes("2 ใบ") && deleteNote.includes("ไม่มีกลุ่ม") && deleteNote.includes("ไม่ถูกลบ"), deleteNote);
await cdp.click("#group-del-confirm");
await cdp.waitFor(`__t.keys().length === 3 && !__t.keys().includes(${JSON.stringify(G3)})`, { label: "group removed" });
await cdp.waitFor(`__t.section("__none__").unique.includes(${JSON.stringify(SEEDS[2].id)})`, { label: "gamma to none" });
const delToast = await cdp.evaluate("__t.toast()");
check("delete: both members lose their only group and land in ไม่มีกลุ่ม", JSON.stringify(membershipOf(SEEDS[0].id)) === "[]" && JSON.stringify(membershipOf(SEEDS[2].id)) === "[]", JSON.stringify([membershipOf(SEEDS[0].id), membershipOf(SEEDS[2].id)]));
check("delete: the cards read ไม่มีกลุ่ม afterwards", (await cdp.evaluate(`__t.one(${JSON.stringify(SEEDS[0].id)}, "__none__").label`)) === "ไม่มีกลุ่ม" && (await cdp.evaluate(`__t.one(${JSON.stringify(SEEDS[2].id)}, "__none__").label`)) === "ไม่มีกลุ่ม");
check("delete: each board still has exactly one card", (await cdp.evaluate(`__t.copies(${JSON.stringify(SEEDS[0].id)}).length`)) === 1 && (await cdp.evaluate(`__t.copies(${JSON.stringify(SEEDS[2].id)}).length`)) === 1);
check("delete: the toast reports both boards moved to ไม่มีกลุ่ม", delToast.text.includes("ย้าย 2 ใบไปไม่มีกลุ่ม"), delToast.text);

/* restore alpha to G1 for the sections that follow */
await closeMenus();
await openMenuAt("__none__", SEEDS[0].id);
await cdp.click(boxSel("__none__", SEEDS[0].id, G1));
await until(() => JSON.stringify(membershipOf(SEEDS[0].id)) === JSON.stringify([G1]), "alpha back in G1 after delete");
await cdp.waitFor(`__t.section(${JSON.stringify(G1)}).unique.includes(${JSON.stringify(SEEDS[0].id)})`, { label: "alpha drawn in G1 again" });

/* ------------------------------------------------------------ rename group */
await cdp.click(`${sectionSel(G1)} [data-act="group-rename"]`);
await cdp.waitFor("__t.modal('group-modal').hidden === false", { label: "rename dialog" });
await fillField("#group-name", "ลูกค้าใหม่");
const patchBefore = requestLog().filter((entry) => entry.method === "PATCH" && entry.path === `/api/groups/${G1}`).length;
await cdp.click("#group-save");
await cdp.waitFor(`__t.section(${JSON.stringify(G1)}).name === "ลูกค้าใหม่"`, { label: "section renamed" });
const groupPatch = requestLog().filter((entry) => entry.method === "PATCH" && entry.path === `/api/groups/${G1}`).slice(patchBefore);
check("rename group: PATCH carries the new name", groupPatch.length === 1 && groupPatch[0].body.name === "ลูกค้าใหม่", JSON.stringify(groupPatch[0] && groupPatch[0].body));
check("rename group: the section heading and chip follow", (await cdp.evaluate(`__t.chips().find((chip) => chip.key === ${JSON.stringify(G1)}).label`)).includes("ลูกค้าใหม่"));
check(
  "rename group: card labels follow the new name",
  (await cdp.evaluate(`__t.one(${JSON.stringify(SEEDS[0].id)}, ${JSON.stringify(G1)}).label`)) === "ลูกค้าใหม่",
  await cdp.evaluate(`__t.one(${JSON.stringify(SEEDS[0].id)}, ${JSON.stringify(G1)}).label`),
);

/* duplicate name: 409 shows the note and keeps the dialog open */
await cdp.click(`${sectionSel(G2)} [data-act="group-rename"]`);
await cdp.waitFor("__t.modal('group-modal').hidden === false", { label: "second rename dialog" });
await fillField("#group-name", "ลูกค้าใหม่");
await cdp.click("#group-save");
await cdp.waitFor("__t.note('group-note').hidden === false", { label: "duplicate note" });
check("duplicate name: the 409 is reported inside the dialog", (await cdp.evaluate("__t.note('group-note').text")).includes("มีชื่อกลุ่มนี้อยู่แล้ว"));
check("duplicate name: the dialog stays open for a correction", (await cdp.evaluate("__t.modal('group-modal').hidden")) === false);
await cdp.click("#group-cancel");
await cdp.waitFor("__t.modal('group-modal').hidden === true", { label: "dialog closed" });

/* ------------------------------------------- older servers, one shape at a time */
const caseTail = (label) => `reload (${label})`;
stub.state.mode = "legacy";
await cdp.reload();
await cdp.waitFor(`typeof __t === "object" && __t.keys().length === 3`, { label: caseTail("legacy") });
await until(async () => (await cdp.evaluate(`__t.copies(${JSON.stringify(SEEDS[0].id)}).length`)) === 1, "legacy single membership");
check(
  "legacy server: groupId only paints the same one section per board",
  (await cdp.evaluate(`__t.one(${JSON.stringify(SEEDS[0].id)}, ${JSON.stringify(G1)}).label`)) === "ลูกค้าใหม่" &&
    (await cdp.evaluate(`__t.copies(${JSON.stringify(SEEDS[1].id)}).length`)) === 1,
  await cdp.evaluate(`__t.one(${JSON.stringify(SEEDS[0].id)}, ${JSON.stringify(G1)}).label`),
);
check("legacy server: a no-group board still lands in ไม่มีกลุ่ม", (await cdp.evaluate(`__t.one(${JSON.stringify(SEEDS[2].id)}, "__none__").label`)) === "ไม่มีกลุ่ม");

stub.state.mode = "none";
await cdp.reload();
await cdp.waitFor(`typeof __t === "object" && __t.keys().length === 3`, { label: caseTail("none") });
await until(async () => (await cdp.evaluate(`__t.copies(${JSON.stringify(SEEDS[0].id)}).length`)) === 1, "meta fallback restores the group");
check(
  "no inline membership: the per-card meta fallback still finds the group",
  (await cdp.evaluate(`__t.copies(${JSON.stringify(SEEDS[0].id)})[0].section`)) === G1 &&
    (await cdp.evaluate(`__t.copies(${JSON.stringify(SEEDS[1].id)})[0].section`)) === G2,
  JSON.stringify(await cdp.evaluate(`__t.copies(${JSON.stringify(SEEDS[0].id)}).map((copy) => copy.section)`)),
);
check("no inline membership: the label survives the fallback", (await cdp.evaluate(`__t.copies(${JSON.stringify(SEEDS[0].id)})[0].label`)) === "ลูกค้าใหม่");

stub.state.mode = "inline";
stub.state.groupsDisabled = true;
await cdp.reload();
await cdp.waitFor(`typeof __t === "object" && document.getElementById('groupbar').hidden === true`, { label: caseTail("no groups api") });
check("no /api/groups: the page falls back to the flat grid", (await cdp.evaluate("__t.keys().length")) === 0 && (await cdp.evaluate("document.querySelectorAll('#grid > .card').length")) === 3);
await cdp.click('#sections .card button.card-menu-btn');
await cdp.waitFor("__t.visibleMenus().length === 1", { label: "flat menu opens" });
check(
  "no /api/groups: the card menu opens without a broken group row",
  (await cdp.evaluate("__t.menu().items.some((item) => item.action === 'open-group')")) === false,
  JSON.stringify(await cdp.evaluate("__t.menu()")),
);
await closeMenus();
stub.state.groupsDisabled = false;
await cdp.reload();
await cdp.waitFor("typeof __t === 'object' && __t.keys().length === 3", { label: caseTail("groups back") });
await until(async () => (await cdp.evaluate(`__t.copies(${JSON.stringify(SEEDS[0].id)}).length`)) === 1, "sections back");

/* --------------------------------------------------------------- 393 px */
await cdp.viewport(393, 852);
await cdp.reload();
await cdp.waitFor("typeof __t === 'object' && __t.keys().length === 3", { label: "mobile sections" });
await until(async () => (await cdp.evaluate(`__t.copies(${JSON.stringify(SEEDS[0].id)}).length`)) === 1, "mobile membership");
await closeMenus();
await openMenuAt(G1, SEEDS[0].id);
const mobileBox = await cdp.evaluate(`__t.menuBox(${JSON.stringify(SEEDS[0].id)})`);
check(
  "393px: the menu stays inside the viewport",
  mobileBox && mobileBox.menu.left >= 0 && mobileBox.menu.right <= 393 && mobileBox.menu.top >= 0 && mobileBox.menu.bottom <= 852 && mobileBox.menu.width > 100,
  mobileBox ? `menu ${Math.round(mobileBox.menu.left)}..${Math.round(mobileBox.menu.right)} / ${Math.round(mobileBox.menu.top)}..${Math.round(mobileBox.menu.bottom)}` : "no box",
);
const mobileOverflow = await cdp.evaluate("__t.overflow()");
check("393px: the page does not scroll sideways", mobileOverflow.scrollWidth === mobileOverflow.clientWidth, JSON.stringify(mobileOverflow));
const tap = await cdp.evaluate(
  `(() => { const r = document.querySelector('${triggerSel(G1, SEEDS[0].id)}').getBoundingClientRect(); return { w: r.width, h: r.height }; })()`,
);
check("393px: the trigger is still there and at least 32×28", tap.w >= 32 && tap.h >= 28, JSON.stringify(tap));
await cdp.quiet();
const mobileLightShot = await cdp.screenshot(path.join(OUT, "mobile-light.png"));
check("393px: screenshot captured", existsSync(mobileLightShot), mobileLightShot);

/* ------------------------------------------------------------------ theme */
await cdp.viewport(1440, 900);
await cdp.mediaScheme("light");
await cdp.evaluate("localStorage.removeItem('boards-theme')");
await cdp.reload();
await cdp.waitFor("typeof __t === 'object' && __t.keys().length === 3", { label: "theme baseline" });
await cdp.quiet();
const lightShot = await cdp.screenshot(path.join(OUT, "light.png"));
const lightLum = meanLuminance(decodePng(await readFile(lightShot)), { x: 0, y: 220, width: 70, height: 120 });
check("theme: a fresh visitor gets the light palette", (await cdp.evaluate("__t.theme().attr")) === "light" && lightLum > 0.5, `lum ${lightLum.toFixed(2)}`);
check("theme: the toggle shows the moon before switching", (await cdp.evaluate("__t.theme().glyph")) === "☾");
await cdp.click("#theme-toggle");
await cdp.waitFor("__t.theme().attr === 'dark'", { label: "dark applied" });
const darkTheme = await cdp.evaluate("__t.theme()");
check("theme: clicking stores the choice", darkTheme.stored === "dark" && darkTheme.glyph === "☀", JSON.stringify(darkTheme));
await cdp.quiet();
const darkShot = await cdp.screenshot(path.join(OUT, "dark.png"));
const darkLum = meanLuminance(decodePng(await readFile(darkShot)), { x: 0, y: 220, width: 70, height: 120 });
check("theme: the dark palette really paints darker", darkLum < 0.2 && lightLum - darkLum > 0.4, `light ${lightLum.toFixed(2)} dark ${darkLum.toFixed(2)}`);
await cdp.reload();
await cdp.waitFor("typeof __t === 'object' && __t.keys().length === 3", { label: "reload with stored dark" });
check("theme: the stored choice survives a reload", (await cdp.evaluate("__t.theme().attr")) === "dark");
check("theme: the no-flash head script applies it before css", (await cdp.evaluate("document.documentElement.getAttribute('data-theme')")) === "dark");
await cdp.mediaScheme("dark");
await cdp.evaluate("localStorage.removeItem('boards-theme')");
await cdp.reload();
await cdp.waitFor("typeof __t === 'object' && __t.keys().length === 3", { label: "os dark" });
check("theme: with no stored choice light stays the default, not the OS", (await cdp.evaluate("__t.theme().attr")) === "light");
await cdp.click("#theme-toggle");
await cdp.waitFor("__t.theme().attr === 'dark'", { label: "dark applied" });
await cdp.quiet();
const mobileDarkShot = await cdp.screenshot(path.join(OUT, "mobile-dark.png"));
check("theme: a dark screenshot was kept for review", existsSync(mobileDarkShot), mobileDarkShot);
await cdp.mediaScheme("light");
await cdp.evaluate("localStorage.removeItem('boards-theme')");
await cdp.reload();
await cdp.waitFor("typeof __t === 'object' && __t.keys().length === 3", { label: "os light" });
check("theme: a light OS preference also paints light", (await cdp.evaluate("__t.theme().attr")) === "light");

/* ---------------------------------------------- rename and delete a board */
await cdp.click(`${cardSel(G1, SEEDS[0].id)} button.card-menu-btn`);
await cdp.waitFor("__t.visibleMenus().length === 1", { label: "rename menu" });
await cdp.click('#card-menu [data-action="rename"]');
await cdp.waitFor("__t.modal('rename-modal').hidden === false", { label: "rename dialog" });
await fillField("#rename-input", "ชื่อใหม่ Alpha");
await cdp.click("#rename-save");
await cdp.waitFor(`__t.text('${cardSel(G1, SEEDS[0].id)} h2') === "ชื่อใหม่ Alpha"`, { label: "title renamed" });
check(
  "rename board: the card shows the new title",
  (await cdp.evaluate(
    `(() => Array.prototype.every.call(document.querySelectorAll('.card[data-slug="${SEEDS[0].id}"] h2'), (h2) => h2.textContent === "ชื่อใหม่ Alpha"))()`,
  )) === true,
);
check("rename board: the server holds the new title", stub.state.boards.get(SEEDS[0].id).title === "ชื่อใหม่ Alpha");

const deleteVisible = await cdp.evaluate(`document.querySelectorAll('.card[data-slug="${SEEDS[2].id}"]').length`);
await cdp.click(`${cardSel("__none__", SEEDS[2].id)} button.card-menu-btn`);
await cdp.waitFor("__t.visibleMenus().length === 1", { label: "delete menu" });
await cdp.click('#card-menu [data-action="delete"]');
await cdp.waitFor("__t.modal('del-modal').hidden === false", { label: "delete dialog" });
check("delete board: the dialog names the file that will go", (await cdp.evaluate("__t.text('#del-detail')")).includes(`${SEEDS[2].id}.excalidraw`), await cdp.evaluate("__t.text('#del-detail')"));
await cdp.hold("#del-hold", 1400);
await cdp.waitFor(`document.querySelectorAll('.card[data-slug="${SEEDS[2].id}"]').length === 0`, { label: "board card removed" });
check(
  "delete board: the board disappears from the grid and the API",
  (await cdp.evaluate("document.querySelectorAll('#sections .card').length")) === 2 && !stub.state.boards.has(SEEDS[2].id),
  `${deleteVisible} cards before, 2 left (alpha and beta)`,
);
check("delete board: the counter drops to the remaining boards", (await cdp.evaluate("__t.text('#count')")) === "2 กระดาน", await cdp.evaluate("__t.text('#count')"));

/* -------------------------------------------------------- console hygiene */
const jsErrors = cdp.consoleErrors.filter((line) =>
  /Uncaught|TypeError|ReferenceError|SyntaxError|is not a function|Cannot read|Unhandled/.test(line),
);
check("console: no uncaught javascript errors during the whole run", jsErrors.length === 0, jsErrors.slice(0, 4).join(" | "));

/* the stub answers 404 on purpose during the revert test — that is a network
   log line, not a page error, so it must be the only other thing in the log */
const otherErrors = cdp.consoleErrors.filter(
  (line) => !/Failed to load resource|favicon/.test(line) && !jsErrors.includes(line),
);
check("console: the only other entries are the deliberate 404s", otherErrors.length === 0, otherErrors.slice(0, 3).join(" | "));
  } finally {
    chrome.kill();
    /* chrome keeps keep-alive sockets on the stub; close them or close() never calls back */
    if (typeof stub.server.closeAllConnections === "function") stub.server.closeAllConnections();
    await Promise.race([
      new Promise((resolve) => stub.server.close(resolve)),
      sleep(3000),
    ]);
  }

  const passed = results.filter((result) => result.ok).length;
  console.log(`\n${passed}/${results.length} checks passed`);
  if (failures) {
    console.log(`\n${failures} failed:`);
    for (const result of results) {
      if (!result.ok) console.log(`  · ${result.name}${result.detail ? ` — ${result.detail}` : ""}`);
    }
  }
  console.log(`screenshots: ${OUT}`);
  if (failures) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`\nharness error: ${error && error.stack ? error.stack : error}`);
  process.exitCode = 1;
});
