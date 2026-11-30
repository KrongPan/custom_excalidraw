/**
 * End-to-end proof that an arrow bound to a shape keeps its tip exactly on the
 * outline point it was attached to, through shape moves, shape rotation,
 * dragging the arrow's other end, a reload and a second tab.
 *
 * Runs the built app on a throwaway server and drives it with real mouse and
 * keyboard events through CDP. Usage:
 *
 *   node scripts/probe-arrow-pin.mjs            # rectangle, diamond, ellipse
 *   node scripts/probe-arrow-pin.mjs diamond    # one shape
 */
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import WebSocket from "../app/node_modules/ws/index.js";
import { isPointOnOutline, pinFromPoint, pointFromPin } from "../app/src/arrowPin.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SHOTS = "/tmp/fix-arrow";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const TIP_TOLERANCE = 1.5;

const SHAPES = {
  rectangle: { key: "r", code: "KeyR", vk: 82, type: "rectangle" },
  diamond: { key: "d", code: "KeyD", vk: 68, type: "diamond" },
  ellipse: { key: "o", code: "KeyO", vk: 79, type: "ellipse" },
};

/** Where the arrow should land on the outline, in scene coordinates. */
function attachPoint(type, shape) {
  const { x, y, width: w, height: h } = shape;
  if (type === "rectangle") {
    return { x: x + w, y: y + h * (2 / 3) };
  }
  if (type === "diamond") {
    // Midpoint of the lower-right edge, between the right and bottom vertices.
    return { x: x + w * 0.75, y: y + h * 0.75 };
  }
  const angle = Math.PI / 5;
  return { x: x + w / 2 + (w / 2) * Math.cos(angle), y: y + h / 2 + (h / 2) * Math.sin(angle) };
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 0;
    this.pending = new Map();
    this.methods = new Map();
    this.events = new Map();
    ws.on("message", (raw) => {
      const message = JSON.parse(raw);
      if (message.id) {
        const call = this.pending.get(message.id);
        if (!call) return;
        this.pending.delete(message.id);
        clearTimeout(call.timer);
        if (message.error) {
          const error = new Error(`${this.methods.get(message.id)}: ${message.error.message}`);
          error.cdp = message.error;
          call.reject(error);
        } else {
          call.resolve(message.result || {});
        }
        return;
      }
      const handlers = this.events.get(message.method);
      if (handlers) handlers.forEach((fn) => fn(message.params));
    });
  }

  on(method, fn) {
    if (!this.events.has(method)) this.events.set(method, new Set());
    this.events.get(method).add(fn);
  }

  send(method, params = {}) {
    const id = ++this.nextId;
    this.methods.set(id, method);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`timeout ${method}`));
      }, 10000);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const result = await this.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (result.exceptionDetails) {
      throw new Error(
        result.exceptionDetails.exception?.description || result.exceptionDetails.text,
      );
    }
    return result.result?.value;
  }

  async waitFor(expression, timeout = 15000) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      try {
        if (await this.eval(expression)) return;
      } catch {
        /* the page may still be booting */
      }
      await sleep(100);
    }
    throw new Error(`timeout waiting for ${expression}`);
  }

  mouse(type, x, y, extra = {}) {
    return this.send("Input.dispatchMouseEvent", { type, x, y, ...extra });
  }

  async drag(sx, sy, ex, ey, steps = 8) {
    await this.mouse("mouseMoved", sx, sy, { button: "none", buttons: 0 });
    await this.mouse("mousePressed", sx, sy, { button: "left", buttons: 1, clickCount: 1 });
    for (let i = 1; i <= steps; i += 1) {
      await this.mouse("mouseMoved", sx + ((ex - sx) * i) / steps, sy + ((ey - sy) * i) / steps, {
        button: "left",
        buttons: 1,
      });
      await sleep(20);
    }
    await this.mouse("mouseReleased", ex, ey, { button: "left", buttons: 0, clickCount: 1 });
  }

  async dblclick(x, y) {
    await this.mouse("mouseMoved", x, y, { button: "none", buttons: 0 });
    for (const clickCount of [1, 2]) {
      await this.mouse("mousePressed", x, y, { button: "left", buttons: 1, clickCount });
      await this.mouse("mouseReleased", x, y, { button: "left", buttons: 0, clickCount });
      await sleep(80);
    }
  }

  async key(key, code, vk) {
    const base = { key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk };
    const printable = key.length === 1 ? { text: key, unmodifiedText: key } : {};
    await this.send("Input.dispatchKeyEvent", { type: "keyDown", ...base, ...printable });
    await this.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
  }

  async shot(file, clip) {
    const { data } = await this.send("Page.captureScreenshot", {
      format: "png",
      ...(clip ? { clip: { ...clip, scale: 1 } } : {}),
    });
    await writeFile(file, Buffer.from(data, "base64"));
  }
}

