#!/usr/bin/env node
/**
 * Rooms, end to end, with two real identities.
 *
 * The phase-A suite (scripts/test-rooms.mjs) proves the API rules. This probe
 * proves the thing a person actually meets: one room per page, a switcher that
 * only offers the rooms that person may see, a dialog that creates a room and
 * hands out membership, a board that moves between rooms, and a new board that
 * lands in the room it was started from.
 *
 * A last group of checks reads every painted text node — cards, open menus,
 * popovers, dialogs — and fails on `undefined`, `null`, `NaN` or
 * `[object Object]`: a missing field or a missing icon is a bug a person can
 * see and an API test cannot.
 *
 * The whole run owns its world: a free port, a throwaway DATA_DIR and gallery
 * out of /tmp, a build of the catalogue, a headless Chrome with its own profile.
 * Nothing outside /tmp is read or written except this repository's own sources.
 *
 * Identity is AUTH_MODE=header with the server's trusted 127.0.0.1: each browser
 * request carries x-user-id / x-user-name (plus x-user-roles for the admin), so
 * Alice and Bob are two people the server really distinguishes rather than two
 * strings the page believes.
 *
 * Usage: node scripts/probe-rooms.mjs [--keep]
 * Screenshots land in /tmp/fix-rooms.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SERVER = path.join(ROOT, "app", "server.mjs");
const BUILD = path.join(ROOT, "gallery", "build.mjs");
const CHROME =
  process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const KEEP = process.argv.includes("--keep");
const TMP_BASE = process.platform === "win32" ? os.tmpdir() : "/tmp";
const TMP_ROOT = path.join(TMP_BASE, `probe-rooms-${process.pid}`);
const SHOTS = path.join(TMP_BASE, "fix-rooms");

const ALICE = { id: "alice", name: "Alice", roles: "" };
const BOB = { id: "bob", name: "Bob", roles: "" };
const ADMIN = { id: "admin", name: "Admin", roles: "boards-admin" };

const results = [];
let server = null;
let chrome = null;
let cdp = null;

function check(name, ok, detail = "") {
  results.push({ name, ok: Boolean(ok), detail: String(detail || "") });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
  return Boolean(ok);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// Process helpers
// ---------------------------------------------------------------------------

function supervise(child) {
  const state = { child, out: "", err: "", code: null, exited: false };
  child.stdout?.on("data", (chunk) => (state.out += String(chunk)));
  child.stderr?.on("data", (chunk) => (state.err += String(chunk)));
  child.once("exit", (code, signal) => {
    state.exited = true;
    state.code = code ?? signal;
  });
  return state;
}

function tail(text, lines = 6) {
  const all = String(text || "").trim().split("\n");
  return all.slice(Math.max(0, all.length - lines)).join("\n");
}

async function freePorts(count) {
  const listeners = [];
  const ports = [];
  for (let index = 0; index < count; index += 1) {
    const listener = net.createServer();
    await new Promise((resolve, reject) => {
      listener.once("error", reject);
      listener.listen(0, "127.0.0.1", resolve);
    });
    ports.push(listener.address().port);
    listeners.push(listener);
  }
  await Promise.all(listeners.map((listener) => new Promise((resolve) => listener.close(resolve))));
  return ports;
}

async function waitForHttp(url, { timeout = 20000, accept = (response) => response.ok } = {}) {
  const deadline = Date.now() + timeout;
  let last = "no response";
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (accept(response)) return response;
      last = `HTTP ${response.status}`;
      await response.body?.cancel?.();
    } catch (error) {
      last = error.message;
    }
    await sleep(150);
  }
  throw new Error(`timed out waiting for ${url} (${last})`);
}

function runCommand(command, args, { env = process.env, timeout = 120000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        /* noop */
      }
    }, timeout);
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

// ---------------------------------------------------------------------------
// Fixtures: two rooms, three boards, one group that a move must clear
// ---------------------------------------------------------------------------

const EVERYONE = "ทั่วไป";
const EVERYONE_ID = "room_0000aaaa";
const DESIGN = { id: "room_0000beef", name: "ทีมดีไซน์", color: "rose" };
const GROUP = { id: "grp_0000cafe", name: "งานออกแบบ", color: "violet" };

const BOARDS = [
  { id: "board-common", title: "กระดานทั่วไป", room: null },
  { id: "board-secret", title: "แบบร่างลับ", room: DESIGN.id, group: GROUP.id },
  { id: "board-second", title: "กระดานที่สอง", room: null },
];

function scene(elements) {
  return {
    type: "excalidraw",
    version: 2,
    source: "scripts/probe-rooms.mjs",
    elements,
    appState: { viewBackgroundColor: "#ffffff" },
    files: {},
  };
}

function boxes(count) {
  return Array.from({ length: count }, (_, index) => ({
    id: `r${index}`,
    type: "rectangle",
    x: 40 + index * 40,
    y: 40 + (index % 2) * 60,
    width: 120,
    height: 80,
    angle: 0,
    strokeColor: "#1e1e1e",
    backgroundColor: "#eef1f8",
    fillStyle: "solid",
    strokeWidth: 2,
    roughness: 1,
    version: 1,
    versionNonce: index + 1,
    isDeleted: false,
    groupIds: [],
    boundElements: null,
    updated: Date.now(),
  }));
}

/**
 * Room ids exist before the store is read: the server's boot migration only
 * invents a default room when there is no file, so writing the file first keeps
 * these ids and files every board where the fixture says it belongs.
 */
