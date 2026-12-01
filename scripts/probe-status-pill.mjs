#!/usr/bin/env node
/**
 * Probe for the single status pill: the save state and the connection used to
 * be two indicators in the top-right corner, and this checks they now share one.
 *
 * Starts the board server on a free port with a throwaway DATA_DIR and drives a
 * headless Chrome over CDP. Every state the pill can be in is forced for real:
 * a hung PUT for "saving"/"error", a killed server for "offline", a listener
 * that accepts TCP but never answers the upgrade for "connecting".
 *
 * Usage: node scripts/probe-status-pill.mjs
 * Screenshots land in /tmp/fix-status. Exits non-zero when a check fails.
 */
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "../app/node_modules/ws/index.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SHOTS = "/tmp/fix-status";
const CHROME =
  process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const BOARD = "probe-status-pill";
const results = [];

function check(name, ok, detail = "") {
  results.push({ name, ok: Boolean(ok), detail: String(detail || "") });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
  return Boolean(ok);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

/** Accepts connections and never answers: a WebSocket stays in CONNECTING. */
async function blackHole(port) {
  const sockets = new Set();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => sockets.delete(socket));
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  return {
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 0;
    this.pending = new Map();
    this.events = [];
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
      this.events.push(message);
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
    const result = await this.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise,
      userGesture: true,
    });
    if (result.exceptionDetails) {
      const text =
        result.exceptionDetails.exception?.description ||
        result.exceptionDetails.text ||
        "evaluate failed";
      throw new Error(text);
    }
    return result.result?.value;
  }

  async waitFor(expression, { timeout = 15000, interval = 120, label = expression } = {}) {
    const deadline = Date.now() + timeout;
    let lastError = "";
    while (Date.now() < deadline) {
      try {
        if (await this.evaluate(expression, { awaitPromise: true })) return true;
      } catch (error) {
        lastError = error.message;
      }
      await sleep(interval);
    }
    throw new Error(`timeout waiting for ${label}${lastError ? ` (last: ${lastError})` : ""}`);
  }

  async waitEvent(method, predicate = () => true, { timeout = 15000, from = 0 } = {}) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const hit = this.events.slice(from).find((event) => event.method === method && predicate(event));
      if (hit) return hit;
      await sleep(60);
    }
    return null;
  }

  async navigate(url) {
    await this.send("Page.navigate", { url });
    await this.waitFor("document.readyState === 'complete'", { label: `load ${url}` });
  }

  async screenshot(file) {
    const { data } = await this.send("Page.captureScreenshot", { format: "png" });
    await writeFile(file, Buffer.from(data, "base64"));
  }

  async viewport(width, height, mobile = false) {
    if (width == null) {
      await this.send("Emulation.clearDeviceMetricsOverride");
      return;
    }
    await this.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile,
    });
  }
}

const rectangle = (id, x, y) => ({
  id,
  type: "rectangle",
  x,
  y,
  width: 140,
  height: 90,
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
  roundness: { type: 3 },
  seed: 12345,
  version: 1,
  versionNonce: 1,
  isDeleted: false,
  boundElements: [],
  updated: 1,
  link: null,
  locked: false,
});