async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", reject);
  });
  const cdp = new CDP(ws);
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  return cdp;
}

const sceneOf = (type) => `(() => {
  const api = window.__boardsApi;
  const elements = api.getSceneElements();
  const shape = elements.find((el) => el.type === ${JSON.stringify(type)} && !el.isDeleted);
  const arrow = elements.find((el) => el.type === "arrow" && !el.isDeleted);
  const tap = arrow?.points?.at(-1);
  const end = tap && { x: arrow.x + tap[0], y: arrow.y + tap[1] };
  return {
    shape: shape && {
      id: shape.id, type: shape.type, x: shape.x, y: shape.y, width: shape.width, height: shape.height,
      angle: shape.angle, roundness: shape.roundness,
    },
    arrow: arrow && {
      id: arrow.id, x: arrow.x, y: arrow.y, points: arrow.points, end,
      binding: arrow.endBinding, pin: arrow.customData?.arrowPin,
    },
    selected: api.getAppState().selectedElementIds,
  };
})()`;

/** scene point -> viewport point, with the board scrolled to 0,0 and zoom 1 */
const toScreen = (point, rect) => ({ x: rect.left + point.x, y: rect.top + point.y });

async function canvasRect(cdp) {
  return cdp.eval(
    `(() => { const r = document.querySelector(".canvas")?.getBoundingClientRect(); return r && { left: r.left, top: r.top, width: r.width, height: r.height }; })()`,
  );
}

function report(type, failures, cdp) {
  return { type, failures };
}

function assertClose(label, actual, expected, tolerance, failures) {
  const dx = actual.x - expected.x;
  const dy = actual.y - expected.y;
  const distance = Math.hypot(dx, dy);
  if (distance > tolerance) {
    failures.push(`${label}: expected (${expected.x}, ${expected.y}), got (${actual.x}, ${actual.y}), off by ${distance.toFixed(2)} px`);
  }
  return distance;
}

async function selectOnly(cdp, id) {
  await cdp.eval(`(() => {
    window.__boardsApi.updateScene({
      appState: { selectedElementIds: { [${JSON.stringify(id)}]: true }, selectedGroupIds: {}, editingGroupId: null },
      captureUpdate: "NEVER",
    });
  })()`);
  await sleep(200);
}

async function rotateBy(cdp, shape, degrees, rect) {
  const cx = shape.x + shape.width / 2;
  const cy = shape.y + shape.height / 2;
  const grab = toScreen({ x: cx, y: shape.y - 22 }, rect);
  const radius = Math.hypot(grab.x - (rect.left + cx), grab.y - (rect.top + cy));
  const from = -Math.PI / 2;
  const to = from + (degrees * Math.PI) / 180;
  await cdp.mouse("mouseMoved", grab.x, grab.y, { button: "none", buttons: 0 });
  await cdp.mouse("mousePressed", grab.x, grab.y, { button: "left", buttons: 1, clickCount: 1 });
  await sleep(120);
  for (let i = 1; i <= 12; i += 1) {
    const angle = from + ((to - from) * i) / 12;
    await cdp.mouse(
      "mouseMoved",
      rect.left + cx + Math.cos(angle) * radius,
      rect.top + cy + Math.sin(angle) * radius,
      { button: "left", buttons: 1 },
    );
    await sleep(25);
  }
  const end = from + (to - from);
  await cdp.mouse(
    "mouseReleased",
    rect.left + cx + Math.cos(end) * radius,
    rect.top + cy + Math.sin(end) * radius,
    { button: "left", buttons: 0, clickCount: 1 },
  );
  await sleep(500);
}