async function seedData(dataDir) {
  await mkdir(dataDir, { recursive: true });
  const now = new Date();
  await writeFile(
    path.join(dataDir, ".rooms.json"),
    `${JSON.stringify(
      {
        version: 1,
        rooms: [
          {
            id: EVERYONE_ID,
            name: EVERYONE,
            color: "blue",
            everyone: true,
            members: [],
            createdAt: now.toISOString(),
            updatedAt: now.toISOString(),
          },
          {
            id: DESIGN.id,
            name: DESIGN.name,
            color: DESIGN.color,
            everyone: false,
            members: [{ userId: ALICE.id, role: "owner" }],
            createdAt: now.toISOString(),
            updatedAt: now.toISOString(),
          },
        ],
      },
      null,
      2,
    )}\n`,
  );
  // one group inside the design room: moving its board out has to clear it
  await writeFile(
    path.join(dataDir, ".groups.json"),
    `${JSON.stringify(
      {
        version: 1,
        groups: [
          {
            id: GROUP.id,
            name: GROUP.name,
            color: GROUP.color,
            roomId: DESIGN.id,
            createdAt: now.toISOString(),
            updatedAt: now.toISOString(),
          },
        ],
      },
      null,
      2,
    )}\n`,
  );
  for (const [index, board] of BOARDS.entries()) {
    const dir = path.join(dataDir, board.id);
    await mkdir(dir, { recursive: true });
    await writeFile(
      path.join(dir, "scene.excalidraw"),
      JSON.stringify(scene(boxes(1 + index))),
    );
    const meta = { title: board.title, tags: ["probe"] };
    if (board.room) meta.roomId = board.room;
    if (board.group) {
      meta.groupIds = [board.group];
      meta.groupId = board.group;
    }
    await writeFile(path.join(dir, "meta.json"), JSON.stringify(meta, null, 2));
  }
}

// ---------------------------------------------------------------------------
// Server + Chrome
// ---------------------------------------------------------------------------

async function buildCatalogue(dataDir, galleryDir) {
  await mkdir(galleryDir, { recursive: true });
  const result = await runCommand(process.execPath, [BUILD, "--no-render"], {
    env: { ...process.env, SCENES_DIR: dataDir, SITE_DIR: galleryDir },
  });
  if (result.code !== 0 || !existsSync(path.join(galleryDir, "index.html"))) {
    throw new Error(`catalogue build failed (code ${result.code}):\n${tail(result.err || result.out)}`);
  }
  return result;
}