async function waitForServer(base, timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${base}/api/boards`);
      if (response.ok) return;
    } catch {
      /* server still booting */
    }
    await sleep(100);
  }
  throw new Error("board server did not start");
}

/** Everything the probe wants to know about the corner, in one round trip. */
const PILL_STATE = `(() => {
  const el = document.querySelector(".save-pill");
  if (!el) return null;
  const rect = el.getBoundingClientRect();
  const dot = el.querySelector(".save-dot");
  const presence = document.querySelector(".presence");
  const group = document.querySelector(".top-actions");
  const texts = [...document.querySelectorAll(".top-actions, .presence")]
    .map((node) => node.textContent.trim())
    .filter(Boolean);
  return {
    cls: el.className,
    text: el.querySelector(".save-text")?.textContent || "",
    time: el.querySelector(".save-time")?.textContent || "",
    // the tooltip lives on the wrapper: a disabled control drops it in Chrome
    title: el.closest(".save-status")?.getAttribute("title") || el.getAttribute("title") || "",
    label: el.getAttribute("aria-label") || "",
    role: el.getAttribute("role"),
    tag: el.tagName,
    live: el.getAttribute("aria-live"),
    disabled: el.disabled === true,
    left: Math.round(rect.left),
    top: Math.round(rect.top),
    right: Math.round(rect.right),
    width: Math.round(rect.width),
    height: Math.round(rect.height),
    dot: dot ? getComputedStyle(dot).backgroundColor : null,
    ink: getComputedStyle(el).color,
    presenceText: presence ? presence.textContent.trim() : null,
    presenceVisibility: presence ? getComputedStyle(presence).visibility : null,
    presenceAvatars: presence ? presence.querySelectorAll(".presence-avatar").length : 0,
    presenceRight: presence ? Math.round(presence.getBoundingClientRect().right) : null,
    oldLabel: document.querySelectorAll(".presence-state").length,
    // every corner node that talks about saving or connecting, and who owns it
    statusOwners: [
      ...new Set(
        [...document.querySelectorAll(".top-actions *")]
          .filter((node) => /ออฟไลน์|กำลังเชื่อมต่อ|บันทึก/.test(node.textContent))
          .map((node) => (node.closest(".save-pill, .save-status") ? "pill" : "other")),
      ),
    ],
    liveRegions: document.querySelectorAll(".top-actions [aria-live], .top-actions [role=status]").length,
    group: group ? group.className : null,
    cornerTexts: texts,
    vw: innerWidth,
  };
})()`;

(async () => {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "probe-status-data-"));
  const galleryDir = await mkdtemp(path.join(os.tmpdir(), "probe-status-gallery-"));
  await writeFile(path.join(galleryDir, "index.html"), "<!doctype html><title>probe</title>\n");
  await mkdir(SHOTS, { recursive: true });

  const serverEnv = {
    ...process.env,
    PORT: String(port),
    DATA_DIR: dataDir,
    GALLERY_DIR: galleryDir,
    APP_DIR: path.join(ROOT, "app", "dist"),
    GALLERY_BUILD: "",
  };
  const startServer = () =>
    spawn(process.execPath, [path.join(ROOT, "app", "server.mjs")], {
      env: serverEnv,
      stdio: "ignore",
    });
  let server = startServer();

  const profile = await mkdtemp(path.join(os.tmpdir(), "probe-status-chrome-"));
  const chromePort = await freePort();
  const chrome = spawn(
    CHROME,
    [
      "--headless=new",
      "--no-sandbox",
      "--disable-gpu",
      "--disable-dev-shm-usage",
      "--hide-scrollbars",
      "--no-first-run",
      "--no-default-browser-check",
      `--remote-debugging-port=${chromePort}`,
      `--user-data-dir=${profile}`,
      "--window-size=1440,900",
      "about:blank",
    ],
    { stdio: "ignore" },
  );

  // A hard stop (Ctrl-C, a closed pipe) skips the finally below, so the two
  // children get killed on the way out however this process ends.
  const stopChildren = () => {
    for (const child of [chrome, server]) {
      try {
        child.kill("SIGKILL");
      } catch {
        /* already gone */
      }
    }
  };
  process.on("exit", stopChildren);
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGPIPE"]) {
    process.on(signal, () => {
      stopChildren();
      process.exit(1);
    });
  }

  try {
    await waitForServer(base);

    const created = await fetch(`${base}/api/boards`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: BOARD }),
    });
    if (!created.ok) throw new Error(`cannot create board: ${created.status}`);
    const scene = {
      type: "excalidraw",
      version: 2,
      source: "probe",
      elements: [rectangle("probe-rect", 80, 80)],
      appState: { viewBackgroundColor: "#ffffff", theme: "light" },
      files: {},
    };
    const put = await fetch(`${base}/api/boards/${BOARD}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(scene),
    });
    if (!put.ok) throw new Error(`cannot seed board: ${put.status} ${await put.text()}`);

    let targets;
    for (let i = 0; i < 100; i += 1) {
      try {
        const response = await fetch(`http://127.0.0.1:${chromePort}/json/list`);
        targets = await response.json();
        if (targets.length) break;
      } catch {
        /* chrome still starting */
      }
      await sleep(100);
    }
    const page = targets?.find((target) => target.type === "page");
    if (!page) throw new Error("headless Chrome did not expose a page target");

    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.once("open", resolve);
      ws.once("error", reject);
    });
    const cdp = new CDP(ws);
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Network.enable");

    /* Keep a handle on every socket the app opens, so one save can be forced
       down the HTTP path while the live connection itself stays up. */
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
      source: `
        window.__probeSockets = [];
        const RealWebSocket = window.WebSocket;
        window.WebSocket = function (...args) {
          const socket = new RealWebSocket(...args);
          window.__probeSockets.push(socket);
          return socket;
        };
        window.WebSocket.prototype = RealWebSocket.prototype;
      `,
    });

    const editorReady = `!!window.__boardsApi && !!document.querySelector(".App-toolbar") && !!document.querySelector(".save-pill") && !document.body.textContent.includes("กำลังโหลดกระดาน")`;
    const addElement = `(() => {
      const api = window.__boardsApi;
      const elements = api.getSceneElements();
      const next = { ...elements[0], id: "probe-rect-" + Date.now(), x: 80 + Math.round(Math.random() * 40) };
      api.updateScene({ elements: [...elements, next] });
      return "queued";
    })()`;

    // the corner is what this probe is about, so keep a 2x crop of it too
    const cornerShot = async (file, clip = { x: 1040, y: 0, width: 400, height: 60, scale: 2 }) => {
      const { data } = await cdp.send("Page.captureScreenshot", { format: "png", clip });
      await writeFile(file, Buffer.from(data, "base64"));
    };

    await cdp.viewport(1440, 900);
    await cdp.navigate(`${base}/b/${BOARD}`);
    await cdp.waitFor(editorReady, { label: "editor ready" });
    await cdp.waitFor(`document.querySelector(".save-pill")?.classList.contains("saved") === true`, {
      label: "the pill settles on saved",
      timeout: 20000,
    });

    /* ------------------------------------------------------- saved (light) */
    const saved = await cdp.evaluate(PILL_STATE);
    check(
      "the corner shows one status, not two",
      saved &&
        saved.oldLabel === 0 &&
        saved.statusOwners.length === 1 &&
        saved.statusOwners[0] === "pill" &&
        saved.liveRegions === 1 &&
        !/ออฟไลน์|กำลังเชื่อมต่อ|บันทึก/.test(saved.presenceText),
      JSON.stringify({
        oldLabel: saved?.oldLabel,
        statusOwners: saved?.statusOwners,
        liveRegions: saved?.liveRegions,
        presenceText: saved?.presenceText,
        cornerTexts: saved?.cornerTexts,
      }),
    );
    check(
      "a saved board reads บันทึกแล้ว with the time, in green",
      saved &&
        /(^|\s)saved(\s|$)/.test(saved.cls) &&
        saved.text === "บันทึกแล้ว" &&
        /^\d{2}:\d{2}$/.test(saved.time) &&
        saved.dot !== "rgba(0, 0, 0, 0)",
      JSON.stringify({ cls: saved?.cls, text: saved?.text, time: saved?.time, dot: saved?.dot }),
    );
    check(
      "the pill is a polite status while there is nothing to click",
      saved &&
        saved.role === "status" &&
        saved.live === "polite" &&
        saved.disabled === true &&
        /บันทึกแล้วเมื่อ/.test(saved.label),
      JSON.stringify({ role: saved?.role, live: saved?.live, disabled: saved?.disabled, label: saved?.label }),
    );
    check(
      "the tooltip always carries the save and the connection half",
      saved && saved.title.split("\n").length === 2 && /บันทึก/.test(saved.title) && /เชื่อมต่อ/.test(saved.title),
      JSON.stringify(saved?.title),
    );
    check(
      "the people stack is still there, without the old offline text",
      saved && saved.presenceAvatars >= 1 && saved.presenceVisibility === "visible",
      JSON.stringify({ avatars: saved?.presenceAvatars, visibility: saved?.presenceVisibility }),
    );
    await cdp.screenshot(path.join(SHOTS, "saved-light.png"));
    await cornerShot(path.join(SHOTS, "saved-light-corner.png"));

    /* -------------------------------------------------------- saved (dark) */
    await cdp.evaluate(`document.querySelector(".theme-toggle").click()`);
    await cdp.waitFor(`document.documentElement.dataset.theme === "dark"`, { label: "dark theme" });
    await cdp.waitFor(`document.querySelector(".save-pill")?.classList.contains("saved") === true`, {
      label: "saved in the dark",
    });
    const dark = await cdp.evaluate(PILL_STATE);
    await cdp.screenshot(path.join(SHOTS, "saved-dark.png"));
    await cornerShot(path.join(SHOTS, "saved-dark-corner.png"));
    await cdp.evaluate(`document.querySelector(".theme-toggle").click()`);
    await cdp.waitFor(`document.documentElement.dataset.theme === "light"`, { label: "light theme" });
    await cdp.waitFor(`document.querySelector(".save-pill")?.classList.contains("saved") === true`, {
      label: "saved in the light",
    });

    /* ------------------------------------------ saving -> error -> retry */
    // the socket stays open (so the pill is not showing the connection), but
    // readyState reads 3, which sends the save down the HTTP path where Fetch
    // can hold the PUT for longer than the 15s save timeout
    await cdp.evaluate(`(() => {
      for (const socket of window.__probeSockets || []) {
        try { Object.defineProperty(socket, "readyState", { get: () => 3 }); } catch { /* already shadowed */ }
      }
      return (window.__probeSockets || []).length;
    })()`);
    await cdp.send("Fetch.enable", {
      patterns: [{ urlPattern: "*/api/boards/*", requestStage: "Request" }],
    });
    const mark = cdp.events.length;
    await cdp.evaluate(addElement);
    const paused = await cdp.waitEvent(
      "Fetch.requestPaused",
      (event) => event.params?.request?.method === "PUT",
      { timeout: 8000, from: mark },
    );
    check("a save was sent and is hanging", Boolean(paused), paused ? paused.params.request.url : "no PUT seen");
    let saving = null;
    try {
      await cdp.waitFor(`document.querySelector(".save-pill")?.classList.contains("saving") === true`, {
        label: "the pill says it is saving",
        timeout: 8000,
      });
      saving = await cdp.evaluate(PILL_STATE);
    } catch (error) {
      saving = await cdp.evaluate(PILL_STATE);
      check("the pill says it is saving", false, error.message);
    }
    check(
      "an in-flight save keeps the pill on กำลังบันทึก…",
      saving && saving.cls.includes("saving") && saving.text === "กำลังบันทึก…" && saving.title.includes("เชื่อมต่อ"),
      JSON.stringify({ cls: saving?.cls, text: saving?.text }),
    );
    await cdp.screenshot(path.join(SHOTS, "saving-light.png"));
    await cornerShot(path.join(SHOTS, "saving-light-corner.png"));

    let errored = null;
    const startedAt = Date.now();
    while (Date.now() - startedAt < 20000) {
      errored = await cdp.evaluate(PILL_STATE);
      if (errored && errored.cls.includes("error")) break;
      await sleep(150);
    }
    check(
      "the hung save flips the pill to บันทึกไม่สำเร็จ within 20s",
      errored && errored.cls.includes("error") && errored.text === "บันทึกไม่สำเร็จ" && errored.disabled === false,
      `elapsed=${Date.now() - startedAt}ms ${JSON.stringify({ cls: errored?.cls, text: errored?.text })}`,
    );
    await cdp.screenshot(path.join(SHOTS, "error-light.png"));
    await cornerShot(path.join(SHOTS, "error-light-corner.png"));

    await cdp.send("Fetch.disable");
    await cdp.evaluate(`document.querySelector(".save-pill").click()`);
    let retried = null;
    const retryAt = Date.now();
    while (Date.now() - retryAt < 10000) {
      retried = await cdp.evaluate(PILL_STATE);
      if (retried && retried.cls.includes("saved")) break;
      await sleep(150);
    }
    check(
      "clicking the failed pill retries and settles on saved",
      retried && retried.cls.includes("saved") && retried.text === "บันทึกแล้ว",
      JSON.stringify({ cls: retried?.cls, text: retried?.text }),
    );

    /* ------------------------------------------------------------ offline */
    const beforeKill = await cdp.evaluate(PILL_STATE);
    const serverExit = new Promise((resolve) => server.once("exit", resolve));
    server.kill("SIGKILL");
    await serverExit;
    let offline = null;
    try {
      await cdp.waitFor(`document.querySelector(".save-pill")?.classList.contains("offline") === true`, {
        label: "the pill says offline",
        timeout: 10000,
      });
      offline = await cdp.evaluate(PILL_STATE);
    } catch (error) {
      offline = await cdp.evaluate(PILL_STATE);
      check("a killed server turns the pill offline", false, `${error.message} ${JSON.stringify(offline)}`);
    }
    check(
      "a killed server turns the same pill offline, keeping the last save time",
      offline &&
        offline.cls.includes("offline") &&
        offline.text === "ออฟไลน์" &&
        /^\d{2}:\d{2}$/.test(offline.time),
      JSON.stringify({ cls: offline?.cls, text: offline?.text, time: offline?.time }),
    );
    check(
      "the offline pill does not move the status",
      offline &&
        Math.abs(offline.left - beforeKill.left) <= 2 &&
        Math.abs(offline.top - beforeKill.top) <= 2,
      JSON.stringify({
        saved: [beforeKill?.left, beforeKill?.top],
        offline: [offline?.left, offline?.top],
      }),
    );
    check(
      "the offline tooltip explains that the edits are kept",
      offline && offline.title.split("\n").length === 2 && /ขาดการเชื่อมต่อ/.test(offline.title),
      JSON.stringify(offline?.title),
    );
    check(
      "a lost connection takes the avatar stack out of the corner",
      offline && offline.presenceVisibility === "hidden" && offline.presenceText === "",
      JSON.stringify({ visibility: offline?.presenceVisibility, text: offline?.presenceText }),
    );
    await cdp.screenshot(path.join(SHOTS, "offline-light.png"));
    await cornerShot(path.join(SHOTS, "offline-light-corner.png"));

    /* --------------------------------------------------------- connecting */
    // a listener that accepts TCP but never answers the upgrade leaves the
    // socket in CONNECTING, which is the "reconnecting" state
    const hole = await blackHole(port);
    let connecting = null;
    try {
      await cdp.waitFor(`document.querySelector(".save-pill")?.classList.contains("connecting") === true`, {
        label: "the pill says reconnecting",
        timeout: 15000,
      });
      connecting = await cdp.evaluate(PILL_STATE);
    } catch (error) {
      connecting = await cdp.evaluate(PILL_STATE);
      check("a silent server turns the pill to กำลังเชื่อมต่อ…", false, error.message);
    }
    check(
      "reconnecting is amber and keeps the status in place",
      connecting &&
        connecting.cls.includes("connecting") &&
        connecting.text === "กำลังเชื่อมต่อ…" &&
        Math.abs(connecting.left - beforeKill.left) <= 2,
      JSON.stringify({ cls: connecting?.cls, text: connecting?.text, left: connecting?.left }),
    );
    await cdp.screenshot(path.join(SHOTS, "connecting-light.png"));
    await cornerShot(path.join(SHOTS, "connecting-light-corner.png"));

    /* ------------------------------------------------------- server back */
    await hole.close();
    server = startServer();
    await waitForServer(base);
    let back = null;
    const backAt = Date.now();
    while (Date.now() - backAt < 25000) {
      back = await cdp.evaluate(PILL_STATE);
      if (back && back.cls.includes("saved")) break;
      await sleep(200);
    }
    check(
      "the server coming back clears the offline status by itself",
      back && back.cls.includes("saved") && back.text === "บันทึกแล้ว" && back.title.includes("เชื่อมต่อ"),
      JSON.stringify({ cls: back?.cls, text: back?.text, elapsed: Date.now() - backAt }),
    );
    check(
      "the status did not travel while the server was away",
      back && Math.abs(back.left - beforeKill.left) <= 2 && Math.abs(back.top - beforeKill.top) <= 2,
      JSON.stringify({ before: [beforeKill?.left, beforeKill?.top], after: [back?.left, back?.top] }),
    );

    /* ------------------------------------------------------------- phone */
    await cdp.viewport(393, 852, true);
    await cdp.navigate(`${base}/b/${BOARD}`);
    await cdp.waitFor(editorReady, { label: "phone editor ready" });
    await sleep(600);
    const phone = await cdp.evaluate(`(() => {
      const el = document.querySelector(".save-pill");
      const rect = el.getBoundingClientRect();
      const presence = document.querySelector(".presence");
      const presenceRect = presence.getBoundingClientRect();
      return {
        cls: el.className,
        text: el.querySelector(".save-text")?.textContent || "",
        left: Math.round(rect.left),
        right: Math.round(rect.right),
        top: Math.round(rect.top),
        height: Math.round(rect.height),
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        presenceRight: Math.round(presenceRect.right),
        presenceDisplay: getComputedStyle(presence).display,
        docked: Boolean(document.querySelector(".top-actions.docked")),
        vw: document.documentElement.clientWidth,
      };
    })()`);
    check(
      "on a phone the pill still fits the corner with no sideways scroll",
      phone.overflow <= 1 && phone.right <= phone.vw && phone.left >= 0 && phone.height === 38,
      JSON.stringify(phone),
    );
    check(
      "on a phone the avatars keep their own corner slot",
      phone.docked === false && phone.presenceDisplay !== "none" && phone.vw - phone.presenceRight <= 12,
      JSON.stringify({ docked: phone.docked, display: phone.presenceDisplay, fromRight: phone.vw - phone.presenceRight }),
    );
    await cdp.screenshot(path.join(SHOTS, "phone-light.png"));
    await cornerShot(path.join(SHOTS, "phone-light-corner.png"), { x: 180, y: 0, width: 213, height: 70, scale: 2 });

    /* ------------------------------------------------------------ report */
    const failed = results.filter((result) => !result.ok);
    console.log(`\n${results.length - failed.length}/${results.length} checks passed; screenshots in ${SHOTS}`);
    if (failed.length) process.exitCode = 1;
  } finally {
    try {
      chrome.kill("SIGKILL");
    } catch {
      /* already gone */
    }
    try {
      server.kill("SIGKILL");
    } catch {
      /* already gone */
    }
  }
})();