async function openBoard(cdp, url) {
  await cdp.send("Page.navigate", { url });
  await cdp.waitFor(
    `!!window.__boardsApi && !!document.querySelector(".App-toolbar") && !document.body.textContent.includes("กำลังโหลดกระดาน")`,
  );
  await cdp.eval(
    `window.__boardsApi.updateScene({ appState: { scrollX: 0, scrollY: 0, zoom: { value: 1 } }, captureUpdate: "NEVER" })`,
  );
  await sleep(300);
}

async function runShape({ type, cdp, base }) {
  const spec = SHAPES[type];
  const failures = [];
  const board = `pin-${type}-${Date.now()}`;
  await fetch(`${base}/api/boards`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: board }),
  });
  const url = `${base}/b/${board}`;
  await openBoard(cdp, url);
  const rect = await canvasRect(cdp);

  await cdp.drag(700, 150, 701, 150, 1);
  await cdp.key(spec.key, spec.code, spec.vk);
  await cdp.drag(300, 260, 520, 420, 10);
  await sleep(300);
  await cdp.key("a", "KeyA", 65);
  await sleep(250);
  const tool = await cdp.eval("window.__boardsApi.getAppState().activeTool.type");
  if (tool !== "arrow") throw new Error(`arrow tool did not become active (${tool})`);
  const initial = (await cdp.eval(sceneOf(spec.type))).shape;
  const target = attachPoint(type, initial);
  await cdp.drag(250, 180, rect.left + target.x, rect.top + target.y, 10);
  await cdp.waitFor(`window.__boardsApi.getSceneElements().some((el) => el.type === "arrow")`, 5000);
  await cdp.key("v", "KeyV", 86);
  try {
    await cdp.waitFor(`window.__boardsApi.getSceneElements().some((el) => el.type === "arrow" && el.customData?.arrowPin?.end)`, 4000);
  } catch {
    /* reported below with the rest of the assertions */
  }

  let scene = await cdp.eval(sceneOf(spec.type));
  if (!scene.arrow?.binding) failures.push("arrow was not bound to the shape");
  if (!scene.arrow?.pin?.end) failures.push("no pin stored on the arrow");
  assertClose("attach tip", scene.arrow.end, target, TIP_TOLERANCE, failures);
  if (!isPointOnOutline(initial, scene.arrow.end.x, scene.arrow.end.y, 0.75)) {
    failures.push("attach tip is not on the shape outline");
  }
  const initialPin = scene.arrow.pin?.end;
  await cdp.shot(`${SHOTS}/${type}-attach.png`);
  if (!initialPin) {
    return report(spec.type, [...failures, "attach pass did not store a pin"], cdp);
  }

  // Move the shape 120 px to the right.
  await selectOnly(cdp, scene.shape.id);
  // Grab the shape away from the arrow's line (a point on the arrow would be
  // the top hit target and would drag the arrow instead).
  const grabX = rect.left + initial.x + initial.width * 0.2;
  const grabY = rect.top + initial.y + initial.height / 2;
  await cdp.drag(grabX, grabY, grabX + 120, grabY, 10);
  await sleep(600);
  scene = await cdp.eval(sceneOf(spec.type));
  const moved = scene.shape;
  const movedTarget = { x: target.x + (moved.x - initial.x), y: target.y + (moved.y - initial.y) };
  assertClose("tip after move", scene.arrow.end, movedTarget, TIP_TOLERANCE, failures);
  if (scene.arrow.pin?.end && Math.hypot(scene.arrow.pin.end.u - initialPin.u, scene.arrow.pin.end.v - initialPin.v) > 1e-6) {
    failures.push("pin changed while the shape moved");
  }

  // Rotate the shape 30 degrees around its centre.
  await rotateBy(cdp, moved, 30, rect);
  scene = await cdp.eval(sceneOf(spec.type));
  const rotated = scene.shape;
  const rotatedTarget = pointFromPin(rotated, scene.arrow.pin.end);
  assertClose("tip after rotate", scene.arrow.end, rotatedTarget, TIP_TOLERANCE, failures);
  const pinAfterRotate = pinFromPoint(rotated, scene.arrow.end.x, scene.arrow.end.y);
  if (Math.hypot(pinAfterRotate.u - scene.arrow.pin.end.u, pinAfterRotate.v - scene.arrow.pin.end.v) > 0.01) {
    failures.push("pin no longer names the tip's outline point after rotation");
  }
  await cdp.shot(`${SHOTS}/${type}-rotated.png`);

  // Drag the arrow's free end; the bound tip must not slide. A plain press on
  // an arrow body moves the whole arrow (and unbinds it), so enter point
  // editing first. A real click on the arrow sets selectedLinearElement; a
  // synthetic double-click cannot be used because its first click toggles the
  // selection off before the dblclick handler runs.
  const arrow = scene.arrow;
  // Excalidraw enters linear-element point editing from a selected arrow via
  // Cmd/Ctrl+Enter (App.tsx keydown handler). Cmd+Enter then turns
  // that into editingLinearElement, and only then does handlePointerDown run
  // its point hit test.
  await cdp.mouse("mousePressed", rect.left + arrow.x + 4, rect.top + arrow.y + 4, { button: "left", buttons: 1, clickCount: 1 });
  await cdp.mouse("mouseReleased", rect.left + arrow.x + 4, rect.top + arrow.y + 4, { button: "left", buttons: 0, clickCount: 1 });
  await sleep(250);
  await cdp.send("Input.dispatchKeyEvent", {
    type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, modifiers: 4,
  });
  await cdp.send("Input.dispatchKeyEvent", {
    type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, modifiers: 4,
  });
  await sleep(500);
  const editing = await cdp.eval("window.__boardsApi.getAppState().editingLinearElement?.elementId ?? null");
  if (editing !== arrow.id) {
    failures.push(`could not enter arrow point editing (got ${editing})`);
    return report(spec.type, failures, cdp);
  }
  const sx = rect.left + arrow.x;
  const sy = rect.top + arrow.y;
  await cdp.mouse("mouseMoved", sx, sy, { button: "none", buttons: 0 });
  await cdp.mouse("mousePressed", sx, sy, { button: "left", buttons: 1, clickCount: 1 });
  for (let i = 1; i <= 10; i += 1) {
    await cdp.mouse("mouseMoved", sx - 9 * i, sy - 10 * i, { button: "left", buttons: 1 });
    await sleep(20);
  }
  await cdp.mouse("mouseReleased", sx - 90, sy - 100, { button: "left", buttons: 0, clickCount: 1 });
  await sleep(300);
  await cdp.key("Escape", "Escape", 27);
  await sleep(700);
  scene = await cdp.eval(sceneOf(spec.type));
  assertClose("tip after dragging the free end", scene.arrow.end, rotatedTarget, TIP_TOLERANCE, failures);
  if (Math.hypot(scene.arrow.pin.end.u - pinAfterRotate.u, scene.arrow.pin.end.v - pinAfterRotate.v) > 1e-6) {
    failures.push("pin changed while the free end moved");
  }

  // Reload: the pin and the tip come back from storage.
  await cdp.send("Page.reload");
  await sleep(400);
  await cdp.waitFor(`!!window.__boardsApi && !!document.querySelector(".App-toolbar")`);
  await sleep(800);
  scene = await cdp.eval(sceneOf(spec.type));
  assertClose("tip after reload", scene.arrow.end, rotatedTarget, TIP_TOLERANCE, failures);
  if (Math.abs(scene.shape.angle - rotated.angle) > 0.001) failures.push("rotation angle not persisted");
  await cdp.shot(`${SHOTS}/${type}-reloaded.png`);

  // A second tab of the same board sees the same tip.
  const tab = await (await fetch(`http://127.0.0.1:${cdp.__chromePort}/json/new?${encodeURIComponent(url)}`, { method: "PUT" })).json();
  const other = await connect(tab.webSocketDebuggerUrl);
  await cdp.send("Network.enable");
  await other.send("Network.enable");
  await openBoard(other, url);
  await sleep(900);
  const seen = await other.eval(sceneOf(spec.type));
  assertClose("tip in the second tab", seen.arrow.end, rotatedTarget, TIP_TOLERANCE, failures);

  // Idle traffic: no client frame may go out for 15 s across both tabs.
  let sent = 0;
  const count = () => {
    sent += 1;
  };
  cdp.on("Network.webSocketFrameSent", count);
  other.on("Network.webSocketFrameSent", count);
  await sleep(15000);
  cdp.events.get("Network.webSocketFrameSent")?.delete(count);
  other.events.get("Network.webSocketFrameSent")?.delete(count);
  if (sent !== 0) failures.push(`${sent} WebSocket frames sent while idle`);

  await cdp.shot(`${SHOTS}/${type}-reference-match.png`);
  await fetch(`http://127.0.0.1:${cdp.__chromePort}/json/close/${tab.id}`);

  other.ws.close();
  return { failures, board };
}