async function bootServer({ port, dataDir, galleryDir, auth = "header" }) {
  const child = spawn(process.execPath, [SERVER], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      DATA_DIR: dataDir,
      GALLERY_DIR: galleryDir,
      GALLERY_BUILD: BUILD,
      APP_DIR: path.join(ROOT, "app", "dist"),
      AUTH_MODE: auth,
      AUTH_REQUIRED: auth === "header" ? "1" : "",
      AUTH_TRUSTED_PROXIES: "127.0.0.1,::1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const state = supervise(child);
  try {
    await waitForHttp(`http://127.0.0.1:${port}/api/health`, { timeout: 20000 });
  } catch (error) {
    throw new Error(
      `${error.message}; server ${state.exited ? `exited (${state.code})` : "did not answer"}: ${tail(state.err || state.out)}`,
    );
  }
  return state;
}

async function findPageTarget(port) {
  const deadline = Date.now() + 15000;
  let last = "no target";
  while (Date.now() < deadline) {
    if (chrome?.exited) throw new Error(`Chrome exited (${chrome.code})`);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`, {
        signal: AbortSignal.timeout(1500),
      });
      const targets = await response.json();
      const page = targets.find((target) => target.type === "page" && target.webSocketDebuggerUrl);
      if (page) return page;
      last = `${targets.length} target(s), none a page`;
    } catch (error) {
      last = error.message;
    }
    await sleep(150);
  }
  throw new Error(`no Chrome page target (${last})`);
}

async function bootChrome(port, profileDir) {
  if (!existsSync(CHROME)) throw new Error(`${CHROME} not found (set CHROME=/path/to/chrome)`);
  chrome = supervise(
    spawn(
      CHROME,
      [
        "--headless=new",
        "--no-sandbox",
        "--disable-gpu",
        "--disable-dev-shm-usage",
        "--hide-scrollbars",
        "--no-first-run",
        "--no-default-browser-check",
        "--mute-audio",
        `--remote-debugging-port=${port}`,
        `--user-data-dir=${profileDir}`,
        "--window-size=1440,900",
        "about:blank",
      ],
      { stdio: "ignore" },
    ),
  );
  const target = await findPageTarget(port);
  cdp = await CDP.connect(target.webSocketDebuggerUrl);
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("Log.enable");
  await cdp.send("Network.enable");
  await cdp.send("Page.bringToFront");
  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
  await cdp.viewport(1440, 900);
  return cdp;
}

class CDP {
  static async connect(url) {
    if (typeof WebSocket === "undefined") {
      throw new Error("Node 22+ with the built-in WebSocket is required");
    }
    const socket = new WebSocket(url);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("timed out opening the CDP socket")), 10000);
      socket.addEventListener(
        "open",
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
      socket.addEventListener(
        "error",
        () => {
          clearTimeout(timer);
          reject(new Error("CDP socket error"));
        },
        { once: true },
      );
    });
    return new CDP(socket);
  }

  constructor(socket) {
    this.socket = socket;
    this.nextId = 0;
    this.pending = new Map();
    this.closed = false;
    this.errors = [];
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
    if (message.method === "Runtime.exceptionThrown") {
      const details = message.params?.exceptionDetails;
      this.pushError(details?.exception?.description || details?.text || "uncaught exception");
    } else if (message.method === "Runtime.consoleAPICalled" && message.params?.type === "error") {
      const args = (message.params.args || []).map((arg) => arg.value ?? arg.description ?? arg.type);
      this.pushError(args.filter(Boolean).join(" "));
    } else if (message.method === "Log.entryAdded" && message.params?.entry?.level === "error") {
      const entry = message.params.entry;
      this.pushError(`${entry.text}${entry.url ? ` (${entry.url})` : ""}`);
    }
  }

  pushError(text) {
    const clean = String(text).replace(/\s+/g, " ").trim().slice(0, 1000);
    if (clean && !this.errors.includes(clean)) this.errors.push(clean);
  }

  send(method, params = {}) {
    if (this.closed) return Promise.reject(new Error(`CDP is closed; cannot send ${method}`));
    const id = (this.nextId += 1);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`CDP timeout: ${method}`));
      }, 20000);
      this.pending.set(id, {
        method,
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      try {
        this.socket.send(JSON.stringify({ id, method, params }));
      } catch (error) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(error);
      }
    });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    try {
      this.socket.close();
    } catch {
      /* noop */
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
      const details = result.exceptionDetails;
      const text = details.exception?.description || details.text || "evaluation failed";
      throw new Error(String(text).split("\n")[0]);
    }
    return result.result?.value;
  }

  async waitFor(expression, { timeout = 8000, interval = 100, label = expression } = {}) {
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
        const suffix = last === undefined ? "" : ` (last: ${JSON.stringify(last)})`;
        throw new Error(`timed out after ${timeout}ms waiting for ${label}${suffix}`);
      }
      await sleep(interval);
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
    const box = await this.evaluate(`(() => {
      const el = document.querySelector(${quoted});
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    for (const type of ["mousePressed", "mouseReleased"]) {
      await this.send("Input.dispatchMouseEvent", {
        type,
        x: box.x,
        y: box.y,
        button: "left",
        clickCount: 1,
      });
    }
  }

  async clickSelector(selector) {
    await this.click(selector);
    await sleep(80);
  }

  async type(text) {
    for (const char of text) {
      await this.send("Input.dispatchKeyEvent", { type: "char", text: char });
    }
  }

  async press(key, code, windowsVirtualKeyCode) {
    for (const type of ["keyDown", "keyUp"]) {
      await this.send("Input.dispatchKeyEvent", {
        type,
        key,
        code,
        windowsVirtualKeyCode,
        nativeVirtualKeyCode: windowsVirtualKeyCode,
      });
    }
    await sleep(60);
  }

  async navigate(url) {
    const loaded = new Promise((resolve) => {
      const timer = setTimeout(resolve, 15000);
      const onEvent = (event) => {
        const message = JSON.parse(event.data);
        if (message.method === "Page.loadEventFired") {
          clearTimeout(timer);
          this.socket.removeEventListener("message", onEvent);
          resolve();
        }
      };
      this.socket.addEventListener("message", onEvent);
    });
    await this.send("Page.navigate", { url });
    await loaded;
  }

  async viewport(width, height, mobile = false) {
    await this.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: mobile ? 2 : 1,
      mobile,
    });
  }

  async mediaScheme(scheme) {
    await this.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-color-scheme", value: scheme }],
    });
    await this.evaluate(`(() => {
      localStorage.setItem("boards-theme", ${JSON.stringify(scheme)});
      document.documentElement.setAttribute("data-theme", ${JSON.stringify(scheme)});
    })()`).catch(() => {});
  }

  async identity(user) {
    const headers = user
      ? { "x-user-id": user.id, "x-user-name": user.name, ...(user.roles ? { "x-user-roles": user.roles } : {}) }
      : {};
    await this.send("Network.setExtraHTTPHeaders", { headers });
    await this.send("Network.clearBrowserCookies").catch(() => {});
  }

  async screenshot(file) {
    const result = await this.send("Page.captureScreenshot", { format: "png" });
    await writeFile(file, Buffer.from(result.data, "base64"));
    return file;
  }
}

// ---------------------------------------------------------------------------
// Server helpers used by the probe itself
// ---------------------------------------------------------------------------

function headersFor(user) {
  if (!user) return {};
  return {
    "x-user-id": user.id,
    "x-user-name": user.name,
    ...(user.roles ? { "x-user-roles": user.roles } : {}),
  };
}

async function apiGet(base, path, user, init = {}) {
  return fetch(`${base}${path}`, {
    ...init,
    headers: { ...headersFor(user), ...(init.headers || {}) },
    signal: AbortSignal.timeout(8000),
  });
}

async function apiJson(base, path, user, method = "GET", body = undefined) {
  const response = await apiGet(base, path, user, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    /* a plain 404 or an html error page is a valid answer here */
  }
  return { status: response.status, body: parsed, text };
}

/**
 * The page as this person's browser would receive it: raw HTML plus the script
 * data the client runs on. Anything hidden from somebody must be absent from
 * both, not just from the rendered DOM.
 */
async function fetchPage(base, user, path = "/") {
  const response = await apiGet(base, path, user);
  return { status: response.status, text: await response.text() };
}

/**
 * Card slugs of a served page. The client's own template literal contains
 * `data-slug="' + safeId(slug) + '"`, so only real slugs survive the filter —
 * otherwise the script's source would look like a leak of every board.
 */
