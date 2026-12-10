#!/usr/bin/env node
/**
 * scripts/probe-gallery-design.mjs — assert the catalogue's phone/desktop
 * design contract in a real headless Chrome.
 *
 * The audit that prompted the fix measured a 393px page in the browser, so the
 * only honest regression test is also a browser: the catalogue is built from a
 * throwaway scene fixture into a throwaway site directory, served by a stub
 * (no app/, no real gallery data), and measured over CDP.
 *
 *   node scripts/probe-gallery-design.mjs            # build + render + assert
 *   node scripts/probe-gallery-design.mjs --keep     # keep the temp world
 *
 * Checks, at 393x852 and 1400x900, light and dark:
 *   - no horizontal overflow (scrollWidth === viewport width)
 *   - the sticky phone bar is <= 300px tall and never covers a card
 *   - the group chip bar scrolls away while the title/actions/search bar stays
 *   - view switch + theme + "+ กระดานใหม่" share one row; search is full width
 *   - white CTA text is >= 4.5:1 against every stop of the button gradient
 *   - every small control grows a >= 40px hit area (44px card actions on phones)
 *   - no visible text under 12px on a phone (.meta is 13px)
 *   - thumbnails: first 3 eager/high priority, all lazy below, all sized
 *   - every card/list preview covers its .shot box edge to edge at 1400 and
 *     393 in both themes: the img box matches within 1px, object-fit is
 *     cover, and .shot carries no padding (bento keeps its own cover check)
 *   - card metadata is Thai and the theme-color meta follows the theme
 *   - the sticky phone bar is frosted, not see-through, in both themes
 *   - the card title is a real link and the card controls never navigate
 *   - one empty state, driven by the boot answer and by the search
 *   - dialogs trap Tab, make the page behind inert, close on Escape and hand
 *     focus back to the button that opened them
 *   - the toast is a polite live region and errors stay up about 4s
 *   - a failing or short /api/boards answer keeps the built cards and shows a
 *     retryable banner instead of emptying the grid
 *   - the group bar folds and unfolds as a clipped row: sampled heights only
 *     ever move one way, the tab order skips it when folded, a boot that
 *     starts folded is folded on its first frame, reduced motion cuts the
 *     animation out, and interrupting a fold still settles
 *   - bento: at 1, 2, 3, 5, 6, 7 and 12 boards (every one large, and a mixed
 *     catalogue in two group sections) each row fills the grid width at
 *     1920x1080, 1400x900, 1180x800, 1000x900, 900x900 and 393x852, tiles keep
 *     a sensible shape and the page never scrolls sideways
 *   - bento rows stay short: a one-row tile is <= 190px, no tile is over 380px,
 *     and a section holding a single board is one row instead of a poster
 *   - bento tiles under 300px wide stack their buttons under the title, so the
 *     title box spans the tile and the title itself stays on one line
 *   - on a phone the gap under the group chip panel is empty: hiding the panel
 *     changes no pixel there, so nothing (no clipped shadow) paints a band
 *   - no painted text node says `undefined`, `null`, `NaN` or `[object Object]`
 *     — on the page, in the delete/rename/group dialogs, in a card's group
 *     popover, in the room switcher and in the room dialog
 */
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { cp, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { existsSync, readFileSync, statSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const BUILD = path.join(ROOT, "gallery", "build.mjs");
const CHROME =
  process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const KEEP = process.argv.includes("--keep");
const TMP_ROOT = path.join(os.tmpdir(), `gallery-design-${process.pid}`);
const SHOTS = "/tmp/fix-design";
// mid-animation stills, kept apart from the design shots on purpose
const FOLD_SHOTS = "/tmp/fix-fold";
const BENTO_SHOTS = "/tmp/fix-bento2";
// card/list preview evidence for the cover fix; before/after copies live here
const COVER_SHOTS = "/tmp/fix-cover";
const FIRST_SHOTS = "/tmp/fix-firstgroup";
// card-row evidence for the wrapped-title alignment fix
const CARD_SHOTS = "/tmp/fix-cards";

const GROUPS = [
  { id: "grp_aaaaaaaa", name: "งาน", color: "violet" },
  { id: "grp_bbbbbbbb", name: "ส่วนตัว", color: "blue" },
  { id: "grp_cccccccc", name: "คลัง", color: "teal" },
];

function rect(id, x, y, width, height) {
  return {
    id,
    type: "rectangle",
    x,
    y,
    width,
    height,
    angle: 0,
    strokeColor: "#1e1e1e",
    backgroundColor: "transparent",
    fillStyle: "solid",
    strokeWidth: 2,
    strokeStyle: "solid",
    roughness: 1,
    opacity: 100,
    groupIds: [],
    frameId: null,
    roundness: null,
    seed: 1,
    version: 1,
    versionNonce: 1,
    isDeleted: false,
    boundElements: null,
    updated: 1,
    link: null,
    locked: false,
  };
}

const BOARDS = [
  { id: "board-roadmap", title: "แผนงานไตรมาสนี้", group: 0, elements: [rect("r1", 0, 0, 1200, 620)] },
  { id: "board-dashboard", title: "Dashboard", group: 0, elements: [rect("r1", 0, 0, 980, 540)] },
  { id: "board-notes", title: "Notes", group: 1, elements: [rect("r1", 0, 0, 420, 300)] },
  { id: "board-tower", title: "Tower", group: 1, elements: [rect("r1", 0, 0, 360, 880)] },
  { id: "board-archive", title: "คลังไอเดีย", group: 2, elements: [rect("r1", 0, 0, 700, 420)] },
  { id: "board-sketch", title: "Sketch", group: 2, elements: [rect("r1", 0, 0, 520, 340)] },
];

// Four boards fill one card row at 1400px. The second title needs two lines at
// that width, which used to push its picker and buttons below its neighbours.
// One group puts all four in a single section, so a row is one row of cards.
const CARD_ROW_BOARDS = [
  { id: "row-one", title: "แผนงานไตรมาสนี้", group: 0, elements: [rect("r1", 0, 0, 1200, 620)] },
  {
    id: "row-two",
    title:
      "ฟำพเสา่กหอวำพสา่เืกนิวหกสาดเ้า่ฝหกดอท ฟำพเสา่กหอวำพสา่เืกนิวหกสาดเ้า่ฝหกดอท",
    group: 0,
    elements: [rect("r1", 0, 0, 980, 540)],
  },
  { id: "row-three", title: "Dashboard", group: 0, elements: [rect("r1", 0, 0, 700, 420)] },
  { id: "row-four", title: "Notes", group: 0, elements: [rect("r1", 0, 0, 520, 340)] },
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function freePorts(count) {
  const listeners = [];
  const ports = [];
  for (let i = 0; i < count; i += 1) {
    const listener = net.createServer();
    await new Promise((resolve, reject) => {
      listener.once("error", reject);
      listener.listen(0, "127.0.0.1", resolve);
    });
    ports.push(listener.address().port);
    listeners.push(listener);
  }
  await Promise.all(
    listeners.map((listener) => new Promise((resolve) => listener.close(resolve))),
  );
  return ports;
}

async function run(command, args, { env = process.env, timeout = 180000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: ROOT,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        /* already gone */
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
// Throwaway fixture + catalogue build.
// ---------------------------------------------------------------------------

async function seed(dataDir, boards = BOARDS) {
  await mkdir(dataDir, { recursive: true });
  const now = Date.now();
  await writeFile(
    path.join(dataDir, ".groups.json"),
    JSON.stringify({
      version: 1,
      groups: GROUPS.map((group, index) => ({
        ...group,
        createdAt: new Date(now - (index + 1) * 86400000).toISOString(),
        updatedAt: new Date(now - (index + 1) * 86400000).toISOString(),
      })),
    }),
  );
  for (const [index, board] of boards.entries()) {
    const dir = path.join(dataDir, board.id);
    await mkdir(dir, { recursive: true });
    const scene = {
      type: "excalidraw",
      version: 2,
      source: "scripts/probe-gallery-design.mjs",
      elements: board.elements,
      appState: { viewBackgroundColor: "#ffffff" },
      files: {},
    };
    const scenePath = path.join(dir, "scene.excalidraw");
    await writeFile(scenePath, JSON.stringify(scene));
    await writeFile(
      path.join(dir, "meta.json"),
      JSON.stringify({
        title: board.title,
        subtitle: "",
        tags: ["probe"],
        // one group per board: the single key the server writes too
        groupId: GROUPS[board.group].id,
      }),
    );
    // distinct days so the Thai date is visible in the meta line
    const stamp = new Date(now - index * 3 * 86400000);
    await utimes(scenePath, stamp, stamp).catch(() => {});
  }
}

// A catalogue whose server really holds nothing: the only way to see the
// zero-board empty state instead of the zero-match one.
async function seedEmpty(dataDir) {
  await mkdir(dataDir, { recursive: true });
  await writeFile(
    path.join(dataDir, ".groups.json"),
    JSON.stringify({ version: 1, groups: [] }, null, 2),
  );
}

// The live bug's shape: real boards, no groups at all. The build writes no
// group hints, so the page can only learn "zero" from /api/groups.
async function seedZeroGroups(dataDir) {
  await seed(dataDir);
  await writeFile(
    path.join(dataDir, ".groups.json"),
    JSON.stringify({ version: 1, groups: [] }, null, 2),
  );
  for (const board of BOARDS) {
    const metaPath = path.join(dataDir, board.id, "meta.json");
    const meta = JSON.parse(await readFile(metaPath, "utf8"));
    delete meta.groupIds;
    delete meta.groupId;
    await writeFile(metaPath, JSON.stringify(meta));
  }
}

async function buildSite(dataDir, siteDir, args = []) {
  await mkdir(siteDir, { recursive: true });
  const result = await run(process.execPath, [BUILD, ...args], {
    env: { ...process.env, SCENES_DIR: dataDir, SITE_DIR: siteDir },
  });
  if (result.code !== 0 || !existsSync(path.join(siteDir, "index.html"))) {
    throw new Error(`catalogue build failed (${result.code}): ${result.err || result.out}`);
  }
  return result;
}

// ---------------------------------------------------------------------------
// Stub server: static catalogue + the two API answers the page asks for.
// ---------------------------------------------------------------------------

// `state` lets a test flip either API to a failure or to a short answer, which
// is how the warning banner and the stale-list guard get exercised.
function serve(siteDir, dataDir, port, state = { boards: "ok", groups: "ok" }) {
  const manifest = JSON.parse(readFileSync(path.join(siteDir, "manifest.json"), "utf8"));
  const seeded = JSON.parse(readFileSync(path.join(dataDir, ".groups.json"), "utf8")).groups;
  // The probe creates groups through the real page, so the stub keeps the list
  // in memory: each scenario can empty it again without rebuilding the site.
  if (!Array.isArray(state.groupList)) state.groupList = seeded.map((group) => ({ ...group }));
  if (!(state.membership instanceof Map)) state.membership = new Map();
  if (!Array.isArray(state.patches)) state.patches = [];
  if (!(state.missing instanceof Set)) state.missing = new Set();
  if (!Number.isInteger(state.groupSeq)) state.groupSeq = 0;
  const json = (res, status, body) => {
    res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(body));
  };
  const bodyOf = (req) =>
    new Promise((resolve) => {
      let raw = "";
      req.on("data", (chunk) => { raw += chunk; });
      req.on("end", () => {
        try { resolve(raw ? JSON.parse(raw) : null); } catch (error) { resolve(null); }
      });
    });
  const counts = new Map();
  for (const board of manifest.boards) {
    for (const id of board.groupIds || []) counts.set(id, (counts.get(id) || 0) + 1);
  }
  const types = {
    ".html": "text/html; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".excalidraw": "application/json; charset=utf-8",
  };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const pathname = decodeURIComponent(url.pathname);
    if (pathname === "/api/boards") {
      if (state.boards === "fail") {
        res.writeHead(500, { "content-type": "text/plain" });
        res.end("boom");
        return;
      }
      const boards =
        state.boards === "empty"
          ? []
          : state.boards === "one-less"
            ? manifest.boards.slice(1)
            : manifest.boards;
      res.writeHead(200, { "content-type": types[".json"] });
      res.end(JSON.stringify({ boards }));
      return;
    }
    if (pathname === "/api/groups") {
      if (state.groups === "fail") {
        res.writeHead(500, { "content-type": "text/plain" });
        res.end("boom");
        return;
      }
      if (req.method === "POST") {
        const body = await bodyOf(req);
        const name = String((body && body.name) || "").trim();
        if (!name || name.length > 60) {
          json(res, 400, { error: "name required" });
          return;
        }
        if (state.groupList.some((group) => group.name === name)) {
          json(res, 409, { error: "duplicate name" });
          return;
        }
        state.groupSeq += 1;
        const stamp = new Date().toISOString();
        const group = {
          id: "grp_probe_" + state.groupSeq,
          name,
          color: body && body.color ? body.color : "violet",
          createdAt: stamp,
          updatedAt: stamp,
        };
        state.groupList.push(group);
        state.lastGroup = group;
        json(res, 201, { group: { ...group, count: 0 } });
        return;
      }
      json(res, 200, {
        groups: state.groupList.map((group) => ({
          id: group.id,
          name: group.name,
          color: group.color,
          count: counts.get(group.id) || 0,
        })),
      });
      return;
    }
    // test hook: let a board disappear server-side, so the page's 404 path can
    // be exercised through the real form instead of a missing route
    if (pathname === "/api/__probe/missing" && req.method === "POST") {
      const body = await bodyOf(req);
      const slug = body && typeof body.slug === "string" ? body.slug : "";
      if (!slug) {
        json(res, 400, { error: "slug required" });
        return;
      }
      state.missing.add(slug);
      json(res, 200, { ok: true });
      return;
    }
    const metaPath = pathname.match(/^\/api\/boards\/([^/]+)\/meta$/);
    if (metaPath && req.method === "PATCH") {
      const slug = metaPath[1];
      const body = await bodyOf(req);
      // one group per board: the older array shape carries 0 or 1 id
      const groupIds =
        body && Array.isArray(body.groupIds)
          ? body.groupIds.filter((id) => typeof id === "string" && id).slice(0, 1)
          : body && typeof body.groupId === "string" && body.groupId
            ? [body.groupId]
            : [];
      if (state.missing.has(slug) || !manifest.boards.some((board) => board.id === slug)) {
        json(res, 404, { error: "unknown board" });
        return;
      }
      if (groupIds.some((id) => !state.groupList.some((group) => group.id === id))) {
        json(res, 400, { error: "unknown group" });
        return;
      }
      state.membership.set(slug, groupIds.slice());
      state.patches.push({ slug, groupIds: groupIds.slice() });
      json(res, 200, { ok: true, groupIds });
      return;
    }
    const groupPath = pathname.match(/^\/api\/groups\/([^/]+)$/);
    if (groupPath && req.method === "DELETE") {
      const id = groupPath[1];
      const before = state.groupList.length;
      const kept = state.groupList.filter((group) => group.id !== id);
      state.groupList.splice(0, state.groupList.length, ...kept);
      for (const [slug, ids] of [...state.membership]) {
        const next = ids.filter((value) => value !== id);
        if (next.length) state.membership.set(slug, next);
        else state.membership.delete(slug);
      }
      json(res, before === kept.length ? 404 : 200, {
        ok: before !== kept.length,
        moved: 0,
      });
      return;
    }
    let file = null;
    if (pathname === "/" || pathname === "/index.html") {
      file = path.join(siteDir, "index.html");
    } else if (pathname === "/manifest.json") {
      file = path.join(siteDir, "manifest.json");
    } else if (pathname.startsWith("/gallery/")) {
      file = path.join(siteDir, pathname.slice("/gallery/".length));
    }
    if (!file || !file.startsWith(siteDir) || !existsSync(file) || statSync(file).isDirectory()) {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("not found");
      return;
    }
    res.writeHead(200, {
      "content-type": types[path.extname(file)] || "application/octet-stream",
      "cache-control": "no-cache",
    });
    res.end(readFileSync(file));
  });
  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}

// ---------------------------------------------------------------------------
// Minimal CDP driver (Node's global WebSocket, no dependencies).
// ---------------------------------------------------------------------------

async function launchChrome(port, profileDir) {
  const child = spawn(
    CHROME,
    [
      "--headless=new",
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profileDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-gpu",
      "--hide-scrollbars",
      "--disable-extensions",
      "--disable-dev-shm-usage",
      // keep the page's own timers honest: a backgrounded renderer throttles
      // setTimeout to 1s buckets, which would make a 120ms debounce look dead
      "--disable-background-timer-throttling",
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
      "--window-size=1400,900",
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  let version = null;
  for (let i = 0; i < 120; i += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`);
      version = await response.json();
      break;
    } catch {
      await sleep(100);
    }
  }
  if (!version) throw new Error("Chrome did not expose a debugging port");
  const ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) reject(new Error(JSON.stringify(message.error)));
      else resolve(message.result);
    }
  };
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const messageId = ++id;
      pending.set(messageId, { resolve, reject });
      ws.send(
        JSON.stringify({ id: messageId, method, params, ...(sessionId ? { sessionId } : {}) }),
      );
    });
  return {
    send,
    close: () => {
      try {
        ws.close();
      } catch {
        /* already closed */
      }
      try {
        child.kill("SIGKILL");
      } catch {
        /* already gone */
      }
    },
  };
}

async function newPage(cdp, url) {
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const send = (method, params) => cdp.send(method, params, sessionId);
  await send("Page.enable");
  await send("Runtime.enable");
  const page = {
    async goto(address) {
      await send("Page.navigate", { url: address });
      for (let i = 0; i < 100; i += 1) {
        // A page may legitimately have no cards (empty catalogue), so readiness
        // is judged on the header instead of on a card.
        const ready = await page
          .eval('document.readyState === "complete" && !!document.querySelector("header")')
          .catch(() => false);
        if (ready) break;
        await sleep(100);
      }
      await sleep(250);
    },
    async eval(expression) {
      const result = await send("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (result.exceptionDetails) {
        throw new Error(
          result.exceptionDetails.text +
            " " +
            (result.exceptionDetails.exception?.description || ""),
        );
      }
      return result.result.value;
    },
    async viewport(width, height, mobile) {
      await send("Emulation.setDeviceMetricsOverride", {
        width,
        height,
        deviceScaleFactor: mobile ? 2 : 1,
        mobile,
      });
    },
    async emulateMedia(scheme, extra = []) {
      await send("Emulation.setEmulatedMedia", {
        features: [{ name: "prefers-color-scheme", value: scheme }, ...extra],
      });
    },
    // runs before any page script on every following navigation, which is the
    // only way to see what the very first painted frame looks like
    async addInitScript(source) {
      const { identifier } = await send("Page.addScriptToEvaluateOnNewDocument", { source });
      return identifier;
    },
    async removeInitScript(identifier) {
      await send("Page.removeScriptToEvaluateOnNewDocument", { identifier });
    },
    // a background tab reports document.visibilityState "hidden", and a hidden
    // page runs neither rAF nor CSS transitions: something earlier in the run
    // leaves the tab in the background, so the animation checks bring it back
    async activate() {
      await send("Page.bringToFront").catch(() => {});
      await sleep(120);
      return page.eval("document.visibilityState");
    },
    async key(name, options = {}) {
      const codes = { Tab: 9, Escape: 27, Enter: 13, " ": 32 };
      const base = {
        key: name,
        code: name === " " ? "Space" : name,
        windowsVirtualKeyCode: codes[name] || 0,
        nativeVirtualKeyCode: codes[name] || 0,
        modifiers: options.shift ? 8 : 0,
      };
      await send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...base });
      await send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
      await sleep(80);
    },
    async scrollTo(y) {
      await page.eval(`window.scrollTo(0, ${Math.max(0, Math.round(y))})`);
      await sleep(120);
    },
    async shot(name, dir = SHOTS) {
      const { data } = await send("Page.captureScreenshot", { format: "png" });
      await mkdir(dir, { recursive: true });
      const file = path.join(dir, `${name}.png`);
      await writeFile(file, Buffer.from(data, "base64"));
      return file;
    },
    async close() {
      await cdp.send("Target.closeTarget", { targetId });
    },
  };
  return page;
}

// ---------------------------------------------------------------------------
// Page-side measurements. Each returns plain JSON so the assertion code stays
// in Node (where a failure can print a useful message).
// ---------------------------------------------------------------------------

const MEASURE = `(() => {
  const visible = (el) => {
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none";
  };
  const box = (el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height, bottom: r.bottom, right: r.right };
  };
  const top = document.querySelector(".top");
  const groupbar = document.querySelector("#groupbar");
  const header = document.querySelector("header");
  const card = document.querySelector(".card");
  const search = document.querySelector("#q");
  const view = document.querySelector("#view-switch");
  const theme = document.querySelector("#theme-toggle");
  const app = document.querySelector(".app-link");
  return {
    width: innerWidth,
    height: innerHeight,
    scrollWidth: document.documentElement.scrollWidth,
    scrollX: scrollX,
    topBar: box(top),
    topPosition: getComputedStyle(top).position,
    groupbar: groupbar && !groupbar.hidden ? box(groupbar) : null,
    groupbarPosition: groupbar ? getComputedStyle(groupbar).position : null,
    headerDisplay: getComputedStyle(header).display,
    headerBox: box(header),
    card: card ? box(card) : null,
    search: search ? box(search) : null,
    view: view ? box(view) : null,
    theme: theme ? box(theme) : null,
    app: app ? box(app) : null,
    h1: document.querySelector("h1") ? box(document.querySelector("h1")) : null,
    themeColor: document.querySelector('meta[name="theme-color"]').getAttribute("content"),
    dataTheme: document.documentElement.getAttribute("data-theme"),
    bodyBg: getComputedStyle(document.body).backgroundColor,
  };
})()`;

const HIT = `(() => {
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden";
  };
  const selectors = [
    ["theme", ".themebtn"],
    ["bar-toggle", ".bar-toggle"],
    ["view-btn", ".view-btn"],
    ["chip", ".chip"],
    ["group-new", "#group-new"],
    ["sect-toggle", ".sect-toggle"],
    ["sect-btn", ".sect-btn"],
    ["card-group", "button.card-group"],
    ["primary", ".primary"],
    ["iconbtn", ".iconbtn"],
    ["app-link", ".app-link"],
  ];
  const rows = [];
  for (const [kind, selector] of selectors) {
    for (const el of [...document.querySelectorAll(selector)].filter(visible)) {
      const before = getComputedStyle(el, "::before");
      const r = el.getBoundingClientRect();
      rows.push({
        kind,
        selector,
        w: Math.round(r.width),
        h: Math.round(r.height),
        hitW: Math.round(parseFloat(before.width) || 0),
        hitH: Math.round(parseFloat(before.height) || 0),
        content: before.content,
      });
    }
  }
  return rows;
})()`;

const CONTRAST = `(() => {
  const lum = (rgb) => {
    const c = rgb.map((v) => {
      const x = v / 255;
      return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const ratio = (a, b) => {
    const [hi, lo] = lum(a) >= lum(b) ? [lum(a), lum(b)] : [lum(b), lum(a)];
    return (hi + 0.05) / (lo + 0.05);
  };
  const parse = (text) => {
    const match = text.match(/rgba?\\(([^)]+)\\)/);
    if (!match) return null;
    const parts = match[1].split(",").map((v) => parseFloat(v));
    return parts.slice(0, 3);
  };
  const out = [];
  for (const selector of [".primary", ".app-link"]) {
    for (const el of document.querySelectorAll(selector)) {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const style = getComputedStyle(el);
      const fg = parse(style.color);
      const stops = [...style.backgroundImage.matchAll(/rgba?\\([^)]+\\)/g)]
        .map((m) => parse(m[0]))
        .filter(Boolean);
      if (!fg || stops.length === 0) {
        out.push({ selector, fg: style.color, stops: [], min: 0, missing: true });
        continue;
      }
      const min = Math.min(...stops.map((stop) => ratio(fg, stop)));
      out.push({ selector, fg: style.color, stops: style.backgroundImage, min });
    }
  }
  return out;
})()`;

const FONTS = `(() => {
  const els = [...document.querySelectorAll("body *")];
  const small = [];
  const sizes = [];
  for (const el of els) {
    const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    if (!own) continue;
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    if (rect.width === 0 || rect.height === 0 || style.visibility === "hidden" || style.display === "none") continue;
    if (el.closest("[hidden]")) continue;
    const size = parseFloat(style.fontSize);
    sizes.push(size);
    if (size < 12) {
      small.push({
        tag: el.tagName.toLowerCase(),
        cls: el.className || "",
        text: el.textContent.trim().slice(0, 40),
        size,
      });
    }
  }
  return { min: sizes.length ? Math.min(...sizes) : null, small };
})()`;

const THUMBS = `(() => {
  const imgs = [...document.querySelectorAll(".shot img")];
  return imgs.map((img, index) => ({
    index,
    loading: img.getAttribute("loading"),
    fetchpriority: img.getAttribute("fetchpriority"),
    width: img.getAttribute("width"),
    height: img.getAttribute("height"),
    naturalWidth: img.naturalWidth,
  }));
})()`;

const COVER = `(() => {
  const edges = (el) => {
    const rect = el.getBoundingClientRect();
    return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
  };
  return [...document.querySelectorAll(".card")]
    .filter((card) => !card.hidden && card.getClientRects().length > 0)
    .map((card) => {
      const shot = card.querySelector("a.shot");
      const img = shot ? shot.querySelector("img") : null;
      if (!shot || !img) return { slug: card.dataset.slug || "", missing: true };
      const shotStyle = getComputedStyle(shot);
      const imgStyle = getComputedStyle(img);
      return {
        slug: card.dataset.slug || "",
        shot: edges(shot),
        img: edges(img),
        fit: imgStyle.objectFit,
        position: imgStyle.objectPosition,
        padding: [
          shotStyle.paddingTop,
          shotStyle.paddingRight,
          shotStyle.paddingBottom,
          shotStyle.paddingLeft,
        ],
      };
    });
})()`;

const META = `(() => {
  const el = document.querySelector(".meta");
  const imgs = [...document.querySelectorAll(".card")].slice(0, 6).map((card) => ({
    text: card.querySelector(".meta") ? card.querySelector(".meta").textContent : "",
    title: card.querySelector(".meta") ? card.querySelector(".meta").title : "",
  }));
  return { first: el ? el.textContent : "", cards: imgs };
})()`;

const ROW = `(() => {
  const b = (selector) => {
    const el = document.querySelector(selector);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
  };
  return {
    search: b("#q"),
    view: b("#view-switch"),
    theme: b("#theme-toggle"),
    app: b(".app-link"),
    top: b(".top"),
    groupbar: b("#groupbar"),
    card: b(".card"),
    h1: b("header h1"),
    groupChips: [...document.querySelectorAll("#group-chips .chip")].map((el) => el.textContent.trim()),
  };
})()`;

// Each card row as the browser laid it out: the title's line count, and the
// top edge of the group picker and the action row. Cards in one grid row share
// a top, so rounding it to whole pixels groups them.
const CARD_ROWS = `(() => {
  const rows = new Map();
  for (const card of document.querySelectorAll(".card")) {
    const rect = card.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    const key = Math.round(rect.top);
    if (!rows.has(key)) rows.set(key, []);
    const title = card.querySelector("h2");
    const pick = card.querySelector(".group-pick");
    const actions = card.querySelector(".actions");
    const pickRect = pick ? pick.getBoundingClientRect() : null;
    const actionsRect = actions ? actions.getBoundingClientRect() : null;
    const titleStyle = title ? getComputedStyle(title) : null;
    const lineHeight = titleStyle ? parseFloat(titleStyle.lineHeight) : 0;
    rows.get(key).push({
      slug: card.dataset.slug || "",
      top: rect.top,
      titleLines: title && lineHeight ? Math.round(title.getBoundingClientRect().height / lineHeight) : 0,
      pickTop: pickRect && pickRect.width > 0 && pickRect.height > 0 ? pickRect.top : null,
      actionsTop: actionsRect && actionsRect.width > 0 && actionsRect.height > 0 ? actionsRect.top : null,
    });
  }
  return [...rows.values()];
})()`;

const ALPHA = `(() => {
  const parseColour = (text) => {
    const match = text && text.match(/rgba?\\(([^)]+)\\)/);
    if (!match) return null;
    const parts = match[1].split(",").map((value) => parseFloat(value));
    return { rgb: parts.slice(0, 3), a: parts.length > 3 ? parts[3] : 1 };
  };
  const style = getComputedStyle(document.querySelector(".top"));
  const stops = [...style.backgroundImage.matchAll(/rgba?\\([^)]+\\)/g)]
    .map((match) => parseColour(match[0]))
    .filter(Boolean);
  return {
    stops: stops.map((stop) => stop.a),
    min: stops.length ? Math.min(...stops.map((stop) => stop.a)) : null,
    field: parseColour(getComputedStyle(document.querySelector("#q")).backgroundColor),
    blur: style.backdropFilter || style.webkitBackdropFilter || "none",
  };
})()`;

const CARDCOUNT = `[...document.querySelectorAll(".card")].filter((card) => !card.hidden && card.getClientRects().length > 0).length`;

const LINKS = `(() => {
  const cards = [...document.querySelectorAll(".card")];
  const first = cards[0];
  if (!first) return { cards: 0 };
  const title = first.querySelector("h2 a.title-link");
  const shot = first.querySelector("a.shot");
  return {
    cards: cards.length,
    tag: title ? title.tagName : null,
    href: title ? title.getAttribute("href") : null,
    shotHref: shot ? shot.getAttribute("href") : null,
    slug: first.dataset.slug,
    h2: first.querySelector("h2") ? first.querySelector("h2").textContent.trim() : "",
    titleText: title ? title.textContent.trim() : "",
    nestedAnchors: first.querySelectorAll("a a").length,
    controls: [...first.querySelectorAll(".rename, .del, button.card-group")].map((el) => ({
      cls: el.className,
      nested: !!el.closest("a"),
    })),
  };
})()`;

const EMPTY = `(() => {
  const el = document.getElementById("empty");
  return {
    present: !!el,
    text: el ? el.textContent : "",
    hidden: el ? el.hidden : null,
    visible: !!(el && !el.hidden && el.getClientRects().length > 0),
    legacy: document.querySelectorAll("#no-boards").length,
    empties: document.querySelectorAll(".empty").length,
    cards: [...document.querySelectorAll(".card")].filter((card) => !card.hidden && card.getClientRects().length > 0).length,
  };
})()`;

const MODAL = `(() => {
  const open = [...document.querySelectorAll(".modal")].filter((modal) => !modal.hidden);
  const behind = [...document.body.children]
    .filter((el) => el.tagName !== "SCRIPT" && !el.classList.contains("modal"))
    .map((el) => ({ id: el.id || el.tagName, inert: !!el.inert }));
  const active = document.activeElement;
  return {
    open: open.map((modal) => modal.id),
    behind,
    active: active ? active.id || active.className || active.tagName : "",
    activeInside: !!(active && active.closest(".modal-card")),
    cardTabIndex: open[0] ? open[0].querySelector(".modal-card").getAttribute("tabindex") : null,
  };
})()`;

const DELDETAIL = `(() => {
  const detail = document.getElementById("del-detail");
  const name = detail.querySelector(".del-name");
  const file = detail.querySelector(".del-file");
  const card = document.querySelector(".card");
  return {
    name: name.textContent,
    file: file.textContent,
    order: [...detail.children].map((el) => el.className),
    nameColour: getComputedStyle(name).color,
    fileColour: getComputedStyle(file).color,
    nameSize: parseFloat(getComputedStyle(name).fontSize),
    title: card ? card.querySelector("h2").textContent.trim() : "",
  };
})()`;

const BANNER = `(() => {
  const el = document.getElementById("server-banner");
  return {
    present: !!el,
    visible: !!(el && !el.hidden && el.getClientRects().length > 0),
    role: el ? el.getAttribute("role") : null,
    text: el ? el.querySelector(".banner-text").textContent : "",
    retry: el ? el.querySelector(".banner-retry").textContent.trim() : "",
    cards: [...document.querySelectorAll(".card")].filter((card) => !card.hidden && card.getClientRects().length > 0).length,
  };
})()`;

const TOAST = `(() => {
  const el = document.getElementById("toast");
  return {
    role: el.getAttribute("role"),
    live: el.getAttribute("aria-live"),
    hidden: el.hidden,
    visible: !el.hidden && el.getClientRects().length > 0,
    text: el.textContent,
  };
})()`;

// ---------------------------------------------------------------------------
// The collapsible bar. Its height lives on #groupwrap (the single-cell grid
// whose row goes 1fr -> 0fr); #groupbar itself keeps its full box inside the
// clipped row, so the wrapper is what has to be sampled.
// ---------------------------------------------------------------------------

const BAR_STATE = `(() => {
  const wrap = document.getElementById("groupwrap");
  const bar = document.getElementById("groupbar");
  const header = document.querySelector("header");
  const card = document.querySelector(".card");
  const toggle = document.getElementById("bar-toggle");
  const round = (value) => Math.round(value * 100) / 100;
  return {
    wrap: Boolean(wrap),
    wrapHeight: wrap ? round(wrap.getBoundingClientRect().height) : null,
    rows: wrap ? getComputedStyle(wrap).gridTemplateRows : null,
    barHidden: bar ? bar.hidden : null,
    barVisibility: bar ? getComputedStyle(bar).visibility : null,
    barOpacity: bar ? Number(getComputedStyle(bar).opacity) : null,
    inert: wrap ? wrap.inert : null,
    dataBar: document.documentElement.getAttribute("data-bar"),
    anim: document.documentElement.getAttribute("data-bar-anim"),
    expanded: toggle ? toggle.getAttribute("aria-expanded") : null,
    toggleHidden: toggle ? toggle.hidden : null,
    stored: (() => {
      try {
        return localStorage.getItem("boards-bar");
      } catch {
        return null;
      }
    })(),
    headerHeight: header ? round(header.getBoundingClientRect().height) : null,
    cardTop: card ? round(card.getBoundingClientRect().top + window.scrollY) : null,
    chips: [...document.querySelectorAll("#groupbar .chip, #groupbar #group-new")].length,
    transitions: document.getAnimations().filter((a) => a.constructor.name === "CSSTransition")
      .length,
  };
})()`;

// The layout the page has to land on when the bar is folded: hide the wrapper
// for one measurement and put it straight back, which is the old display:none
// box without any of the animation.
const BAR_SNAP_REF = `(() => {
  const wrap = document.getElementById("groupwrap");
  const header = document.querySelector("header");
  const card = document.querySelector(".card");
  const round = (value) => Math.round(value * 100) / 100;
  const before = wrap.style.display;
  wrap.style.display = "none";
  const snapped = {
    headerHeight: header ? round(header.getBoundingClientRect().height) : null,
    cardTop: card ? round(card.getBoundingClientRect().top + window.scrollY) : null,
  };
  wrap.style.display = before;
  wrap.getBoundingClientRect();
  return snapped;
})()`;

// 40ms is the cadence the fold is judged at: dense enough to see a 240ms slide
// as several distinct heights, sparse enough to stay cheap.
const BAR_SAMPLE_START = `(() => {
  const wrap = document.getElementById("groupwrap");
  const header = document.querySelector("header");
  const card = document.querySelector(".card");
  const round = (value) => Math.round(value * 100) / 100;
  window.__barFrames = [];
  const started = performance.now();
  window.__barTimer = setInterval(() => {
    window.__barFrames.push({
      t: Math.round(performance.now() - started),
      h: wrap ? round(wrap.getBoundingClientRect().height) : -1,
      hh: header ? round(header.getBoundingClientRect().height) : 0,
      ct: card ? round(card.getBoundingClientRect().top + window.scrollY) : null,
      running: document.getAnimations().filter((a) => a.constructor.name === "CSSTransition")
        .length,
    });
  }, 40);
  return true;
})()`;

const BAR_SAMPLE_STOP = `(() => {
  clearInterval(window.__barTimer);
  return window.__barFrames || [];
})()`;

// Frame-by-frame instead of a timer: a fold that is supposed to be instant has
// to be caught inside a single frame.
const BAR_FRAME_START = `(() => {
  const wrap = document.getElementById("groupwrap");
  const round = (value) => Math.round(value * 100) / 100;
  window.__barFrames = [];
  const started = performance.now();
  const tick = () => {
    window.__barFrames.push({
      t: Math.round(performance.now() - started),
      h: wrap ? round(wrap.getBoundingClientRect().height) : -1,
      running: document.getAnimations().filter((a) => a.constructor.name === "CSSTransition")
        .length,
    });
    if (performance.now() - started < 400) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  return true;
})()`;

// Installed before any page script: the first frame of a page that boots folded
// must already be folded, with no transition running. Frames before the wrapper
// exists say nothing about the bar, so they are not recorded.
const BAR_BOOT_SOURCE = `(() => {
  window.__barBoot = [];
  const tick = () => {
    const wrap = document.getElementById("groupwrap");
    if (wrap) {
      window.__barBoot.push({
        t: Math.round(performance.now()),
        h: Math.round(wrap.getBoundingClientRect().height * 100) / 100,
        bar: document.documentElement.getAttribute("data-bar"),
        anim: document.documentElement.getAttribute("data-bar-anim"),
        running: document.getAnimations().filter((a) => a.constructor.name === "CSSTransition")
          .length,
      });
    }
    if ((window.__barBoot.length < 8) && performance.now() < 4000) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
})()`;

// ---------------------------------------------------------------------------
// Assertions.
// ---------------------------------------------------------------------------

let passed = 0;
const failures = [];
function check(ok, label, detail = "") {
  if (ok) {
    passed += 1;
    console.log(`  ok  ${label}${detail ? ` — ${detail}` : ""}`);
  } else {
    failures.push({ label, detail });
    console.log(`  FAIL ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

async function waitForPage(page, expression, label, tries = 50) {
  for (let i = 0; i < tries; i += 1) {
    if (await page.eval(expression).catch(() => false)) return;
    await sleep(100);
  }
  throw new Error("timed out waiting for " + label);
}

async function waitForNode(predicate, label, tries = 50) {
  for (let i = 0; i < tries; i += 1) {
    if (predicate()) return;
    await sleep(100);
  }
  throw new Error("timed out waiting for " + label);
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

async function checkJunkText(page, label) {
  const found = await page.eval(JUNK_TEXT_SCAN);
  const list = Array.isArray(found) ? found : [];
  check(list.length === 0, `ui: no undefined/null/NaN text with ${label}`, list.length ? JSON.stringify(list.slice(0, 4)) : "");
}

/**
 * The junk-text rule in every surface that paints text: the page as painted,
 * the delete/rename dialogs, the group dialog and the card popover. Then the
 * same rule where the page was built with rooms — the switcher menu and the
 * room dialog — because those two do not exist in a fixture without rooms.
 */
async function measureJunkText(page, base, roomsBase, theme) {
  await openThemed(page, base, theme);
  await waitForPage(page, 'document.querySelectorAll(".card").length > 0', "cards for the junk-text scan");
  await checkJunkText(page, "the catalogue painted");

  for (const [label, opener] of [
    ["the delete dialog open", 'document.querySelector(".card .del").click()'],
    ["the rename dialog open", 'document.querySelector(".card .rename").click()'],
    ["the group dialog open", 'document.getElementById("group-new").click()'],
  ]) {
    await page.eval(opener);
    await sleep(200);
    await checkJunkText(page, label);
    await page.key("Escape");
    await sleep(200);
  }

  await waitForPage(
    page,
    '!!document.querySelector(".card .group-pick") && !document.querySelector(".card .group-pick").hidden',
    "a visible group control",
  );
  await page.eval('document.querySelector(".card .card-group").click()');
  await sleep(220);
  await checkJunkText(page, "a card group popover open");
  await page.key("Escape");
  await sleep(200);

  await openThemed(page, roomsBase, theme);
  await waitForPage(page, '!!document.getElementById("room-btn")', "the room switcher");
  await page.eval('document.getElementById("room-btn").click()');
  await sleep(220);
  await checkJunkText(page, "the room switcher open");
  await page.eval('document.getElementById("room-new").click()');
  await sleep(260);
  await checkJunkText(page, "the room dialog open");
  await page.key("Escape");
  await sleep(200);
}

function approx(a, b, tolerance) {
  return Math.abs(a - b) <= tolerance;
}

// Heights strictly between the two ends of a fold, de-duplicated: one value
// means the bar snapped, three or more means it slid.
function intermediates(frames, from, to, tolerance = 0.5) {
  const low = Math.min(from, to) + tolerance;
  const high = Math.max(from, to) - tolerance;
  const values = frames
    .map((frame) => Math.round(frame.h * 10) / 10)
    .filter((height) => height > low && height < high);
  return [...new Set(values)];
}

// Walks the tab order and says where focus landed each time, so the assertion
// can be "nothing inside the bar" rather than "the bar looked hidden".
async function tabThrough(page, presses) {
  const seen = [];
  for (let i = 0; i < presses; i += 1) {
    await page.key("Tab");
    seen.push(
      await page.eval(`(() => {
        const el = document.activeElement;
        if (!el) return null;
        const label = (el.getAttribute("aria-label") || el.textContent || "").trim();
        return {
          tag: el.tagName,
          id: el.id || "",
          label: label.slice(0, 18),
          inBar: Boolean(el.closest && el.closest("#groupwrap")),
        };
      })()`),
    );
  }
  return seen;
}

async function measureSticky(page, width) {
  const base = await page.eval(MEASURE);
  check(
    base.scrollWidth <= width,
    `no horizontal overflow at ${width}`,
    `scrollWidth ${base.scrollWidth}`,
  );
  if (width <= 640) {
    check(
      base.headerDisplay === "contents",
      "phone: the header box itself is out of the sticky flow",
      `header display ${base.headerDisplay}`,
    );
    check(base.topBar.height <= 300, "sticky bar height <= 300", `${Math.round(base.topBar.height)}px`);
    check(
      base.topPosition === "sticky",
      "phone: title/actions/search bar is sticky",
      base.topPosition,
    );
    check(
      base.groupbar === null || base.groupbarPosition !== "sticky",
      "phone: group chip bar is not pinned",
      base.groupbar ? base.groupbarPosition : "absent",
    );
  } else {
    check(
      base.headerBox.height > 0 && base.headerBox.height <= 300,
      "desktop header <= 300",
      `${Math.round(base.headerBox.height)}px`,
    );
  }

  if (width > 640) return;
  // Scroll far enough that the bar is genuinely stuck: content at y=300 must
  // still belong to a card and the chip bar must have gone underneath.
  await page.scrollTo(600);
  const stuck = await page.eval(MEASURE);
  check(stuck.topBar.top <= 12, "sticky bar stays at the top", `${Math.round(stuck.topBar.top)}px`);
  if (stuck.groupbar) {
    check(
      stuck.groupbar.bottom < stuck.topBar.top,
      "group chip bar scrolled under the page",
      `chips bottom ${Math.round(stuck.groupbar.bottom)} < bar top ${Math.round(stuck.topBar.top)}`,
    );
  }
  const hit = await page.eval(
    `(() => {
      const card = [...document.querySelectorAll(".card")]
        .map((el) => el.getBoundingClientRect())
        .find((r) => r.top < 300 && r.bottom > 320);
      if (!card) return { found: false };
      const el = document.elementFromPoint(card.left + card.width / 2, 300);
      return {
        found: true,
        tag: el ? el.tagName : "none",
        inHeader: !!(el && el.closest("header")),
        inCard: !!(el && el.closest(".card")),
      };
    })()`,
  );
  check(
    hit.found && hit.inCard && !hit.inHeader,
    "content at y=300 is a reachable card, not covered by the bar",
    hit.found ? `hit <${hit.tag}>${hit.inHeader ? " (header)" : ""}` : "no card at 300",
  );
  await page.scrollTo(0);
}

async function measureRows(page, width) {
  const row = await page.eval(ROW);
  if (width <= 520) {
    const sameRow =
      row.view && row.theme && row.app &&
      approx(row.view.top, row.theme.top, 8) &&
      approx(row.view.top, row.app.top, 8);
    check(
      !!sameRow,
      "phone: view switch + theme + new board share one row",
      row.view ? `view ${Math.round(row.view.top)}, theme ${Math.round(row.theme.top)}, app ${Math.round(row.app.top)}` : "missing",
    );
    const contentWidth = row.top.width - 22;
    check(
      !!row.search && row.search.top >= row.view.bottom - 1 && row.search.width >= contentWidth - 2,
      "phone: search is full width on its own row",
      row.search ? `w ${Math.round(row.search.width)} vs ${Math.round(contentWidth)}` : "missing",
    );
    check(
      !!row.theme && row.h1 && row.theme.top >= row.h1.bottom - 1,
      "phone: theme toggle left the title row",
      row.theme && row.h1 ? `theme ${Math.round(row.theme.top)} >= title ${Math.round(row.h1.bottom)}` : "missing",
    );
  } else {
    check(
      !!row.view && !!row.theme && !!row.app && approx(row.view.top, row.theme.top, 8),
      "desktop: controls still share the title row",
    );
  }
  check(
    row.groupChips.length > 0,
    "group chips render from the stub API",
    `${row.groupChips.length} chip(s)`,
  );
}

// The card's title may wrap, but the controls under it must not slide down
// with it: every group picker and every action row in a grid row has to share
// one top edge. The fixture row includes one two-line title, so a layout that
// lets the title push the controls down fails here.
async function measureCardRow(page, width, theme, dir) {
  const tag = `card row ${width} ${theme}`;
  const rows = await page.eval(CARD_ROWS);
  const cards = rows.flat();
  check(cards.length >= 4, `${tag}: cards to measure`, `${cards.length} card(s)`);
  const wrapped = cards.filter((card) => card.titleLines >= 2);
  check(
    wrapped.length > 0,
    `${tag}: a title wraps to 2+ lines`,
    wrapped.map((card) => `${card.slug}:${card.titleLines}`).join(", ") || "no wrapped title",
  );
  for (const [index, row] of rows.entries()) {
    const picks = row.map((card) => card.pickTop);
    const actions = row.map((card) => card.actionsTop);
    check(
      picks.every((top) => top !== null),
      `${tag}: row ${index + 1} has a visible group picker on every card`,
      picks.join(", "),
    );
    check(
      actions.every((top) => top !== null),
      `${tag}: row ${index + 1} has a visible action row on every card`,
      actions.join(", "),
    );
    if (picks.some((top) => top === null) || actions.some((top) => top === null)) continue;
    const pickSpread = Math.max(...picks) - Math.min(...picks);
    const actionSpread = Math.max(...actions) - Math.min(...actions);
    check(
      pickSpread <= 1,
      `${tag}: row ${index + 1} group pickers share one top edge`,
      `${pickSpread.toFixed(1)}px spread (${picks.map((top) => Math.round(top)).join(", ")})`,
    );
    check(
      actionSpread <= 1,
      `${tag}: row ${index + 1} action rows share one top edge`,
      `${actionSpread.toFixed(1)}px spread (${actions.map((top) => Math.round(top)).join(", ")})`,
    );
  }
  return page.shot(`row-${width}-${theme}`, dir);
}

async function measureTargets(page, width) {
  const rows = await page.eval(HIT);
  const kinds = [...new Set(rows.map((row) => row.kind))];
  for (const kind of kinds) {
    const items = rows.filter((row) => row.kind === kind);
    const requireWidth = kind !== "view-btn";
    const minH = Math.min(...items.map((row) => row.hitH));
    const minW = Math.min(...items.map((row) => row.hitW));
    check(
      minH >= (width <= 640 && (kind === "primary" || kind === "iconbtn") ? 44 : 40),
      `${kind}: hit height ${kind === "primary" || kind === "iconbtn" ? "44 (phone)" : "40"}`,
      `${minH}px over ${items.length} control(s)`,
    );
    if (requireWidth) {
      check(minW >= 40, `${kind}: hit width 40`, `${minW}px`);
    }
    check(
      items.every((row) => row.content !== "none"),
      `${kind}: transparent hit layer exists`,
    );
  }

  // A point 3px above the painted box must still resolve to the control, so
  // the hit layer is real rather than a computed-style illusion.
  const hits = await page.eval(
    `(() => {
      const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
      const out = [];
      const all = [...document.querySelectorAll("#theme-toggle, .chip, .app-link, .primary")].filter(visible);
      for (const el of all) {
        const r = el.getBoundingClientRect();
        const x = r.left + r.width / 2;
        const y = r.top - 3;
        if (y < 0 || y > innerHeight - 1 || x < 0 || x > innerWidth - 1) continue;
        const hit = document.elementFromPoint(x, y);
        out.push({ cls: el.className, above: !!hit && (hit === el || el.contains(hit)), tag: hit ? hit.className || hit.tagName : "none" });
      }
      return out;
    })()`,
  );
  check(
    hits.length > 0 && hits.every((hit) => hit.above),
    "hit layer receives taps just outside the painted box",
    `${hits.filter((hit) => hit.above).length}/${hits.length}`,
  );
}

async function measureFonts(page) {
  const fonts = await page.eval(FONTS);
  check(fonts.small.length === 0, "phone: no visible text under 12px", `smallest ${fonts.min}px`);
  if (fonts.small.length) {
    for (const item of fonts.small.slice(0, 6)) {
      console.log(`       ${item.size}px <${item.tag}.${item.cls}> ${item.text}`);
    }
  }
  const meta = await page.eval(
    `(() => { const el = document.querySelector(".meta"); return el ? parseFloat(getComputedStyle(el).fontSize) : null; })()`,
  );
  check(meta >= 13, "phone: card meta is 13px", `${meta}px`);
}

async function measureContrast(page) {
  const rows = await page.eval(CONTRAST);
  check(rows.length > 0, "CTA buttons are on the page", `${rows.length} buttons`);
  for (const row of rows) {
    check(
      !row.missing && row.min >= 4.5,
      `${row.selector} white text >= 4.5:1 at every gradient stop`,
      row.missing ? "no gradient parsed" : `${row.min.toFixed(2)}:1`,
    );
  }
}

async function setGalleryView(page, view) {
  await page.eval(`(() => {
    const button = document.querySelector('.view-btn[data-view="${view}"]');
    if (button) button.click();
  })()`);
  await sleep(160);
  return page.eval('document.body.dataset.view || ""');
}

// The preview is the card's picture, so it must meet the .shot edges instead
// of floating inside them: same box on all four sides (a 1px border is the
// only slack allowed), cover as the fit, and no padding left on the box.
async function measurePreviewCover(page, width, theme) {
  await page.eval(`Promise.all([...document.querySelectorAll(".shot img")].map(
    (img) => (img.decode ? img.decode().catch(() => null) : null)
  ))`);
  const was = await page.eval('document.body.dataset.view || "card"');
  const shots = {};
  for (const view of ["card", "list"]) {
    const tag = `preview cover ${view} @${width} ${theme}`;
    const mode = await setGalleryView(page, view);
    check(mode === view, `${tag}: view switches on`, mode);
    const rows = await page.eval(COVER);
    check(rows.length >= 4, `${tag}: cards to measure`, `${rows.length}`);
    const gaps = [];
    const fits = [];
    const padded = [];
    for (const row of rows) {
      if (row.missing) {
        gaps.push(`${row.slug}: no thumb`);
        continue;
      }
      if (row.fit !== "cover") fits.push(`${row.slug}: ${row.fit}`);
      if (row.padding.some((value) => parseFloat(value) !== 0)) {
        padded.push(`${row.slug}: ${row.padding.join(" ")}`);
      }
      const sides = [
        ["left", row.img.left - row.shot.left],
        ["top", row.img.top - row.shot.top],
        ["right", row.shot.right - row.img.right],
        ["bottom", row.shot.bottom - row.img.bottom],
      ];
      for (const [side, value] of sides) {
        if (Math.abs(value) > 1.01) {
          gaps.push(`${row.slug} ${side} ${Math.round(value * 10) / 10}px`);
        }
      }
    }
    check(
      gaps.length === 0,
      `${tag}: the img fills the .shot box within 1px`,
      gaps.length ? gaps.slice(0, 4).join("; ") : `${rows.length} image(s)`,
    );
    check(
      fits.length === 0,
      `${tag}: computed object-fit is cover`,
      fits.length ? fits.join("; ") : `object-position ${rows[0] ? rows[0].position : "-"}`,
    );
    check(
      padded.length === 0,
      `${tag}: .shot has no padding`,
      padded.length ? padded.join("; ") : "0px on every side",
    );
    shots[view] = await page.shot(`preview-${width}-${theme}-${view}`, COVER_SHOTS);
  }
  // the checks that follow were written for the card grid
  await setGalleryView(page, was === "list" || was === "bento" ? was : "card");
  return shots;
}

async function measureThumbs(page) {
  const thumbs = await page.eval(THUMBS);
  check(thumbs.length >= 4, "thumbnails render", `${thumbs.length} images`);
  const head = thumbs.slice(0, 3);
  const tail = thumbs.slice(3);
  check(
    head.every((img) => img.loading === "eager" && img.fetchpriority === "high"),
    "first 3 thumbs are eager/high priority",
    head.map((img) => img.loading).join(","),
  );
  check(
    tail.every((img) => img.loading === "lazy"),
    "the rest are lazy",
    tail.map((img) => img.loading).join(","),
  );
  check(
    thumbs.every((img) => Number(img.width) > 0 && Number(img.height) > 0),
    "every thumb declares width/height",
    thumbs.map((img) => `${img.width}x${img.height}`).join(" "),
  );
  check(
    thumbs.every((img) => img.naturalWidth > 0 && img.naturalWidth <= 1100),
    "thumbs actually load",
    `max natural ${Math.max(...thumbs.map((img) => img.naturalWidth))}px`,
  );
}

async function measureMeta(page) {
  const meta = await page.eval(META);
  check(
    /\d+ องค์ประกอบ · \d+ (B|KB|MB) · \d+ [ก-ฮ]\./.test(meta.first) &&
      !/elements|×/.test(meta.first),
    "card metadata is Thai and drops W×H",
    meta.first,
  );
  check(
    meta.cards.every((card) => /[ก-ฮ]\./.test(card.title)),
    "meta tooltip carries the Thai date",
    meta.cards[0] ? meta.cards[0].title : "",
  );
}

async function measureThemeColor(page, theme) {
  const state = await page.eval(MEASURE);
  const dark = theme === "dark";
  check(
    state.dataTheme === theme,
    `theme is ${theme}`,
    state.dataTheme,
  );
  check(
    state.themeColor.toLowerCase() === (dark ? "#0b0d16" : "#eef1f8"),
    `theme-color follows ${theme}`,
    state.themeColor,
  );
  if (dark) {
    check(state.bodyBg === "rgb(11, 13, 22)", "dark body is near-black", state.bodyBg);
  }
}

async function measureFrost(page, width) {
  // Only the phone layout floats the bar over cards; the desktop bar sits in
  // the flow above the grid.
  if (width > 640) return;
  const frost = await page.eval(ALPHA);
  check(
    frost.stops.length > 0 && frost.min >= 0.82,
    "phone: the sticky bar is opaque enough to read over a card",
    `min alpha ${frost.min}`,
  );
  check(
    !!frost.field && frost.field.a >= 0.82,
    "phone: the search field has its own fill",
    frost.field ? `alpha ${frost.field.a}` : "no fill",
  );
  check(/blur/.test(frost.blur), "phone: the sticky bar keeps its blur", frost.blur);
}

async function setSearch(page, text) {
  await page.eval(`(() => {
    const input = document.querySelector("#q");
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(input, ${JSON.stringify(text)});
    input.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
}

// one input event per character, so the debounce sees a real typing burst
async function typeSearch(page, text) {
  for (const char of text) {
    await page.eval(`(() => {
      const input = document.querySelector("#q");
      input.value += ${JSON.stringify(char)};
      input.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
  }
}

async function measureLinks(page, base) {
  const links = await page.eval(LINKS);
  check(links.cards > 0, "cards render before the link checks", `${links.cards}`);
  check(
    links.tag === "A" && links.href === "/b/" + links.slug && links.href === links.shotHref,
    "the card title is a link to the board, like the preview",
    `${links.tag} ${links.href}`,
  );
  check(links.h2 === links.titleText, "the whole title sits inside the link", links.h2);
  check(links.nestedAnchors === 0, "no link is nested inside another link");
  check(
    links.controls.every((control) => !control.nested),
    "rename, delete and group controls are outside the link",
    links.controls.map((control) => control.cls).join(" | "),
  );

  // Opening the rename dialog must not navigate.
  await page.eval('document.querySelector(".card .rename").click()');
  await sleep(150);
  const rename = await page.eval(
    '({ path: location.pathname, open: !document.getElementById("rename-modal").hidden })',
  );
  check(rename.open && rename.path === "/", "rename opens its dialog without navigating", rename.path);
  await page.key("Escape");
  await sleep(150);

  // The title has to be a real link, not decoration.
  const target = links.href;
  await page.eval('document.querySelector(".card h2 a.title-link").click()');
  await sleep(400);
  const landed = await page.eval("location.pathname");
  check(landed === target, "clicking the title navigates to the board", landed);
  await page.goto(base);
}

async function measureEmpty(page) {
  const idle = await page.eval(EMPTY);
  check(
    idle.present && idle.empties === 1 && idle.legacy === 0,
    "exactly one empty state exists",
    `${idle.empties} .empty · ${idle.legacy} #no-boards`,
  );
  check(
    idle.hidden && !idle.visible && idle.cards > 0,
    "no empty state while cards are visible",
    `${idle.cards} card(s)`,
  );

  await setSearch(page, "");
  await typeSearch(page, "zzz");
  const typing = await page.eval(CARDCOUNT);
  check(
    typing === idle.cards,
    "a typing burst does not filter between keystrokes",
    `${typing}/${idle.cards} still visible`,
  );
  await sleep(260);
  const settled = await page.eval(CARDCOUNT);
  check(settled === 0, "the filter runs once typing pauses", `${settled} card(s)`);

  const none = await page.eval(EMPTY);
  check(
    none.visible && !none.hidden && none.cards === 0 && /ไม่พบกระดาน/.test(none.text),
    "zero matches: one note explains the search",
    none.text,
  );

  await setSearch(page, "");
  await sleep(260);
  const cleared = await page.eval(EMPTY);
  check(
    cleared.hidden && !cleared.visible && cleared.cards === idle.cards,
    "clearing the search brings every card back",
    `${cleared.cards} card(s)`,
  );
}

async function measureModals(page) {
  const before = await page.eval("location.pathname");
  await page.eval('document.querySelector(".card .del").click()');
  await sleep(180);
  const opened = await page.eval(MODAL);
  const afterDel = await page.eval("location.pathname");
  check(
    before === afterDel,
    "the delete control opens the dialog without leaving the page",
    afterDel,
  );
  const detail = await page.eval(DELDETAIL);
  check(
    opened.open.length === 1 && opened.open[0] === "del-modal",
    "the delete dialog opens alone",
    opened.open.join(",") || "none",
  );
  check(
    opened.behind.every((el) => el.id === "toast" || el.inert),
    "everything behind the dialog is inert",
    opened.behind.map((el) => `${el.id}:${el.inert}`).join(" "),
  );
  check(opened.activeInside, "focus moves into the dialog", opened.active);
  check(opened.cardTabIndex === "-1", "the dialog card can take focus as a fallback", opened.cardTabIndex);
  check(
    detail.name.length > 0 && detail.name === detail.title,
    "the confirmation names the board first",
    detail.name,
  );
  check(detail.file.includes(".excalidraw"), "the file id stays in the confirmation", detail.file.slice(0, 48));
  check(
    detail.order[0].includes("del-name") && detail.order[1].includes("del-file"),
    "the title line comes before the file line",
    detail.order.join(" → "),
  );
  check(
    detail.nameSize >= 12 && detail.fileColour !== detail.nameColour,
    "the file id is muted next to the title",
    `${detail.nameColour} vs ${detail.fileColour}`,
  );

  await page.key("Tab");
  const wrapped = await page.eval("document.activeElement.id || document.activeElement.className");
  check(wrapped === "del-cancel", "Tab from the last control wraps to the first", wrapped);
  await page.key("Tab", { shift: true });
  const back = await page.eval("document.activeElement.id || document.activeElement.className");
  check(back === "del-hold", "Shift+Tab from the first control wraps to the last", back);

  await page.key("Escape");
  await sleep(180);
  const closed = await page.eval(MODAL);
  const focused = await page.eval(
    'document.activeElement ? document.activeElement.className || document.activeElement.id : ""',
  );
  check(closed.open.length === 0, "Escape closes the dialog");
  check(
    closed.behind.every((el) => !el.inert),
    "the page is interactive again",
    closed.behind.map((el) => `${el.id}:${el.inert}`).join(" "),
  );
  check(/del/.test(focused) && !/modal/.test(focused), "focus returns to the button that opened it", focused);

  // The rename form gets the same trap from the shared code.
  await page.eval('document.querySelector(".card .rename").click()');
  await sleep(180);
  const rename = await page.eval(MODAL);
  check(
    rename.open[0] === "rename-modal" &&
      rename.behind.every((el) => el.id === "toast" || el.inert),
    "the rename form takes the same trap",
    rename.open.join(",") || "none",
  );
  await page.key("Escape");
  await sleep(150);
  const renameClosed = await page.eval(MODAL);
  check(
    renameClosed.open.length === 0 && renameClosed.behind.every((el) => !el.inert),
    "Escape closes the rename form",
  );
}

async function measureToast(page, timing) {
  const attrs = await page.eval(TOAST);
  check(
    attrs.role === "status" && attrs.live === "polite",
    "the toast is a polite live region",
    `${attrs.role}/${attrs.live}`,
  );
  check(!attrs.visible, "the toast starts hidden");

  // A group tick PATCHes membership; the stub is told the board is gone, which
  // is exactly the error path that has to stay readable.
  const toastSlug = await page.eval('document.querySelector(".card").dataset.slug');
  const gone = await page.eval(
    `fetch("/api/__probe/missing", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug: ${JSON.stringify(toastSlug)} })
    }).then((response) => response.status)`,
  );
  check(gone === 200, "the toast test can hide a board from the stub", String(gone));
  await page.eval('document.querySelector(".card .card-group").click()');
  await sleep(180);
  const menu = await page.eval('!!document.querySelector(".card .group-menu input[type=radio]")');
  check(menu, "the group menu opens for the toast test");
  if (!menu) return;
  await page.eval('document.querySelector(".card .group-menu input[type=radio]").click()');
  let seen = null;
  for (let i = 0; i < 30 && !seen; i += 1) {
    const state = await page.eval(TOAST);
    if (state.visible) seen = state;
    else await sleep(100);
  }
  check(
    !!seen && /ไม่พบกลุ่ม/.test(seen.text),
    "a failed save shows the 404 error toast",
    seen ? seen.text : "no toast",
  );
  if (!seen || !timing) return;
  const start = Date.now();
  const timeline = [];
  for (let elapsed = 0; elapsed <= 6000; elapsed += 500) {
    await sleep(Math.max(0, start + elapsed - Date.now()));
    const now = await page.eval(TOAST);
    timeline.push(`${Math.round((Date.now() - start) / 100) / 10}s:${now.visible ? "on" : "off"}${now.text ? "/" + now.text.length : ""}`);
  }
  const at3 = timeline.find((entry) => entry.startsWith("3.0s") || entry.startsWith("3s"));
  check(/on/.test(at3 || ""), "the error toast is still up after 3s", at3);
  const at5 = timeline.find((entry) => entry.startsWith("5.0s") || entry.startsWith("5s"));
  check(/off/.test(at5 || ""), "the error toast clears after about 4s", at5);
}

async function measureBanners(page, base, state) {
  state.boards = "fail";
  await page.goto(base);
  const down = await page.eval(BANNER);
  check(
    down.present && down.visible && /เชื่อมต่อเซิร์ฟเวอร์ไม่ได้/.test(down.text),
    "boards API down: a Thai banner explains",
    down.text.slice(0, 44),
  );
  check(down.cards > 0, "boards API down: the built cards stay", `${down.cards} card(s)`);
  check(
    down.role === "alert" && down.retry.length > 0,
    "the banner is an alert with a retry button",
    down.retry,
  );
  state.boards = "ok";
  await page.eval('document.querySelector("#server-banner .banner-retry").click()');
  await sleep(700);
  const back = await page.eval(BANNER);
  check(!back.visible && back.cards === down.cards, "retry clears the banner once the API answers", `${back.cards} card(s)`);

  // An empty answer while the page shows cards is stale, not a wipe.
  state.boards = "empty";
  await page.goto(base);
  const stale = await page.eval(BANNER);
  check(
    stale.visible && /ไม่ได้ส่งรายการกระดาน/.test(stale.text),
    "an empty answer is announced instead of trusted",
    stale.text.slice(0, 44),
  );
  check(
    stale.cards === down.cards,
    "an empty answer does not prune the built cards",
    `${stale.cards} vs ${down.cards}`,
  );
  state.boards = "ok";
  await page.eval('document.querySelector("#server-banner .banner-retry").click()');
  await sleep(700);
  const fixed = await page.eval(BANNER);
  check(!fixed.visible && fixed.cards === stale.cards, "retry restores the full list", `${fixed.cards} card(s)`);

  // One board short is a real deletion: trust it, prune that card, no banner.
  const gone = await page.eval('document.querySelector(".card").dataset.slug');
  state.boards = "one-less";
  await page.goto(base);
  const short = await page.eval(BANNER);
  const slugs = await page.eval('[...document.querySelectorAll(".card")].map((card) => card.dataset.slug)');
  check(!short.visible, "a one-board-short answer is not called stale");
  check(
    !slugs.includes(gone) && short.cards === down.cards - 1,
    "a board deleted elsewhere loses its card, the rest stay",
    `${gone} gone, ${short.cards} left`,
  );
  state.boards = "ok";
  await page.goto(base);
  const restored = await page.eval(BANNER);
  check(!restored.visible, "the next full answer stays quiet");

  state.groups = "fail";
  await page.goto(base);
  const noGroups = await page.eval(BANNER);
  check(noGroups.visible && /กลุ่ม/.test(noGroups.text), "groups API down: the banner says so", noGroups.text.slice(0, 44));
  const chips = await page.eval('document.querySelectorAll("#group-chips .chip[data-group]:not([data-group=all])").length');
  check(chips === 0, "groups API down: no chip is invented", `${chips} chip(s)`);
  state.groups = "ok";
  await page.eval('document.querySelector("#server-banner .banner-retry").click()');
  await sleep(700);
  const groupsBack = await page.eval(
    '({ visible: !document.getElementById("server-banner").hidden, chips: document.querySelectorAll("#group-chips .chip[data-group]:not([data-group=all])").length })',
  );
  check(!groupsBack.visible && groupsBack.chips > 0, "retry brings the group chips back", `${groupsBack.chips} chip(s)`);

  state.boards = "fail";
  await page.goto(base);
  await page.eval('document.querySelector("#server-banner .banner-close").click()');
  await sleep(180);
  const dismissed = await page.eval(BANNER);
  check(!dismissed.visible, "the close button dismisses the banner");
  state.boards = "ok";
  await page.goto(base);
}

async function measureZeroBoards(page, emptyBase, base) {
  await page.goto(emptyBase);
  const empty = await page.eval(EMPTY);
  check(empty.cards === 0, "a zero-board catalogue renders no card", `${empty.cards} card(s)`);
  check(
    empty.present && empty.empties === 1 && empty.legacy === 0,
    "zero boards: still one empty state",
    `${empty.empties} .empty · ${empty.legacy} #no-boards`,
  );
  check(
    empty.visible && /ยังไม่มีกระดาน/.test(empty.text),
    "zero boards: the note says the server has none",
    empty.text,
  );
  const banner = await page.eval(BANNER);
  check(!banner.visible, "zero boards is not an error: no banner", banner.text);
  await page.goto(base);
}

/* ------------------------------------------------- zero groups, real boards */
const FIRST_GROUP_STATE = `(() => {
  const shown = (el) => {
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return rect.width > 0 && rect.height > 0 && style.display !== "none" &&
      style.visibility !== "hidden" && !el.closest("[inert]");
  };
  const bar = document.getElementById("groupbar");
  const wrap = document.getElementById("groupwrap");
  const add = document.getElementById("group-new");
  const toggle = document.getElementById("bar-toggle");
  const rect = add.getBoundingClientRect();
  const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
  return {
    barHidden: bar.hidden,
    barVisible: shown(bar),
    barHeight: Math.round(bar.getBoundingClientRect().height * 100) / 100,
    wrapInert: wrap.inert,
    addVisible: shown(add),
    addHit: !!hit && (hit === add || add.contains(hit)),
    chips: document.querySelectorAll("#group-chips .chip").length,
    toggleHidden: toggle.hidden,
    toggleShown: shown(toggle),
    dataBar: document.documentElement.getAttribute("data-bar"),
    dataBarEmpty: document.documentElement.getAttribute("data-bar-empty"),
    storedBar: (() => { try { return localStorage.getItem("boards-bar"); } catch (error) { return null; } })(),
    text: bar.textContent.trim(),
  };
})()`;

const FIRST_GROUP_CREATED = `(() => {
  const chips = [...document.querySelectorAll("#group-chips .chip")];
  const group = chips.find((chip) => chip.dataset.group && chip.dataset.group !== "all");
  const toggle = document.getElementById("bar-toggle");
  return {
    chipCount: chips.length,
    groupId: group ? group.dataset.group : "",
    groupText: group ? group.textContent.trim() : "",
    sections: [...document.querySelectorAll(".board-section")].map((section) => section.dataset.group),
    toggleHidden: toggle.hidden,
    toggleShown: !toggle.hidden && toggle.getClientRects().length > 0,
    dataBarEmpty: document.documentElement.getAttribute("data-bar-empty"),
    barHidden: document.getElementById("groupbar").hidden,
    chipRowHidden: document.getElementById("group-chips").hidden,
    toast: document.getElementById("toast").textContent,
    noReload: window.__probeNoReload === 1,
    storedBar: (() => { try { return localStorage.getItem("boards-bar"); } catch (error) { return null; } })(),
  };
})()`;

const ZERO_PICK = `(() => {
  const card = document.querySelector(".card");
  const pick = card && card.querySelector(".group-pick");
  const trigger = card && card.querySelector("button.card-group");
  const menu = card && card.querySelector(".group-menu");
  const add = menu && menu.querySelector(".group-create");
  const box = add ? add.getBoundingClientRect() : null;
  const hit = box ? document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) : null;
  return {
    slug: card ? card.dataset.slug : "",
    title: card ? card.querySelector("h2").textContent.trim() : "",
    pickVisible: !!pick && !pick.hidden && pick.getClientRects().length > 0,
    triggerText: trigger ? trigger.textContent.trim() : "",
    menuOpen: !!menu && !menu.hidden,
    createText: add ? add.textContent.trim() : "",
    createVisible: !!add && add.getClientRects().length > 0,
    createHit: !!hit && (hit === add || add.contains(hit)),
    checkboxes: menu ? menu.querySelectorAll('input[type="checkbox"]').length : 0,
    clearButtons: menu ? menu.querySelectorAll(".group-clear").length : 0,
    noReload: window.__probeNoReload === 1,
  };
})()`;

const GROUP_DIALOG = `(() => {
  const modal = document.getElementById("group-modal");
  return {
    open: !modal.hidden,
    title: document.getElementById("group-modal-title").textContent,
    sub: document.getElementById("group-modal-sub").textContent,
    focused: document.activeElement === document.getElementById("group-name"),
  };
})()`;

async function measureFirstGroup(page, zeroBase, zero, width, theme, folded) {
  await mkdir(FIRST_SHOTS, { recursive: true });
  const tag = `${width}px ${theme}${folded ? " · folded" : ""}`;
  const name = `กลุ่มแรก ${width} ${theme}${folded ? " พับ" : ""}`;
  const phone = width <= 520;
  const shot = (suffix) =>
    page.shot(`firstgroup-${width}-${theme}${folded ? "-folded" : ""}-${suffix}`, FIRST_SHOTS);

  // the zero fixture has its own origin, so the first navigation also gives
  // localStorage somewhere to live
  await page.viewport(width, phone ? 852 : 900, phone);
  await page.goto(zeroBase);
  await page.eval(
    `localStorage.setItem("boards-theme", ${JSON.stringify(theme)});` +
      (folded
        ? ' localStorage.setItem("boards-bar", "folded");'
        : ' localStorage.removeItem("boards-bar");'),
  );
  await page.emulateMedia("light");
  zero.groupList.splice(0);
  zero.groupSeq = 0;
  zero.membership.clear();
  zero.patches.splice(0);
  zero.lastGroup = null;
  await page.goto(zeroBase);
  await waitForPage(
    page,
    'document.getElementById("groupbar").hidden === false && document.getElementById("group-new").getClientRects().length > 0',
    "the empty group bar",
  );
  await sleep(360); // let a saved fold finish being overridden
  const before = await page.eval(FIRST_GROUP_STATE);
  await shot("empty");
  check(
    before.barVisible && before.addVisible && !before.barHidden,
    `${tag}: zero groups still shows the "+ กลุ่มใหม่" chip`,
    before.text,
  );
  check(before.addHit, `${tag}: the create chip is the top element at its centre`);
  check(
    before.chips === 0 && before.chipRowHidden !== false,
    `${tag}: no "ทั้งหมด" chip when there is nothing to filter`,
    `${before.chips} chip(s)`,
  );
  check(
    before.toggleHidden && !before.toggleShown,
    `${tag}: the fold toggle stays hidden with zero groups`,
  );
  check(!before.wrapInert, `${tag}: the empty bar is not inert`);
  check(
    before.dataBarEmpty === "1" && before.barHeight > 20,
    `${tag}: a saved fold cannot hide the only create button`,
    `data-bar=${before.dataBar} · ${before.barHeight}px`,
  );
  if (folded) {
    check(
      before.storedBar === "folded",
      `${tag}: the saved fold preference is kept, not rewritten`,
      String(before.storedBar),
    );
  }

  await page.eval("window.__probeNoReload = 1");
  await page.eval('document.getElementById("group-new").click()');
  await sleep(180);
  const dialog = await page.eval(GROUP_DIALOG);
  check(
    dialog.open && /กลุ่มใหม่/.test(dialog.title),
    `${tag}: clicking the chip opens the create dialog`,
    dialog.title,
  );
  await page.eval(
    `(() => { const input = document.getElementById("group-name"); input.value = ${JSON.stringify(name)}; })()`,
  );
  await page.eval('document.getElementById("group-save").click()');
  await waitForNode(() => zero.groupList.length === 1, "the bar-flow POST /api/groups");
  await waitForPage(
    page,
    'document.querySelectorAll("#group-chips .chip[data-group]:not([data-group=all])").length === 1',
    "the first group chip",
  );
  await sleep(320);
  const created = await page.eval(FIRST_GROUP_CREATED);
  const groupId = zero.groupList[0].id;
  check(
    zero.lastGroup && zero.lastGroup.name === name && created.groupId === groupId,
    `${tag}: saving a name creates the group through the API`,
    `${groupId} · ${created.groupText}`,
  );
  check(
    created.groupText.includes(name),
    `${tag}: the new chip appears without a reload`,
    created.groupText,
  );
  check(
    !created.toggleHidden && created.toggleShown && !created.barHidden && !created.chipRowHidden,
    `${tag}: chips and the fold toggle appear with the first group`,
  );
  check(created.dataBarEmpty === null, `${tag}: the empty-bar override is gone`);
  check(
    created.sections.includes(groupId) && created.sections.includes("__none__"),
    `${tag}: sections replace the flat grid`,
    created.sections.join(", "),
  );
  check(created.noReload, `${tag}: the first group was created in place, no navigation`);
  check(
    created.storedBar === (folded ? "folded" : null),
    `${tag}: creating the first group does not rewrite the fold preference`,
    String(created.storedBar),
  );
  await shot("created");

  // ------------------------------------------------- from a board's popover
  zero.groupList.splice(0);
  zero.groupSeq = 0;
  zero.membership.clear();
  zero.patches.splice(0);
  zero.lastGroup = null;
  await page.goto(zeroBase);
  await waitForPage(
    page,
    'document.getElementById("groupbar").hidden === false && !!document.querySelector(".card .group-pick") && !document.querySelector(".card .group-pick").hidden',
    "zero groups again",
  );
  await page.eval('window.__probeNoReload = 1');
  await page.eval('document.querySelector(".card .group-pick").scrollIntoView({ block: "center" })');
  await sleep(160);
  const pickBefore = await page.eval(ZERO_PICK);
  check(
    pickBefore.pickVisible && /ไม่มีกลุ่ม/.test(pickBefore.triggerText),
    `${tag}: a board still offers its group control`,
    pickBefore.triggerText,
  );
  await page.eval('document.querySelector(".card button.card-group").click()');
  await sleep(180);
  const menu = await page.eval(ZERO_PICK);
  check(
    menu.menuOpen && menu.createVisible && menu.createText === "+ กลุ่มใหม่",
    `${tag}: the empty popover offers "+ กลุ่มใหม่"`,
    menu.createText,
  );
  check(
    menu.checkboxes === 0 && menu.clearButtons === 0,
    `${tag}: the empty popover has no checklist and no clear action`,
  );
  check(menu.createHit, `${tag}: the popover create action is the top element at its centre`);
  await shot("popover");
  await page.eval('document.querySelector(".card .group-create").click()');
  await sleep(180);
  const assignDialog = await page.eval(GROUP_DIALOG);
  check(
    assignDialog.open && assignDialog.sub.includes(pickBefore.title),
    `${tag}: the popover action opens the same dialog, naming the board`,
    assignDialog.sub,
  );
  await page.eval(
    `(() => { const input = document.getElementById("group-name"); input.value = ${JSON.stringify(name)}; })()`,
  );
  await page.eval('document.getElementById("group-save").click()');
  await waitForNode(() => zero.groupList.length === 1, "the card-flow POST /api/groups");
  const createdId = zero.groupList[0].id;
  const cardSelector = `.board-section[data-group="${createdId}"] .card[data-slug="${pickBefore.slug}"]`;
  // assigning the new กลุ่ม closes the popover by design: the board is filed and
  // the card says so, so the landing is a card in the section with a closed menu
  await waitForPage(
    page,
    `(() => {
      const card = document.querySelector(${JSON.stringify(cardSelector)});
      const menu = card && card.querySelector(".group-menu");
      return !!card && !!menu && menu.hidden;
    })()`,
    "the board filed into the new section",
  );
  await waitForNode(() => zero.patches.length === 1, "the membership PATCH");
  await sleep(240);
  const assigned = await page.eval(`(() => {
    const card = document.querySelector(${JSON.stringify(cardSelector)});
    const pick = card && card.querySelector(".group-pick");
    const menu = card && card.querySelector(".group-menu");
    return {
      inSection: !!card,
      label: pick ? pick.querySelector(".lbl").textContent : "",
      menuOpen: !!menu && !menu.hidden,
      checked: menu
        ? [...menu.querySelectorAll("input[type=radio]")].filter((box) => box.checked).map((box) => box.value)
        : [],
      noReload: window.__probeNoReload === 1,
      toggleShown: !document.getElementById("bar-toggle").hidden,
      sections: [...document.querySelectorAll(".board-section")].map((section) => section.dataset.group),
      toast: document.getElementById("toast").textContent,
    };
  })()`);
  check(
    zero.patches[0] && zero.patches[0].slug === pickBefore.slug &&
      zero.patches[0].groupIds.length === 1 && zero.patches[0].groupIds[0] === createdId,
    `${tag}: the board joins the new group with one PATCH`,
    JSON.stringify(zero.patches[0] || null),
  );
  check(
    assigned.inSection && assigned.label === name && assigned.checked.includes(createdId),
    `${tag}: assigning works — the card sits under the new group, ticked`,
    `${assigned.label} · [${assigned.checked.join(", ")}]`,
  );
  check(!assigned.menuOpen, `${tag}: the popover closes once the new กลุ่ม holds the board`);
  check(
    assigned.sections.includes(createdId) && assigned.sections.includes("__none__") &&
      assigned.toggleShown,
    `${tag}: the normal sections and toggle are in place after assigning`,
  );
  check(
    assigned.noReload && /สร้างกลุ่ม/.test(assigned.toast),
    `${tag}: the popover path never reloads and confirms the creation`,
    assigned.toast,
  );
  await page.eval('document.querySelector(".card .group-pick").scrollIntoView({ block: "center" })');
  await sleep(160);
  await shot("assigned");
}

// ---------------------------------------------------------------------------
// The fold itself: sampled heights while it runs, the resting layout at both
// ends, the tab order on both sides, a page that boots folded, a reduced-motion
// user, and clicks that interrupt each other.
// ---------------------------------------------------------------------------

const FOLD_WALK = 12;

async function measureBarFold(page, base, width, theme) {
  const at = `${width} ${theme}`;
  const phone = width <= 640;
  await page.viewport(width, phone ? 852 : 900, phone);
  await page.emulateMedia(theme);
  await page.eval('localStorage.setItem("boards-bar", "open")');
  await page.goto(base);
  const visibility = await page.activate();
  check(
    visibility === "visible",
    `${at}: the page is visible, so the animation clock runs`,
    `document.visibilityState=${visibility}`,
  );
  await page.scrollTo(0);

  const open = await page.eval(BAR_STATE);
  check(
    open.wrap && open.chips > 0 && open.expanded === "true" && open.barHidden === false,
    `${at}: the bar starts open with its chips`,
    `wrap=${open.wrap} chips=${open.chips} aria-expanded=${open.expanded} groupbar.hidden=${open.barHidden}`,
  );
  check(
    open.anim === "1" && open.transitions === 0,
    `${at}: the fold transition is armed and idle after the first paint`,
    `data-bar-anim=${open.anim} running=${open.transitions}`,
  );
  check(open.wrapHeight > 20, `${at}: the open bar has a height to lose`, `${open.wrapHeight}px`);

  // where the page has to land once the bar is out of the flow
  const snapped = await page.eval(BAR_SNAP_REF);
  check(
    snapped.cardTop !== null && snapped.cardTop < open.cardTop - 5,
    `${at}: the open bar takes layout space`,
    `card top ${open.cardTop}px open, ${snapped.cardTop}px without the bar`,
  );

  await page.eval(BAR_SAMPLE_START);
  await page.eval('document.getElementById("bar-toggle").click()');
  await sleep(520);
  const foldFrames = await page.eval(BAR_SAMPLE_STOP);
  const foldMid = intermediates(foldFrames, open.wrapHeight, 0);
  check(
    foldMid.length >= 3,
    `${at}: folding slides through intermediate heights`,
    `${foldMid.length} distinct: ${foldMid.join(", ")}px`,
  );
  check(
    foldFrames.length >= 8,
    `${at}: the fold stayed long enough to be sampled`,
    `${foldFrames.length} samples, last at ${foldFrames[foldFrames.length - 1]?.t ?? 0}ms`,
  );

  const folded = await page.eval(BAR_STATE);
  check(
    approx(folded.wrapHeight, 0, 1) && approx(folded.cardTop, snapped.cardTop, 1),
    `${at}: the folded page lands exactly on the bar-less layout`,
    `bar ${folded.wrapHeight}px, card top ${folded.cardTop}px (expected ${snapped.cardTop}px)`,
  );
  check(
    phone || approx(folded.headerHeight, snapped.headerHeight, 1),
    `${at}: the header ends at its folded height`,
    `${folded.headerHeight}px (expected ${snapped.headerHeight}px)`,
  );
  check(
    folded.expanded === "false" && folded.stored === "folded" && folded.dataBar === "folded",
    `${at}: aria-expanded and the saved choice follow the fold`,
    `aria-expanded=${folded.expanded} boards-bar=${folded.stored} data-bar=${folded.dataBar}`,
  );
  check(
    folded.inert === true && folded.barVisibility === "hidden" && folded.barHidden === false,
    `${at}: a folded bar keeps its DOM but leaves the a11y tree`,
    `inert=${folded.inert} visibility=${folded.barVisibility} groupbar.hidden=${folded.barHidden}`,
  );
  check(
    folded.transitions === 0 && folded.barOpacity === 0,
    `${at}: nothing is left running after the fold`,
    `running=${folded.transitions} opacity=${folded.barOpacity}`,
  );

  await page.eval('document.getElementById("bar-toggle").focus()');
  const foldedWalk = await tabThrough(page, FOLD_WALK);
  const foldedInBar = foldedWalk.filter((step) => step && step.inBar);
  check(
    foldedInBar.length === 0,
    `${at}: no chip is a Tab stop while the bar is folded`,
    foldedWalk
      .slice(0, 8)
      .map((step) => (step ? step.id || step.tag : "null"))
      .join(" → "),
  );

  await page.eval(BAR_SAMPLE_START);
  await page.eval('document.getElementById("bar-toggle").click()');
  await sleep(520);
  const openFrames = await page.eval(BAR_SAMPLE_STOP);
  const openMid = intermediates(openFrames, folded.wrapHeight, open.wrapHeight);
  check(
    openMid.length >= 3,
    `${at}: unfolding slides through intermediate heights`,
    `${openMid.length} distinct: ${openMid.join(", ")}px`,
  );
  const reopened = await page.eval(BAR_STATE);
  check(
    approx(reopened.wrapHeight, open.wrapHeight, 1) && reopened.expanded === "true",
    `${at}: unfolding returns to the exact open height`,
    `${reopened.wrapHeight}px (expected ${open.wrapHeight}px), aria-expanded=${reopened.expanded}`,
  );
  check(
    reopened.transitions === 0 && reopened.inert === false && reopened.barVisibility === "visible",
    `${at}: the open bar is interactive again`,
    `running=${reopened.transitions} inert=${reopened.inert} visibility=${reopened.barVisibility}`,
  );
  await page.eval('document.getElementById("bar-toggle").focus()');
  const openWalk = await tabThrough(page, FOLD_WALK);
  const openInBar = openWalk.filter((step) => step && step.inBar);
  check(
    openInBar.length >= 3,
    `${at}: the open chips are Tab stops again`,
    `${openInBar.length}/${FOLD_WALK} presses: ${openInBar.map((step) => step.id || step.label).join(", ")}`,
  );

  // two clicks 50ms apart have to end on a whole bar, not half of one
  await page.eval('document.getElementById("bar-toggle").click()');
  await sleep(50);
  await page.eval('document.getElementById("bar-toggle").click()');
  await sleep(600);
  const doubleState = await page.eval(BAR_STATE);
  check(
    doubleState.expanded === "true" &&
      approx(doubleState.wrapHeight, open.wrapHeight, 1) &&
      doubleState.transitions === 0,
    `${at}: two clicks 50ms apart end unfolded at full height`,
    `aria-expanded=${doubleState.expanded} bar ${doubleState.wrapHeight}px running=${doubleState.transitions}`,
  );
  // and a fold that interrupts an unfold still has to settle shut
  await page.eval('document.getElementById("bar-toggle").click()');
  await sleep(120);
  await page.eval('document.getElementById("bar-toggle").click()');
  await sleep(40);
  await page.eval('document.getElementById("bar-toggle").click()');
  await sleep(600);
  const interrupted = await page.eval(BAR_STATE);
  check(
    interrupted.expanded === "false" &&
      approx(interrupted.wrapHeight, 0, 1) &&
      interrupted.transitions === 0,
    `${at}: a fold that interrupts an unfold still settles shut`,
    `aria-expanded=${interrupted.expanded} bar ${interrupted.wrapHeight}px running=${interrupted.transitions}`,
  );

  // a page that boots folded must be folded on its first frame
  const initId = await page.addInitScript(BAR_BOOT_SOURCE);
  await page.eval('localStorage.setItem("boards-bar", "folded")');
  await page.goto(base);
  const boot = await page.eval("window.__barBoot || []");
  await page.removeInitScript(initId);
  const first = boot[0] || null;
  check(
    Boolean(first) && approx(first.h, 0, 0.5) && first.running === 0 && first.bar === "folded",
    `${at}: a page that boots folded is folded on the first frame`,
    first
      ? `frame 1 at ${first.t}ms: ${first.h}px, data-bar=${first.bar}, transitions=${first.running}`
      : "no first frame recorded",
  );
  const bootState = await page.eval(BAR_STATE);
  check(
    approx(bootState.wrapHeight, 0, 1) &&
      bootState.expanded === "false" &&
      bootState.barVisibility === "hidden",
    `${at}: the folded boot stays folded`,
    `bar ${bootState.wrapHeight}px, aria-expanded=${bootState.expanded}, visibility=${bootState.barVisibility}`,
  );

  // reduced motion: the same fold, without a single in-between frame
  await page.eval('localStorage.setItem("boards-bar", "open")');
  await page.emulateMedia(theme, [{ name: "prefers-reduced-motion", value: "reduce" }]);
  await page.goto(base);
  const calmOpen = await page.eval(BAR_STATE);
  await page.eval(BAR_FRAME_START);
  await page.eval('document.getElementById("bar-toggle").click()');
  await sleep(400);
  const calmFrames = await page.eval(BAR_SAMPLE_STOP);
  const calmBefore = calmFrames.filter((frame) => frame.h > 0.5);
  const calmAfter = calmFrames.filter((frame) => frame.h <= 0.5);
  check(
    calmBefore.length <= 1 &&
      calmAfter.length >= 2 &&
      calmFrames.every((frame) => frame.running === 0),
    `${at}: reduced motion folds in a single frame`,
    `${calmFrames.length} frames: ${calmBefore.length} open, ${calmAfter.length} shut, heights ${calmFrames
      .slice(0, 6)
      .map((frame) => Math.round(frame.h))
      .join(", ")}`,
  );
  const calmState = await page.eval(BAR_STATE);
  check(
    approx(calmState.wrapHeight, 0, 1) && calmState.expanded === "false",
    `${at}: reduced motion still folds all the way`,
    `bar ${calmState.wrapHeight}px, aria-expanded=${calmState.expanded}`,
  );

  // back to a normal motion preference, and stills taken mid-slide
  await page.emulateMedia(theme);
  await page.eval('localStorage.setItem("boards-bar", "open")');
  await page.goto(base);
  await mkdir(FOLD_SHOTS, { recursive: true });
  await page.eval('document.getElementById("bar-toggle").click()');
  await sleep(70);
  const foldShot = await page.shot(`fold-mid-${width}-${theme}`, FOLD_SHOTS);
  await sleep(400);
  await page.eval('document.getElementById("bar-toggle").click()');
  await sleep(70);
  const openShot = await page.shot(`unfold-mid-${width}-${theme}`, FOLD_SHOTS);
  await sleep(400);
  const settled = await page.eval(BAR_STATE);
  check(
    approx(settled.wrapHeight, open.wrapHeight, 1),
    `${at}: the page is left open for the next measurement`,
    `${settled.wrapHeight}px, stills ${path.basename(foldShot)} + ${path.basename(openShot)}`,
  );

  return {
    at,
    openHeight: open.wrapHeight,
    foldedHeight: folded.wrapHeight,
    fold: foldMid,
    unfold: openMid,
    shots: [foldShot, openShot],
  };
}

// ---------------------------------------------------------------------------
// Bento layout: one throwaway catalogue per board count and weight mix, so the
// grid is measured on every count the catalogue can actually show.
// ---------------------------------------------------------------------------

const BENTO_COUNTS = [1, 2, 3, 5, 6, 7, 12];
const BENTO_VIEWPORTS = [
  { width: 1920, height: 1080, name: "1920x1080", desktop: true },
  { width: 1400, height: 900, name: "1400x900", desktop: true },
  { width: 1180, height: 800, name: "1180x800", desktop: true },
  { width: 1000, height: 900, name: "1000x900", desktop: true },
  { width: 900, height: 900, name: "900x900", desktop: true },
  { width: 393, height: 852, name: "393x852", desktop: false },
];

// [elements, canvas width, canvas height], one entry per board, cycling. The
// sizes cover every shape the weights know: small, wide, tall and large.
const BENTO_SHAPES = [
  [2, 800, 600],
  [9, 1600, 700],
  [26, 1200, 620],
  [12, 500, 900],
  [58, 980, 540],
  [77, 1600, 1000],
  [3, 860, 680],
  [19, 700, 420],
  [44, 1000, 900],
  [63, 1300, 700],
  [5, 1200, 1000],
  [91, 1500, 1100],
];

const BENTO_MIXES = [
  {
    key: "large",
    label: "all-large",
    // one group, so one grid: every row of it was short before the fix
    sections: 1,
    shape: (index) => [70 + index, 1600, 1000],
  },
  {
    key: "mixed",
    label: "mixed",
    // two groups, so two grids that have to fill the page independently
    sections: 2,
    shape: (index) => BENTO_SHAPES[index % BENTO_SHAPES.length],
  },
];

function bentoScene(count, width, height) {
  const columns = Math.max(1, Math.round(Math.sqrt((count * width) / Math.max(1, height))));
  const rows = Math.ceil(count / columns);
  const cellWidth = width / columns;
  const cellHeight = height / rows;
  const elements = [];
  for (let index = 0; index < count; index += 1) {
    const x = (index % columns) * cellWidth;
    const y = Math.floor(index / columns) * cellHeight;
    elements.push(
      rect(
        `r${index}`,
        Math.round(x + 6),
        Math.round(y + 6),
        Math.max(8, Math.round(cellWidth - 12)),
        Math.max(8, Math.round(cellHeight - 12)),
      ),
    );
  }
  return {
    type: "excalidraw",
    version: 2,
    source: "scripts/probe-gallery-design.mjs",
    elements,
    appState: { viewBackgroundColor: "#ffffff" },
    files: {},
  };
}

async function seedBento(dataDir, mix, count) {
  await mkdir(dataDir, { recursive: true });
  const groups = GROUPS.slice(0, mix.sections);
  await writeFile(
    path.join(dataDir, ".groups.json"),
    JSON.stringify({ version: 1, groups }, null, 2),
  );
  const now = Date.now();
  for (let index = 0; index < count; index += 1) {
    const [elements, width, height] = mix.shape(index);
    const id = `bento-${mix.key}-${count}-${String(index).padStart(2, "0")}`;
    const dir = path.join(dataDir, id);
    await mkdir(dir, { recursive: true });
    const scenePath = path.join(dir, "scene.excalidraw");
    await writeFile(scenePath, JSON.stringify(bentoScene(elements, width, height)));
    const group = groups.length ? groups[index % groups.length] : null;
    await writeFile(
      path.join(dir, "meta.json"),
      JSON.stringify({
        title: `กระดาน ${index + 1}`,
        subtitle: "",
        tags: ["bento"],
        groupId: group ? group.id : null,
      }),
    );
    const stamp = new Date(now - index * 3600000);
    await utimes(scenePath, stamp, stamp).catch(() => {});
  }
}

// Page side: every visible card, grouped into the row it sits on. A row is
// "full" when its last card's right edge is the grid's right edge and no gap
// inside it is wider than a column gap.
const BENTO_MEASURE = `(() => {
  const round = (value) => Math.round(value * 100) / 100;
  const boards = document.getElementById("boards");
  const grids = boards ? [...boards.querySelectorAll(".grid")] : [];
  return {
    view: document.body.dataset.view || "",
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
    sections: grids.map((grid) => {
      const style = getComputedStyle(grid);
      const rect = grid.getBoundingClientRect();
      const padLeft = parseFloat(style.paddingLeft) || 0;
      const padRight = parseFloat(style.paddingRight) || 0;
      const gap = parseFloat(style.columnGap) || 0;
      const start = rect.left + padLeft;
      const end = rect.right - padRight;
      const cards = [...grid.querySelectorAll(".card")].filter(
        (card) => !card.hidden && card.getClientRects().length > 0,
      );
      const rows = new Map();
      for (const card of cards) {
        const box = card.getBoundingClientRect();
        const key = Math.round(box.top);
        if (!rows.has(key)) rows.set(key, []);
        rows.get(key).push({
          left: box.left,
          right: box.right,
          width: box.width,
          height: box.height,
          tile: card.dataset.tile || "",
          fit: card.dataset.fit || "",
          span: Number((card.style.gridRow || "").replace(/[^0-9]/g, "")) || 1,
        });
      }
      const bands = [...rows.entries()]
        .sort((a, b) => a[0] - b[0])
        .map((entry) => {
          const list = entry[1].slice().sort((a, b) => a.left - b.left);
          let holes = 0;
          for (let i = 1; i < list.length; i += 1) {
            if (list[i].left - list[i - 1].right > gap + 1) holes += 1;
          }
          return {
            top: round(entry[0] - rect.top),
            tiles: list.length,
            from: round(list[0].left - start),
            to: round(list[list.length - 1].right - start),
            holes,
            widest: round(Math.max(...list.map((card) => card.width))),
            narrowest: round(Math.min(...list.map((card) => card.width))),
            flattest: round(
              Math.max(...list.map((card) => card.width / Math.max(1, card.height))),
            ),
            height: round(Math.max(...list.map((card) => card.height))),
            rows: Math.max(...list.map((card) => card.span)),
          };
        });
      return {
        id: grid.id || "",
        width: round(end - start),
        tracks: style.gridTemplateColumns.split(" ").filter((part) => part.slice(-2) === "px")
          .length,
        gap,
        rowHeight: round(parseFloat(style.gridAutoRows) || 0),
        tiles: cards.length,
        widths: [
          ...new Set(cards.map((card) => Math.round(card.getBoundingClientRect().width))),
        ],
        // Tiles narrow enough that the buttons have to leave the title alone.
        // The numbers say whether the title really got the whole width of the
        // tile, or whether the buttons still sit beside it and squeeze it.
        narrow: cards
          .map((card) => {
            const box = card.getBoundingClientRect();
            if (box.width >= 300) return null;
            const body = card.querySelector(".body");
            const title = card.querySelector("h2");
            const actions = card.querySelector(".actions");
            const bodyStyle = body ? getComputedStyle(body) : null;
            const titleStyle = title ? getComputedStyle(title) : null;
            const padX = bodyStyle
              ? (parseFloat(bodyStyle.paddingLeft) || 0) +
                (parseFloat(bodyStyle.paddingRight) || 0)
              : 0;
            const titleBox = title ? title.getBoundingClientRect() : null;
            const actionBox = actions ? actions.getBoundingClientRect() : null;
            return {
              top: round(box.top - rect.top),
              width: round(box.width),
              fit: card.dataset.fit || "",
              room: body ? round(body.clientWidth - padX) : 0,
              titleWidth: titleBox ? round(titleBox.width) : 0,
              titleScroll: title ? title.scrollHeight : 0,
              lineHeight: titleStyle ? round(parseFloat(titleStyle.lineHeight) || 0) : 0,
              gapToActions:
                actionBox && titleBox ? round(actionBox.top - titleBox.bottom) : -1,
            };
          })
          .filter(Boolean),
        bands,
      };
    }),
  };
})()`;

async function setBentoView(page) {
  await page.eval(`(() => {
    const button = document.querySelector('.view-btn[data-view="bento"]');
    if (button) button.click();
  })()`);
  await sleep(120);
  // A resize runs the packer again, which is also what a rotated phone does.
  await page.eval("window.dispatchEvent(new Event('resize'))");
  await sleep(220);
  return page.eval('document.body.dataset.view || ""');
}

async function measureBento(page, fixture, viewport) {
  const layout = await page.eval(BENTO_MEASURE);
  const tag = `bento ${fixture.count} ${fixture.mix.label} @${viewport.name}`;
  const sections = layout.sections;
  const visible = sections.reduce((total, section) => total + section.tiles, 0);
  const short = [];
  let bands = 0;
  for (const section of sections) {
    for (const band of section.bands) {
      bands += 1;
      if (band.to < section.width - 2) {
        short.push(`row at ${band.top} stops ${Math.round(section.width - band.to)}px short`);
      }
      if (band.from > 1) short.push(`row at ${band.top} starts ${Math.round(band.from)}px in`);
      if (band.holes > 0) short.push(`${band.holes} gap(s) in row at ${band.top}`);
    }
  }
  const detail = [
    `${sections.length} section(s)`,
    `${bands} row(s)`,
    `${visible}/${fixture.count} tile(s)`,
    ...(layout.view === "bento" ? [] : [`view ${layout.view}`]),
    ...short.slice(0, 3),
  ].join(", ");
  check(
    layout.view === "bento" && bands > 0 && visible === fixture.count && short.length === 0,
    `${tag}: every row fills the grid width`,
    detail,
  );
  check(
    layout.scrollWidth === layout.innerWidth,
    `${tag}: no sideways scroll`,
    `scrollWidth ${layout.scrollWidth} vs ${layout.innerWidth}`,
  );
  if (!viewport.desktop) return;
  // Row height: one row unit is 175px and the packer never asks for more than
  // two, so a one-row tile has to be a 190px strip or less and no tile may go
  // past 380px. A section with one board in it is a banner, not a poster.
  const tall = [];
  const lonely = [];
  let tallestSingle = 0;
  let tallest = 0;
  for (const section of sections) {
    for (const band of section.bands) {
      tallest = Math.max(tallest, band.height);
      if (band.rows === 1) tallestSingle = Math.max(tallestSingle, band.height);
      if (band.rows === 1 && band.height > 190) {
        tall.push(`a one-row tile is ${Math.round(band.height)}px tall at ${band.top}`);
      }
      if (band.height > 380) {
        tall.push(`a tile is ${Math.round(band.height)}px tall at ${band.top}`);
      }
      if (band.tiles === 1 && band.height > 230) {
        lonely.push(`the only tile in a section is ${Math.round(band.height)}px tall`);
      }
    }
  }
  check(
    tall.length === 0,
    `${tag}: tiles stay short enough to read`,
    tall.length
      ? tall.slice(0, 2).join(", ")
      : `tallest one-row ${Math.round(tallestSingle)}px, tallest ${Math.round(tallest)}px`,
  );
  check(
    lonely.length === 0,
    `${tag}: a section holding one board keeps one row`,
    lonely.length ? lonely[0] : "no solo tile over 230px",
  );
  const odd = [];
  let flattest = 0;
  let narrowest = Infinity;
  for (const section of sections) {
    for (const band of section.bands) {
      narrowest = Math.min(narrowest, band.narrowest);
      // A banner row -- a section holding a single board -- is a wide flat strip
      // on purpose (full width, one row), so the shape rule only judges tiles
      // that share their row. 3.3 rather than 2.55: full rows plus short rows
      // mean a wide tile is a strip, and a strip at 3:1 still shows a shape.
      if (band.tiles > 1) {
        flattest = Math.max(flattest, band.flattest);
        if (band.flattest > 3.3) odd.push(`a tile is ${band.flattest}:1 wide at ${band.top}`);
      }
      if (band.narrowest < 170) {
        odd.push(`a tile is ${Math.round(band.narrowest)}px wide at ${band.top}`);
      }
    }
  }
  check(
    odd.length === 0,
    `${tag}: tiles keep a sensible shape`,
    odd.length
      ? odd.slice(0, 3).join(", ")
      : `flattest ${flattest ? `${flattest}:1` : "n/a"}, narrowest ${Math.round(narrowest)}px`,
  );
  const narrow = sections.flatMap((section) => section.narrow);
  const loose = [];
  for (const tile of narrow) {
    if (tile.fit !== "stack") {
      loose.push(`a ${Math.round(tile.width)}px tile keeps its buttons beside the title`);
    }
    if (tile.titleWidth < tile.room - 1) {
      loose.push(`a title box is ${Math.round(tile.room - tile.titleWidth)}px short of its tile`);
    }
    if (tile.lineHeight > 0 && tile.titleScroll > tile.lineHeight * 1.3) {
      loose.push(`a title wraps to ${tile.titleScroll}px against ${tile.lineHeight}px lines`);
    }
    if (tile.gapToActions < 0) {
      loose.push(`the buttons sit on the title at ${tile.top}`);
    }
  }
  check(
    loose.length === 0,
    `${tag}: a narrow tile spends its width on the title`,
    loose.length ? loose.slice(0, 2).join(", ") : `${narrow.length} narrow tile(s), one line`,
  );
  if (fixture.count === 12 && fixture.mix.key === "mixed") {
    const widths = [...new Set(sections.flatMap((section) => section.widths))];
    check(
      widths.length >= 2,
      `${tag}: a mixed catalogue shows more than one tile width`,
      `${widths.length} width(s): ${widths.join("/")}`,
    );
  }
}

// ---------------------------------------------------------------------------
// Pixels, for the things the DOM cannot answer.
// ---------------------------------------------------------------------------

// A PNG decoder good enough for a Chrome screenshot: 8-bit truecolour, no
// interlace, all five filter types. The catalogue's group panel is cut off by
// the fold wrapper it sits in, so a shadow it casts cannot fade out below it --
// it stops dead at the clip edge and reads as a translucent band. That band is
// not an element, so no query finds it; only the pixels say whether it is gone.
function readPng(file) {
  const buffer = readFileSync(file);
  let offset = 8;
  let width = 0;
  let height = 0;
  let channels = 0;
  const chunks = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      if (data[8] !== 8) throw new Error(`png ${file}: only 8-bit samples are read`);
      if (data[12] !== 0) throw new Error(`png ${file}: interlaced frames are not read`);
      channels = { 2: 3, 6: 4 }[data[9]] || 0;
      if (!channels) throw new Error(`png ${file}: colour type ${data[9]} is not read`);
    } else if (type === "IDAT") {
      chunks.push(Buffer.from(data));
    } else if (type === "IEND") {
      break;
    }
    offset += length + 12;
  }
  const raw = inflateSync(Buffer.concat(chunks));
  const stride = width * channels;
  const pixels = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const out = pixels.subarray(y * stride, (y + 1) * stride);
    const prior = y ? pixels.subarray((y - 1) * stride, y * stride) : null;
    for (let i = 0; i < stride; i += 1) {
      const left = i >= channels ? out[i - channels] : 0;
      const up = prior ? prior[i] : 0;
      const upLeft = prior && i >= channels ? prior[i - channels] : 0;
      let value = line[i];
      if (filter === 1) value += left;
      else if (filter === 2) value += up;
      else if (filter === 3) value += (left + up) >> 1;
      else if (filter === 4) {
        const guess = left + up - upLeft;
        const pa = Math.abs(guess - left);
        const pb = Math.abs(guess - up);
        const pc = Math.abs(guess - upLeft);
        value += pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      }
      out[i] = value & 0xff;
    }
  }
  return {
    width,
    height,
    at(x, y) {
      const base = y * stride + x * channels;
      return [pixels[base], pixels[base + 1], pixels[base + 2]];
    },
  };
}

// The strip between the bottom of the group panel and the first section header.
const BAR_STRIP = `(() => {
  const bar = document.getElementById("groupbar");
  const head = document.querySelector("#sections .sect-head");
  if (!bar || !head) return null;
  const barBox = bar.getBoundingClientRect();
  const headBox = head.getBoundingClientRect();
  const top = Math.round(barBox.bottom);
  const bottom = Math.min(Math.round(headBox.top), top + 30);
  return {
    x: Math.round(barBox.left),
    y: top,
    width: Math.round(barBox.width),
    height: bottom - top,
  };
})()`;

async function measureGroupBarGap(page, base, width, theme) {
  const tag = `group panel gap @${width} ${theme}`;
  await page.viewport(width, 852, true);
  await openThemed(page, base, theme);
  await setBentoView(page);
  const strip = await page.eval(BAR_STRIP);
  check(
    Boolean(strip) && strip.height >= 8 && strip.width > 100,
    `${tag}: the panel has a gap under it to look at`,
    strip ? `${strip.width}x${strip.height}px at ${strip.x},${strip.y}` : "no panel",
  );
  if (!strip || strip.height < 1) return;
  const dir = path.join(TMP_ROOT, "shots");
  const before = await page.shot(`gap-${width}-${theme}-a`, dir);
  await page.eval(`(() => {
    const style = document.createElement("style");
    style.id = "probe-hide-groupbar";
    style.textContent = "#groupbar { visibility: hidden !important }";
    document.head.append(style);
  })()`);
  await sleep(160);
  const after = await page.shot(`gap-${width}-${theme}-b`, dir);
  await page.eval('document.getElementById("probe-hide-groupbar")?.remove()');
  const one = readPng(before);
  const two = readPng(after);
  const scale = one.width / width;
  let worst = 0;
  const changed = [];
  for (let y = 0; y < strip.height; y += 1) {
    for (let x = 0; x < strip.width; x += 1) {
      const px = Math.min(one.width - 1, Math.round((strip.x + x) * scale));
      const py = Math.min(one.height - 1, Math.round((strip.y + y) * scale));
      const a = one.at(px, py);
      const b = two.at(px, py);
      const delta = Math.max(
        Math.abs(a[0] - b[0]),
        Math.abs(a[1] - b[1]),
        Math.abs(a[2] - b[2]),
      );
      if (delta > worst) worst = delta;
      if (delta > 2) changed.push(`${px},${py}:${delta}`);
    }
  }
  check(
    changed.length === 0,
    `${tag}: nothing paints a band under the panel`,
    changed.length
      ? `${changed.length} pixel(s) change when the panel is hidden, worst ${worst} at ${changed[0]}`
      : `${strip.width}x${strip.height}px unchanged, worst delta ${worst}`,
  );
}

// ---------------------------------------------------------------------------

async function openThemed(page, base, theme) {
  await page.goto(base);
  await page.eval(`localStorage.setItem("boards-theme", ${JSON.stringify(theme)})`);
  // headless Chrome defaults to prefers-color-scheme: dark, so pin it to light
  // and let the stored theme decide what the page renders.
  await page.emulateMedia("light");
  await page.goto(base);
}

async function main() {
  await mkdir(SHOTS, { recursive: true });
  await rm(TMP_ROOT, { recursive: true, force: true });
  const dataDir = path.join(TMP_ROOT, "data");
  const siteDir = path.join(TMP_ROOT, "site");
  const emptyData = path.join(TMP_ROOT, "empty-data");
  const emptySite = path.join(TMP_ROOT, "empty-site");
  const zeroData = path.join(TMP_ROOT, "zero-group-data");
  const zeroSite = path.join(TMP_ROOT, "zero-group-site");
  const roomsData = path.join(TMP_ROOT, "rooms-data");
  const roomsSite = path.join(TMP_ROOT, "rooms-site");
  const cardsData = path.join(TMP_ROOT, "card-row-data");
  const cardsSite = path.join(TMP_ROOT, "card-row-site");
  await mkdir(FIRST_SHOTS, { recursive: true });
  await mkdir(CARD_SHOTS, { recursive: true });
  await seed(dataDir);
  await seedEmpty(emptyData);
  await seedZeroGroups(zeroData);
  await seed(cardsData, CARD_ROW_BOARDS);
  console.log(`building catalogues from throwaway boards…`);
  await buildSite(dataDir, siteDir);
  await buildSite(emptyData, emptySite);
  await buildSite(zeroData, zeroSite);
  await buildSite(cardsData, cardsSite);

  // The room switcher and the room dialog only exist where the build found a
  // rooms file, so the junk-text rule gets a fixture that has one: the seeded
  // boards plus the store the API would write.
  await cp(dataDir, roomsData, { recursive: true });
  const stamp = new Date().toISOString();
  await writeFile(
    path.join(roomsData, ".rooms.json"),
    `${JSON.stringify({
      version: 1,
      rooms: [
        { id: "room_00000001", name: "ทั่วไป", color: "blue", everyone: true, members: [], createdAt: stamp },
        { id: "room_00000002", name: "ห้องดีไซน์", color: "violet", everyone: false, members: [], createdAt: stamp },
      ],
    })}\n`,
  );
  // Layout only: the text rule measures the menu, not the previews.
  await buildSite(roomsData, roomsSite, ["--no-render"]);

  console.log(`building ${BENTO_MIXES.length * BENTO_COUNTS.length} bento catalogues…`);
  const bentoFixtures = [];
  for (const mix of BENTO_MIXES) {
    for (const count of BENTO_COUNTS) {
      const key = `${mix.key}-${count}`;
      const fixture = {
        key,
        mix,
        count,
        dataDir: path.join(TMP_ROOT, "bento", key, "data"),
        siteDir: path.join(TMP_ROOT, "bento", key, "site"),
      };
      await seedBento(fixture.dataDir, mix, count);
      // Layout only: these tiles are measured, never looked at, so rendering
      // their previews would be a pass thrown away.
      await buildSite(fixture.dataDir, fixture.siteDir, ["--no-render"]);
      bentoFixtures.push(fixture);
    }
  }
  // One rendered catalogue for the screenshots: the all-large six-board case
  // that showed a third of every row empty.
  const shotFixture = {
    key: "shots-large-6",
    mix: BENTO_MIXES[0],
    count: 6,
    dataDir: path.join(TMP_ROOT, "bento", "shots", "data"),
    siteDir: path.join(TMP_ROOT, "bento", "shots", "site"),
  };
  await seedBento(shotFixture.dataDir, shotFixture.mix, shotFixture.count);
  await buildSite(shotFixture.dataDir, shotFixture.siteDir);

  const state = { boards: "ok", groups: "ok" };
  const zeroState = { boards: "ok", groups: "ok" };
  const [httpPort, debugPort, emptyPort, zeroPort, roomsPort, cardsPort] = await freePorts(6);
  const server = await serve(siteDir, dataDir, httpPort, state);
  const emptyServer = await serve(emptySite, emptyData, emptyPort);
  const zeroServer = await serve(zeroSite, zeroData, zeroPort, zeroState);
  const roomsServer = await serve(roomsSite, roomsData, roomsPort);
  const cardsServer = await serve(cardsSite, cardsData, cardsPort);
  const cdp = await launchChrome(debugPort, path.join(TMP_ROOT, "chrome"));
  const base = `http://127.0.0.1:${httpPort}/`;
  const emptyBase = `http://127.0.0.1:${emptyPort}/`;
  const zeroBase = `http://127.0.0.1:${zeroPort}/`;
  const roomsBase = `http://127.0.0.1:${roomsPort}/`;
  const cardsBase = `http://127.0.0.1:${cardsPort}/`;
  const summary = {};
  // heights sampled while the bar folds and unfolds, per width and theme
  const folds = [];
  const bentoServers = [];

  try {
    // ---------------------------------------------------------- phone ------
    console.log("\n393x852, light");
    let page = await newPage(cdp, base);
    await page.viewport(393, 852, true);
    await openThemed(page, base, "light");
    await measureThemeColor(page, "light");
    await measureSticky(page, 393);
    await measureRows(page, 393);
    await measureTargets(page, 393);
    await measureFonts(page);
    await measureContrast(page);
    await measureThumbs(page);
    await measureMeta(page);
    await measureFrost(page, 393);
    const phoneLightPreview = await measurePreviewCover(page, 393, "light");
    const lightShot = await page.shot("gallery-393-light");
    await page.scrollTo(260);
    const scrolledShot = await page.shot("gallery-393-light-scrolled");
    await page.scrollTo(0);
    await measureLinks(page, base);
    await measureModals(page);
    await measureToast(page, true);
    await measureEmpty(page);
    await measureBanners(page, base, state);
    await measureZeroBoards(page, emptyBase, base);
    await measureFirstGroup(page, zeroBase, zeroState, 393, "light", false);
    await measureFirstGroup(page, zeroBase, zeroState, 393, "light", true);
    await measureJunkText(page, base, roomsBase, "light");
    folds.push(await measureBarFold(page, base, 393, "light"));

    console.log("\n393x852, dark");
    await page.goto(base);
    await page.eval('document.querySelector("#theme-toggle").click()');
    await sleep(200);
    await measureThemeColor(page, "dark");
    await measureContrast(page);
    await measureSticky(page, 393);
    await measureFrost(page, 393);
    const phoneDarkPreview = await measurePreviewCover(page, 393, "dark");
    const darkShot = await page.shot("gallery-393-dark");
    await page.scrollTo(260);
    const darkScrolled = await page.shot("gallery-393-dark-scrolled");
    await page.scrollTo(0);
    await measureModals(page);
    await measureToast(page, false);
    await measureLinks(page, base);
    // The pre-paint script must put the dark theme-color back on a reload.
    await page.goto(base);
    await measureThemeColor(page, "dark");
    await measureFirstGroup(page, zeroBase, zeroState, 393, "dark", false);
    await measureFirstGroup(page, zeroBase, zeroState, 393, "dark", true);
    folds.push(await measureBarFold(page, base, 393, "dark"));
    summary.phone = { lightShot, scrolledShot, darkShot, darkScrolled };
    await page.close();

    // -------------------------------------------------------- desktop ------
    console.log("\n1400x900, light");
    page = await newPage(cdp, base);
    await page.viewport(1400, 900, false);
    await openThemed(page, base, "light");
    await measureThemeColor(page, "light");
    await measureSticky(page, 1400);
    await measureRows(page, 1400);
    await measureContrast(page);
    await measureFrost(page, 1400);
    const desktopLightPreview = await measurePreviewCover(page, 1400, "light");
    await measureLinks(page, base);
    await measureModals(page);
    await measureToast(page, false);
    await measureEmpty(page);
    await measureBanners(page, base, state);
    await measureZeroBoards(page, emptyBase, base);
    await measureFirstGroup(page, zeroBase, zeroState, 1400, "light", false);
    await measureFirstGroup(page, zeroBase, zeroState, 1400, "light", true);
    await measureJunkText(page, base, roomsBase, "light");
    folds.push(await measureBarFold(page, base, 1400, "light"));
    const desktopLight = await page.shot("gallery-1400-light");

    console.log("\n1400x900, dark");
    await page.eval('document.querySelector("#theme-toggle").click()');
    await sleep(200);
    await measureThemeColor(page, "dark");
    await measureContrast(page);
    const desktopDarkPreview = await measurePreviewCover(page, 1400, "dark");
    await measureModals(page);
    await measureFirstGroup(page, zeroBase, zeroState, 1400, "dark", false);
    await measureFirstGroup(page, zeroBase, zeroState, 1400, "dark", true);
    folds.push(await measureBarFold(page, base, 1400, "dark"));
    const desktopDark = await page.shot("gallery-1400-dark");
    summary.desktop = { desktopLight, desktopDark };
    // card/list preview stills for the cover fix, both themes at both widths
    summary.preview = {
      phoneLight: phoneLightPreview,
      phoneDark: phoneDarkPreview,
      desktopLight: desktopLightPreview,
      desktopDark: desktopDarkPreview,
    };

    // ------------------------------------------- card row control line ------
    console.log("\n1400x900 card view: a wrapped title keeps the controls on one line");
    for (const theme of ["light", "dark"]) {
      await page.viewport(1400, 900, false);
      await openThemed(page, cardsBase, theme);
      await setGalleryView(page, "card");
      await waitForPage(
        page,
        'document.querySelectorAll(".card").length >= 4 && ' +
          '[...document.querySelectorAll(".card button.card-group")].every(' +
          '(button) => button.getClientRects().length > 0)',
        "card row group pickers",
      );
      summary[`card-row-${theme}`] = await measureCardRow(page, 1400, theme, CARD_SHOTS);
    }
    await page.close();

    // ------------------------------------------------------------ bento ------
    console.log("\nbento view: every row fills the page");
    const ports = await freePorts(bentoFixtures.length + 1);
    const every = [...bentoFixtures, shotFixture];
    for (const [index, fixture] of every.entries()) {
      fixture.port = ports[index];
      fixture.server = await serve(fixture.siteDir, fixture.dataDir, fixture.port);
      fixture.base = `http://127.0.0.1:${fixture.port}/`;
      bentoServers.push(fixture.server);
    }
    page = await newPage(cdp, bentoFixtures[0].base);
    for (const viewport of BENTO_VIEWPORTS) {
      await page.viewport(viewport.width, viewport.height, !viewport.desktop);
      let engaged = true;
      for (const fixture of bentoFixtures) {
        await page.goto(fixture.base);
        const view = await setBentoView(page);
        if (view !== "bento") engaged = false;
        await measureBento(page, fixture, viewport);
      }
      check(engaged, `bento view switches on at ${viewport.name}`, "");
    }
    // Light and dark of the same six large boards, at the widths a person
    // actually opens the catalogue on.
    for (const [width, height] of [
      [1400, 900],
      [1000, 900],
      [900, 900],
      [393, 852],
    ]) {
      for (const theme of ["light", "dark"]) {
        await page.viewport(width, height, width <= 520);
        await openThemed(page, shotFixture.base, theme);
        await setBentoView(page);
        summary[`bento-${width}-${theme}`] = await page.shot(
          `bento-${width}-${theme}`,
          BENTO_SHOTS,
        );
      }
    }
    // Both themes on a phone: the panel is clipped by the fold wrapper, so a
    // shadow under it would be a band rather than a soft edge.
    for (const theme of ["light", "dark"]) {
      await measureGroupBarGap(page, shotFixture.base, 393, theme);
    }
    await page.close();
  } finally {
    cdp.close();
    await new Promise((resolve) => server.close(resolve));
    await new Promise((resolve) => emptyServer.close(resolve));
    await new Promise((resolve) => zeroServer.close(resolve));
    await new Promise((resolve) => roomsServer.close(resolve));
    await new Promise((resolve) => cardsServer.close(resolve));
    for (const listener of bentoServers) {
      await new Promise((resolve) => listener.close(resolve));
    }
  }

  console.log(
    `\n${passed} check(s) passed, ${failures.length} failed · screenshots in ${SHOTS}`,
  );
  console.log(`bento screenshots in ${BENTO_SHOTS}`);
  console.log(`first-group screenshots in ${FIRST_SHOTS}`);
  await writeFile(
    path.join(SHOTS, "probe.json"),
    JSON.stringify({ passed, failures, shots: summary, folds }, null, 2),
  );
  if (!KEEP) await rm(TMP_ROOT, { recursive: true, force: true });
  if (failures.length) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