async function main() {
  const only = process.argv[2];
  const types = only ? [only] : Object.keys(SHAPES);
  for (const type of types) {
    if (!SHAPES[type]) throw new Error(`unknown shape ${type}`);
  }
  await mkdir(SHOTS, { recursive: true });

  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "pin-data-"));
  const galleryDir = await mkdtemp(path.join(os.tmpdir(), "pin-gallery-"));
  await writeFile(path.join(galleryDir, "index.html"), "<!doctype html>");
  const server = spawn(process.execPath, [path.join(ROOT, "app", "server.mjs")], {
    env: {
      ...process.env,
      PORT: String(port),
      DATA_DIR: dataDir,
      GALLERY_DIR: galleryDir,
      APP_DIR: path.join(ROOT, "app", "dist"),
      GALLERY_BUILD: "",
    },
    stdio: "ignore",
  });

  const chromePort = await freePort();
  const profile = await mkdtemp(path.join(os.tmpdir(), "pin-chrome-"));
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

  let cdp;
  const results = [];
  try {
    for (let i = 0; i < 100; i += 1) {
      try {
        if ((await fetch(`${base}/api/health`)).ok) break;
      } catch {
        /* booting */
      }
      await sleep(100);
    }
    let targets;
    for (let i = 0; i < 100; i += 1) {
      try {
        targets = await (await fetch(`http://127.0.0.1:${chromePort}/json/list`)).json();
        if (targets.length) break;
      } catch {
        /* booting */
      }
      await sleep(100);
    }
    cdp = await connect(targets.find((target) => target.type === "page").webSocketDebuggerUrl);
    cdp.__chromePort = chromePort;
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });

    for (const type of types) {
      console.log(`== ${type}`);
      let result;
      try {
        result = await runShape({ type, cdp, base });
      } catch (error) {
        result = { board: `${type}-probe`, failures: [`threw: ${error.message}`] };
      }
      results.push({ type, ...result });
      for (const failure of result.failures) console.log(`  FAIL ${failure}`);
      if (!result.failures.length) console.log("  ok");
      await fetch(`${base}/api/boards/${encodeURIComponent(result.board)}`, { method: "DELETE" });
    }
  } finally {
    try {
      cdp?.ws.close();
    } catch {
      /* already closed */
    }
    chrome.kill("SIGTERM");
    server.kill("SIGTERM");
    await sleep(300);
    await rm(dataDir, { recursive: true, force: true });
    await rm(galleryDir, { recursive: true, force: true });
    await rm(profile, { recursive: true, force: true });
  }

  const failed = results.filter((result) => result.failures.length);
  console.log(
    failed.length
      ? `FAILED: ${failed.map((result) => result.type).join(", ")}`
      : `PASS: ${results.map((result) => result.type).join(", ")}`,
  );
  console.log(`screenshots: ${SHOTS}`);
  process.exitCode = failed.length ? 1 : 0;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