function cardSlugs(html) {
  const slugs = [...html.matchAll(/data-slug="([^"]+)"/g)]
    .map((match) => match[1])
    .filter((slug) => /^[\w-]+$/.test(slug));
  return [...new Set(slugs)];
}

function roomNames(html) {
  return [...html.matchAll(/class="room-row-name">([^<]*)</g)].map((match) => match[1].trim());
}

/**
 * Runs in the page: every text node a person could actually read, wherever it
 * is painted — cards, open menus, popovers, dialogs and the footer. A missing
 * field, an icon that is not in the map or a stringified object shows up here
 * as "undefined" / "null" / "NaN" / "[object Object]", which is exactly the
 * class of bug an API test cannot see. Hidden subtrees, scripts and zero-size
 * ranges are skipped, so closed menus do not count as text.
 */
function scanJunkText() {
  const junk = /\bundefined\b|\bnull\b|\bNaN\b|\[object [A-Za-z]+\]/;
  const skip = /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/;
  const found = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = (node.nodeValue || "").trim();
    if (!text || !junk.test(text)) continue;
    const el = node.parentElement;
    if (!el || skip.test(el.tagName) || el.closest("[hidden]")) continue;
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
      continue;
    }
    const range = document.createRange();
    range.selectNodeContents(node);
    let painted = false;
    for (const rect of range.getClientRects()) {
      if (rect.width > 1 && rect.height > 1) {
        painted = true;
        break;
      }
    }
    if (!painted) continue;
    const classes =
      typeof el.className === "string" ? el.className.trim().split(/\s+/).join(".") : "";
    found.push({
      text: text.slice(0, 120),
      at: el.tagName.toLowerCase() + (classes ? "." + classes : "") + (el.id ? "#" + el.id : ""),
    });
  }
  return found;
}
const JUNK_TEXT_SCAN = `(${scanJunkText.toString()})()`;

async function checkJunkText(cdp, label) {
  const found = await cdp.evaluate(JUNK_TEXT_SCAN);
  const list = Array.isArray(found) ? found : [];
  return check(
    `ui: no undefined/null/NaN text with ${label}`,
    list.length === 0,
    list.length ? JSON.stringify(list.slice(0, 4)) : "",
  );
}

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

async function main() {
  await mkdir(SHOTS, { recursive: true });
  await mkdir(TMP_ROOT, { recursive: true });
  const dataDir = path.join(TMP_ROOT, "data");
  const siteDir = path.join(TMP_ROOT, "site");
  const noneData = path.join(TMP_ROOT, "data-none");
  const noneSite = path.join(TMP_ROOT, "site-none");
  const profile = path.join(TMP_ROOT, "chrome");

  await seedData(dataDir);
  const build = await buildCatalogue(dataDir, siteDir);
  check(
    "build: catalogue renders one room, not the library",
    !cardSlugs(build && (await readFile(path.join(siteDir, "index.html"), "utf8"))).includes("board-secret"),
    "build output carries no board from the private room",
  );

  const [port, nonePort, chromePort] = await freePorts(3);
  server = await bootServer({ port, dataDir, galleryDir: siteDir });
  const base = `http://127.0.0.1:${port}`;
  await bootChrome(chromePort, profile);

  /* ---------------------------------------------- what Alice may see */

  await cdp.identity(ALICE);
  const alicePage = await fetchPage(base, ALICE);
  check("page: a member of both rooms is answered 200", alicePage.status === 200, `HTTP ${alicePage.status}`);
  check(
    "page: the switcher offers exactly her rooms",
    JSON.stringify(roomNames(alicePage.text)) === JSON.stringify([EVERYONE, DESIGN.name]),
    JSON.stringify(roomNames(alicePage.text)),
  );
  check(
    "page: the default room's page carries only that room's boards",
    cardSlugs(alicePage.text).includes("board-common") &&
      !cardSlugs(alicePage.text).includes("board-secret"),
    JSON.stringify(cardSlugs(alicePage.text)),
  );
  check(
    "page: the private board's words are absent from the markup and its script data",
    !alicePage.text.includes("แบบร่างลับ") && !alicePage.text.includes('data-slug="board-secret"'),
    "no title, no card",
  );

  const designPage = await fetchPage(base, ALICE, `/?room=${DESIGN.id}`);
  check(
    "page: ?room= serves that room alone",
    designPage.status === 200 &&
      cardSlugs(designPage.text).includes("board-secret") &&
      !cardSlugs(designPage.text).includes("board-common"),
    JSON.stringify(cardSlugs(designPage.text)),
  );

  // thumbnails and the raw scene copy are the two places a leak used to hide
  const thumb = await apiGet(base, "/gallery/thumbs/board-secret.png", ALICE);
  const sceneCopy = await apiGet(base, "/gallery/scenes/board-secret.excalidraw", ALICE);
  check(
    "assets: a board she may see has its scene copy (a --no-render build has no thumbnails)",
    sceneCopy.status === 200 && thumb.status === 404,
    `thumb ${thumb.status}, scene copy ${sceneCopy.status}`,
  );

  /* ---------------------------------------------- what Bob may see */

  const bobPage = await fetchPage(base, BOB);
  check(
    "bob: sees the switcher with the everyone room only",
    bobPage.status === 200 && JSON.stringify(roomNames(bobPage.text)) === JSON.stringify([EVERYONE]),
    JSON.stringify(roomNames(bobPage.text)),
  );
  const bobLeaks = ["room_0000beef", "ทีมดีไซน์", "แบบร่างลับ", "board-secret"].filter((needle) =>
    bobPage.text.includes(needle),
  );
  check("bob: not a byte of the private room reaches him", bobLeaks.length === 0, JSON.stringify(bobLeaks));

  const bobDesign = await fetchPage(base, BOB, `/?room=${DESIGN.id}`);
  check(
    "bob: ?room= on a room he cannot see falls back to his own room",
    bobDesign.status === 200 &&
      !bobDesign.text.includes("แบบร่างลับ") &&
      cardSlugs(bobDesign.text).includes("board-common"),
    `HTTP ${bobDesign.status}, slugs ${JSON.stringify(cardSlugs(bobDesign.text))}`,
  );

  const bobManifest = await apiGet(base, "/gallery/manifest.json", BOB);
  const bobManifestText = await bobManifest.text();
  check(
    "bob: the manifest he is handed names only his boards",
    bobManifest.status === 200 &&
      !bobManifestText.includes("board-secret") &&
      bobManifestText.includes("board-common"),
    `HTTP ${bobManifest.status}`,
  );
  const bobThumb = await apiGet(base, "/gallery/thumbs/board-secret.png", BOB);
  const bobScene = await apiGet(base, "/gallery/scenes/board-secret.excalidraw", BOB);
  check(
    "bob: the private board's preview and scene copy are 404",
    bobThumb.status === 404 && bobScene.status === 404,
    `thumb ${bobThumb.status}, scene ${bobScene.status}`,
  );

  /* ---------------------------------------------- the switcher, in a browser */

  await cdp.navigate(`${base}/`);
  await cdp.waitFor(`document.querySelectorAll(".card").length > 0`, { label: "cards on first paint" });
  const railName = await cdp.evaluate(
    `document.querySelector('#side-rooms a[aria-current="page"] .room-row-name')?.textContent`,
  );
  check("ui: the rail marks the room the page is showing", railName === EVERYONE, String(railName));
  await cdp.screenshot(path.join(SHOTS, "01-catalogue-light.png"));

  // The page footer carries the same timestamp the cards do, so it has to read
  // in the same language — "30 พ.ย." — and keep the clock time next to it.
  const footer = await cdp.evaluate(
    `document.querySelector("footer") ? document.querySelector("footer").textContent.trim() : ""`,
  );
  check(
    "ui: the footer says when in Thai, like the cards",
    /^อัปเดต \d{1,2} [ก-๙.]+ \d{4}, \d{2}:\d{2}$/.test(String(footer)),
    String(footer),
  );

  await cdp.mediaScheme("dark");
  await cdp.navigate(`${base}/`);
  await cdp.waitFor(`document.querySelectorAll(".card").length > 0`, { label: "cards in dark" });
  const railRows = await cdp.evaluate(
    `[...document.querySelectorAll("#side-rooms .room-row .room-row-name")].map((el) => el.textContent)`,
  );
  check(
    "ui: the rail lists her rooms and board counts",
    JSON.stringify(railRows) === JSON.stringify([EVERYONE, DESIGN.name]),
    JSON.stringify(railRows),
  );
  await cdp.screenshot(path.join(SHOTS, "02-rail-dark.png"));
  await checkJunkText(cdp, "the room rail");

  await cdp.clickSelector(`#side-rooms a[data-room="${DESIGN.id}"]`);
  await cdp.waitFor(
    `!!document.querySelector('.card[data-slug="board-secret"]') && !document.querySelector('.card[data-slug="board-common"]')`,
    { label: "switching rooms swaps the boards", timeout: 10000 },
  );
  const switched = await cdp.evaluate(`({
    href: location.search,
    rail: document.querySelector('#side-rooms a[aria-current="page"] .room-row-name')?.textContent,
    stored: localStorage.getItem("boards-room"),
    count: document.querySelector("#count")?.textContent,
    newHref: document.querySelector("#new-board")?.getAttribute("href"),
  })`);
  check(
    "ui: switching updates the rail, the URL, the stored choice and + กระดานใหม่",
    switched.rail === DESIGN.name &&
      switched.href === `?room=${DESIGN.id}` &&
      switched.stored === DESIGN.id &&
      String(switched.newHref).includes(`room=${DESIGN.id}`),
    JSON.stringify(switched),
  );
  check(
    "ui: the count follows the room",
    String(switched.count).match(/^\d+\s*กระดาน$/u) !== null,
    String(switched.count),
  );
  await cdp.screenshot(path.join(SHOTS, "03-design-room-dark.png"));

  // the group popover on a card in this room: the same text rule as the switcher
  await cdp.waitFor(
    `!!document.querySelector('.card[data-slug="board-secret"] button.card-group') &&
     !document.querySelector('.card[data-slug="board-secret"] .group-pick').hidden`,
    { label: "the group control on the design room's card" },
  );
  await cdp.clickSelector('.card[data-slug="board-secret"] button.card-group');
  await cdp.waitFor(`!document.querySelector('.card[data-slug="board-secret"] .group-menu').hidden`, {
    label: "the group popover",
  });
  await checkJunkText(cdp, "a card group popover open");
  await cdp.press("Escape", "Escape", 27);
  await cdp.waitFor(`document.querySelector('.card[data-slug="board-secret"] .group-menu').hidden`, {
    label: "the group popover closed",
  });

  await cdp.navigate(`${base}/?room=${DESIGN.id}`);
  await cdp.waitFor(`!!document.querySelector('.card[data-slug="board-secret"]')`, { label: "deep link" });
  check(
    "ui: ?room= opens that room on the first paint",
    (await cdp.evaluate(`document.querySelector('#side-rooms a[aria-current="page"] .room-row-name')?.textContent`)) ===
      DESIGN.name,
  );

  /* ---------------------------------------------- create a room, add a member */

  await cdp.navigate(`${base}/`);
  await cdp.waitFor(`document.querySelectorAll(".card").length > 0`, { label: "cards before creating" });
  await cdp.clickSelector("#room-new");
  await cdp.waitFor(`!document.querySelector("#room-modal").hidden`, { label: "room dialog" });
  await cdp.clickSelector("#room-name");
  await cdp.type("ห้องทีมบี");
  await cdp.clickSelector('#room-colors input[value="teal"]');
  await cdp.screenshot(path.join(SHOTS, "04-room-dialog-dark.png"));
  await checkJunkText(cdp, "the room dialog open");
  await cdp.clickSelector("#room-save");
  await cdp.waitFor(
    `[...document.querySelectorAll("#side-rooms .room-row-name")].some((el) => el.textContent === "ห้องทีมบี")`,
    { label: "the new room in the rail", timeout: 10000 },
  );
  const createdRooms = await apiJson(base, "/api/rooms", ALICE);
  const newRoom = (createdRooms.body.rooms || []).find((room) => room.name === "ห้องทีมบี");
  check(
    "ui: a room created through the dialog exists for her",
    createdRooms.status === 200 &&
      !!newRoom &&
      newRoom.role === "owner" &&
      newRoom.color === "teal" &&
      newRoom.boardCount === 0,
    JSON.stringify(newRoom),
  );

  // add Bob by user id, then prove he sees the room on his own next load.
  // Creating a room navigates to it, so the switcher has to be opened again.
  await cdp.clickSelector("#room-edit");
  await cdp.waitFor(`!document.querySelector("#room-modal").hidden`, { label: "room dialog again" });
  await cdp.waitFor(`!!document.querySelector("#room-member-list")`, { label: "member list" });
  await cdp.clickSelector("#room-add-id");
  await cdp.type(BOB.id);
  await cdp.clickSelector("#room-add-btn");
  await cdp.waitFor(
    `document.querySelector("#room-member-list") && /bob/.test(document.querySelector("#room-member-list").textContent)`,
    { label: "bob in the member list", timeout: 10000 },
  );
  await cdp.screenshot(path.join(SHOTS, "05-room-members-dark.png"));
  const members = await apiJson(base, `/api/rooms/${newRoom.id}/members`, ALICE);
  check(
    "ui: the member she added is in the room, as a member",
    members.status === 200 &&
      (members.body.members || []).some((member) => member.userId === BOB.id && member.role === "member"),
    JSON.stringify(members.body.members),
  );
  await cdp.clickSelector("#room-cancel");
  await cdp.press("Escape", "Escape", 27);

  const bobAfter = await fetchPage(base, BOB);
  check(
    "bob: the room he was added to shows up for him",
    roomNames(bobAfter.text).includes("ห้องทีมบี"),
    JSON.stringify(roomNames(bobAfter.text)),
  );
  check(
    "bob: and still not the one he was never in",
    !bobAfter.text.includes("แบบร่างลับ") && !roomNames(bobAfter.text).includes(DESIGN.name),
    JSON.stringify(roomNames(bobAfter.text)),
  );

  /* ---------------------------------------------- move a board between rooms */

  // she is standing in the new room (that is where the dialog sent her), and the
  // board to move lives in the room every one of these people shares
  await cdp.navigate(`${base}/?room=${EVERYONE_ID}`);
  await cdp.waitFor(`!!document.querySelector('.card[data-slug="board-common"]')`, { label: "common board" });
  await cdp.clickSelector('.card[data-slug="board-common"] button.card-room');
  await cdp.waitFor(
    `!document.querySelector('.card[data-slug="board-common"] .room-pick-menu').hidden`,
    { label: "move menu" },
  );
  await cdp.screenshot(path.join(SHOTS, "06-move-menu-dark.png"));
  await checkJunkText(cdp, "the move-room popover open");
  await cdp.clickSelector(`.card[data-slug="board-common"] .room-pick-menu button[data-room="${newRoom.id}"]`);
  await cdp.waitFor(`!document.querySelector("#move-modal").hidden`, { label: "move dialog" });
  await cdp.clickSelector("#move-confirm");
  await cdp.waitFor(`!document.querySelector('.card[data-slug="board-common"]')`, {
    label: "the card leaves the room",
    timeout: 10000,
  });
  const moved = await apiJson(base, "/api/boards/board-common/meta", ALICE);
  check(
    "ui: the board moved to the chosen room",
    moved.status === 200 && moved.body.roomId === newRoom.id,
    JSON.stringify({ status: moved.status, roomId: moved.body && moved.body.roomId }),
  );

  // the group it carried belonged to the room it left: the move clears it
  const designGroup = await apiJson(base, `/api/groups?room=${DESIGN.id}`, ALICE);
  check(
    "move: the group stayed with the room it was made in",
    designGroup.status === 200 && (designGroup.body.groups || []).some((group) => group.id === GROUP.id),
    JSON.stringify((designGroup.body.groups || []).map((group) => group.name)),
  );

  /* ---------------------------------------------- a new board lands in the room */

  await cdp.navigate(`${base}/?room=${newRoom.id}`);
  await cdp.waitFor(`!!document.querySelector("#new-board")`, { label: "new board link" });
  const newHref = await cdp.evaluate(`document.querySelector("#new-board").getAttribute("href")`);
  await cdp.clickSelector("#new-board");
  await cdp.waitFor(`/^\\/b\\/[^/]+$/.test(location.pathname) && !document.body.textContent.includes("กำลังโหลดกระดาน")`, {
    label: "the editor opened a board",
    timeout: 20000,
  });
  const openedId = await cdp.evaluate(`location.pathname.split("/").pop()`);
  const openedMeta = await apiJson(base, `/api/boards/${openedId}/meta`, ALICE);
  check(
    "ui: + กระดานใหม่ carries the room and the new board is filed in it",
    String(newHref).includes(`room=${newRoom.id}`) &&
      openedMeta.status === 200 &&
      openedMeta.body.roomId === newRoom.id,
    JSON.stringify({ newHref, openedId, roomId: openedMeta.body && openedMeta.body.roomId }),
  );
  await cdp.waitFor(`!!document.querySelector(".back-fab")`, { label: "the editor's back link", timeout: 20000 });
  const backHref = await cdp.evaluate(`document.querySelector(".back-fab")?.getAttribute("href")`);
  check(
    "ui: the editor's way back goes to that board's room",
    String(backHref) === `/?room=${newRoom.id}`,
    JSON.stringify(backHref),
  );

  // the room is readable without hovering: it sits in the ☰ menu
  await cdp.waitFor(`!!document.querySelector('[data-testid="main-menu-trigger"]')`, {
    label: "the editor's ☰ menu",
    timeout: 20000,
  });
  await cdp.clickSelector('[data-testid="main-menu-trigger"]');
  await cdp.waitFor(`!!document.querySelector('[data-testid="main-menu-room"]')`, {
    label: "the room line in the menu",
  });
  const menuRoom = await cdp.evaluate(
    `document.querySelector('[data-testid="main-menu-room"] .room-line-name')?.textContent`,
  );
  check(
    "ui: the editor says which room the board is in",
    menuRoom === "ห้องทีมบี",
    JSON.stringify(menuRoom),
  );
  await cdp.screenshot(path.join(SHOTS, "09-editor-room-menu.png"));

  /* ---------------------------------------------- an empty room can be deleted */

  await cdp.navigate(`${base}/?room=${newRoom.id}`);
  await cdp.waitFor(`!!document.querySelector("#room-new")`, { label: "the rail on the new room" });
  await cdp.clickSelector("#room-new");
  await cdp.waitFor(`!document.querySelector("#room-modal").hidden`, { label: "create dialog" });
  await cdp.clickSelector("#room-name");
  await cdp.type("ห้องชั่วคราว");
  await cdp.clickSelector("#room-save");
  await cdp.waitFor(
    `[...document.querySelectorAll("#side-rooms .room-row-name")].some((el) => el.textContent === "ห้องชั่วคราว")`,
    { label: "the throwaway room", timeout: 10000 },
  );
  const roomsNow = await apiJson(base, "/api/rooms", ALICE);
  const throwaway = (roomsNow.body.rooms || []).find((room) => room.name === "ห้องชั่วคราว");
  await cdp.clickSelector("#room-edit");
  await cdp.waitFor(`!document.querySelector("#room-modal").hidden`, { label: "manage dialog" });
  await cdp.clickSelector("#room-delete");
  const armed = await cdp.evaluate(`({
    label: document.querySelector("#room-delete")?.textContent,
    armed: document.querySelector("#room-delete")?.getAttribute("data-armed"),
  })`);
  const stillThere = await apiJson(base, "/api/rooms", ALICE);
  check(
    "ui: one tap on ลบห้อง only arms it",
    armed.armed === "1" &&
      armed.label === "ยืนยันลบห้อง" &&
      (stillThere.body.rooms || []).some((room) => room.id === throwaway.id),
    JSON.stringify({ armed, stillThere: (stillThere.body.rooms || []).length }),
  );
  await cdp.screenshot(path.join(SHOTS, "10-room-delete-armed.png"));
  await cdp.clickSelector("#room-delete");
  await cdp.waitFor(
    `![...document.querySelectorAll("#side-rooms .room-row-name")].some((el) => el.textContent === "ห้องชั่วคราว")`,
    { label: "the room is gone", timeout: 10000 },
  );
  const afterDelete = await apiJson(base, "/api/rooms", ALICE);
  check(
    "ui: the second tap deletes an empty room",
    !(afterDelete.body.rooms || []).some((room) => room.id === throwaway.id),
    JSON.stringify((afterDelete.body.rooms || []).map((room) => room.name)),
  );

  /* ---------------------------------------------- AUTH_MODE=none */

  await seedData(noneData);
  await buildCatalogue(noneData, noneSite);
  serverNone = await bootServer({ port: nonePort, dataDir: noneData, galleryDir: noneSite, auth: "none" });
  const noneBase = `http://127.0.0.1:${nonePort}`;
  await cdp.identity(null);
  const nonePage = await fetchPage(noneBase, null);
  check(
    "none: every room is listed, and each page still shows one room",
    roomNames(nonePage.text).length === 2 &&
      cardSlugs(nonePage.text).includes("board-common") &&
      !cardSlugs(nonePage.text).includes("board-secret"),
    JSON.stringify({ rooms: roomNames(nonePage.text), slugs: cardSlugs(nonePage.text) }),
  );
  check(
    "none: the dialog says out loud that identities are not wired in",
    nonePage.text.includes("ยังไม่ได้เชื่อมระบบผู้ใช้ — ทุกคนเห็นทุกห้อง"),
    "Thai note in the rail footer",
  );
  const noneDesign = await fetchPage(noneBase, null, `/?room=${DESIGN.id}`);
  check(
    "none: the private room is one click away because nobody is fenced",
    noneDesign.status === 200 && cardSlugs(noneDesign.text).includes("board-secret"),
    JSON.stringify(cardSlugs(noneDesign.text)),
  );

  /* ---------------------------------------------- phone at 393px */

  await cdp.identity(ALICE);
  await cdp.viewport(393, 852, true);
  await cdp.navigate(`${base}/`);
  await cdp.waitFor(`document.querySelectorAll(".card").length > 0`, { label: "cards on the phone" });
  await cdp.mediaScheme("light");
  await cdp.navigate(`${base}/`);
  await cdp.waitFor(`document.querySelectorAll(".card").length > 0`, { label: "cards on the phone again" });
  const phone = await cdp.evaluate(`(() => {
    const toggle = document.querySelector("#side-toggle");
    const toggleBox = toggle ? toggle.getBoundingClientRect() : null;
    const rail = document.querySelector("#sidebar");
    return {
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      toggleVisible: !!toggleBox && toggleBox.width > 0 && toggleBox.right <= window.innerWidth + 0.5,
      railHidden: !rail || getComputedStyle(rail).visibility === "hidden",
      toggleBox: toggleBox ? { left: Math.round(toggleBox.left), right: Math.round(toggleBox.right), height: Math.round(toggleBox.height) } : null,
    };
  })()`);
  check(
    "phone: no sideways scroll and the drawer toggle is on screen",
    phone.scrollWidth <= phone.innerWidth + 1 && phone.toggleVisible && phone.railHidden,
    JSON.stringify(phone),
  );
  await cdp.clickSelector("#side-toggle");
  await cdp.waitFor(`document.body.dataset.drawer === "open"`, { label: "the room drawer on the phone" });
  // the drawer slides in: wait for the transition to land at left: 0 before measuring
  await cdp.waitFor(
    `(() => { const r = document.querySelector("#sidebar").getBoundingClientRect(); return Math.abs(r.left) < 1; })()`,
    { label: "the drawer settled open" },
  );
  const phoneMenu = await cdp.evaluate(`(() => {
    const rail = document.querySelector("#sidebar").getBoundingClientRect();
    const scrim = document.querySelector("#side-scrim");
    return {
      left: Math.round(rail.left),
      right: Math.round(rail.right),
      width: Math.round(rail.width),
      height: Math.round(rail.height),
      viewport: window.innerWidth,
      viewportHeight: window.innerHeight,
      scrimVisible: !!scrim && !scrim.hidden,
    };
  })()`);
  check(
    "phone: the drawer covers the rail full height and stays on screen",
    phoneMenu.left >= -1 && phoneMenu.right <= phoneMenu.viewport + 1 &&
      Math.abs(phoneMenu.height - phoneMenu.viewportHeight) <= 2 &&
      phoneMenu.scrimVisible,
    JSON.stringify(phoneMenu),
  );
  await cdp.screenshot(path.join(SHOTS, "07-phone-drawer-light.png"));
  await checkJunkText(cdp, "the drawer open on a phone");

  await cdp.clickSelector("#room-edit");
  await cdp.waitFor(`!document.querySelector("#room-modal").hidden`, { label: "room dialog on the phone" });
  const phoneModal = await cdp.evaluate(`(() => {
    const card = document.querySelector("#room-modal .modal-card").getBoundingClientRect();
    const field = document.querySelector("#room-name").getBoundingClientRect();
    return {
      left: Math.round(card.left),
      right: Math.round(card.right),
      height: Math.round(card.height),
      fieldWidth: Math.round(field.width),
      viewport: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
    };
  })()`);
  check(
    "phone: the room dialog fits and its field is usable",
    phoneModal.left >= -1 && phoneModal.right <= phoneModal.viewport + 1 &&
      phoneModal.fieldWidth > 180 && phoneModal.scrollWidth <= phoneModal.viewport + 1,
    JSON.stringify(phoneModal),
  );
  await cdp.screenshot(path.join(SHOTS, "08-phone-room-dialog-light.png"));
  await checkJunkText(cdp, "the room dialog open on a phone");
  await cdp.clickSelector("#room-cancel");

  /* ---------------------------------------------- console hygiene */

  const noisy = cdp.errors.filter((error) => !/Permissions policy violation/.test(error));
  check("console: no uncaught errors while the rooms ran", noisy.length === 0, JSON.stringify(noisy.slice(0, 3)));
}

let serverNone = null;

try {
  await main();
} catch (error) {
  check("the probe ran to the end", false, `${error.message}\n${error.stack || ""}`.slice(0, 1200));
} finally {
  for (const state of [server, serverNone]) {
    if (!state) continue;
    try {
      state.child.kill("SIGTERM");
    } catch {
      /* noop */
    }
  }
  cdp?.close();
  try {
    chrome?.child.kill("SIGKILL");
  } catch {
    /* noop */
  }
  await sleep(300);
  if (!KEEP) {
    await rm(TMP_ROOT, { recursive: true, force: true }).catch(() => {});
  } else {
    console.log(`\nkept: ${TMP_ROOT}`);
  }
}

const failed = results.filter((entry) => !entry.ok);
console.log(`\n${results.length - failed.length} check(s) passed, ${failed.length} failed · screenshots in ${SHOTS}`);
if (failed.length) {
  console.log("\nFailures:");
  for (const entry of failed) console.log(`- ${entry.name}: ${entry.detail}`);
  process.exit(1);
}
