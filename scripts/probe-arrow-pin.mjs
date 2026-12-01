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
/** Uncaught page exceptions and console errors, printed with the report. */
const PAGE_ERRORS = [];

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
  cdp.on("Runtime.exceptionThrown", (params) => {
    const detail = params.exceptionDetails;
    const text = detail?.exception?.description || detail?.text || "unknown exception";
    PAGE_ERRORS.push(text.split("\n")[0]);
  });
  cdp.on("Runtime.consoleAPICalled", (params) => {
    if (params.type !== "error") return;
    const text = (params.args || []).map((arg) => arg.value ?? arg.description ?? "").join(" ").slice(0, 200);
    PAGE_ERRORS.push(`console.error: ${text}`);
  });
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

/**
 * The table on the board: its outer box (the frame element, or the union of
 * its cells when the frame has not been written yet) and the y of the first
 * inner row line, which is the inner edge the magnet must ignore.
 */
const tableShape = `(() => {
  const els = window.__boardsApi.getSceneElements();
  const cells = els.filter((el) => el.customData?.grid && el.customData?.r != null && !el.isDeleted);
  const frame = els.find((el) => el.customData?.grid && el.customData?.frame === true && !el.isDeleted);
  if (!cells.length) return null;
  const box = frame
    ? { x: frame.x, y: frame.y, width: frame.width, height: frame.height }
    : {
        x: Math.min(...cells.map((el) => el.x)),
        y: Math.min(...cells.map((el) => el.y)),
        width: Math.max(...cells.map((el) => el.x + el.width)) - Math.min(...cells.map((el) => el.x)),
        height: Math.max(...cells.map((el) => el.y + el.height)) - Math.min(...cells.map((el) => el.y)),
      };
  const rows = [...new Set(cells.map((el) => el.customData.r))].sort((a, b) => a - b);
  const firstRow = cells.filter((el) => el.customData.r === rows[0]);
  const dividerY = Math.max(...firstRow.map((el) => el.y + el.height));
  return { box, dividerY, framed: !!frame };
})()`;

/**
 * Insert a table the way a person does: the tools menu row, then the panel
 * button. Returns null when either is missing.
 */
async function insertTable(cdp, sleepMs) {
  const spot = await cdp.eval(`(() => {
    const button = document.querySelector(".tools-more");
    if (!button) return null;
    const r = button.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  if (!spot) return null;
  await cdp.mouse("mouseMoved", spot.x, spot.y, { button: "none", buttons: 0 });
  await cdp.mouse("mousePressed", spot.x, spot.y, { button: "left", buttons: 1, clickCount: 1 });
  await cdp.mouse("mouseReleased", spot.x, spot.y, { button: "left", buttons: 0, clickCount: 1 });
  await sleepMs(400);
  const opened = await cdp.eval(`!!document.querySelector(".tools-more-menu")`);

  const picked = await cdp.eval(`(() => {
    const row = [...document.querySelectorAll(".tools-more-row")]
      .find((b) => b.querySelector(".tools-more-label")?.textContent === "สร้างตาราง");
    if (!row) return false;
    row.click();
    return true;
  })()`);

  if (!picked) return null;
  await sleepMs(500);

  const inserted = await cdp.eval(`(() => {
    const button = document.querySelector(".panel.open .panel-body > button.btn.wide");
    if (!button) return false;
    button.click();
    return true;
  })()`);

  if (!inserted) return null;
  await sleepMs(900);
  return cdp.eval(tableShape);


}

/* ------------------------------------------------------------ the magnet */

const MAGNET_SHOTS = "/tmp/fix-magnet3";
const MAGNET_IDLE_MS = 15000;

function expectPoint(label, actual, expected, failures, tolerance = TIP_TOLERANCE) {
  if (!actual || !Number.isFinite(actual.x) || !Number.isFinite(actual.y)) {
    failures.push(`${label}: no usable point (${JSON.stringify(actual)})`);
    return Infinity;
  }
  const off = Math.hypot(actual.x - expected.x, actual.y - expected.y);
  if (!(off <= tolerance)) {
    failures.push(
      `${label}: expected (${expected.x.toFixed(2)}, ${expected.y.toFixed(2)}), got (${actual.x.toFixed(2)}, ${actual.y.toFixed(2)}), off by ${off.toFixed(2)} px`,
    );
  }
  return off;
}

/** What the page shows while an arrow end is dragged: tip, dot, bindings. */
const magnetScene = `(() => {
  const api = window.__boardsApi;
  const state = api.getAppState();
  const draft = state.newElement;
  const draftTip = draft?.points?.length
    ? { x: draft.x + draft.points.at(-1)[0], y: draft.y + draft.points.at(-1)[1] }
    : null;
  const arrow = api.getSceneElements().filter((el) => el.type === "arrow" && !el.isDeleted).at(-1);
  const tip = arrow?.points?.length ? { x: arrow.x + arrow.points.at(-1)[0], y: arrow.y + arrow.points.at(-1)[1] } : null;
  const root = document.querySelector(".arrow-magnet");
  const shown = root ? getComputedStyle(root).display !== "none" : false;
  const place = (node) => node && { left: parseFloat(node.style.left), top: parseFloat(node.style.top), shown: node.style.display !== "none" };
  return {
    zoom: state.zoom?.value ?? 1,
    offsetLeft: state.offsetLeft ?? 0,
    offsetTop: state.offsetTop ?? 0,
    draftTip,
    tip,
    binding: arrow?.endBinding ?? null,
    pin: arrow?.customData?.arrowPin?.end ?? null,
    shown,
    dot: place(root?.querySelector(".arrow-magnet-dot")),
    ring: place(root?.querySelector(".arrow-magnet-ring")),
    roots: document.querySelectorAll(".arrow-magnet").length,
  };
})()`;

/**
 * How much of a drawn stroke lands around these scene points, so a check can
 * prove the arrow is *painted* at the magnet and not only stored in appState.
 * `ink` is the darkest, most opaque pixel in a 5x5 box (0 on the blank board,
 * ~225 on the stroke).
 */
const canvasInk = (points) => `(() => {
  const api = window.__boardsApi;
  const state = api.getAppState();
  const zoom = state.zoom?.value ?? 1;
  // Every layer of the editor is sampled: the scene lives on
  // \`excalidraw__canvas\`, or on the static canvas while a linear element is
  // being edited. Ink is alpha weighted by darkness, so the opaque white
  // background reads as empty while a dark stroke reads as full ink.
  const layers = [...document.querySelectorAll("canvas")]
    .filter((el) => (el.className || "").split(/\\s+/).includes("excalidraw__canvas"))
    .map((canvas) => ({ canvas, ctx: canvas.getContext("2d") }))
    .filter((layer) => layer.ctx);
  if (!layers.length) return null;
  return ${JSON.stringify(points)}.map(([x, y]) => {
    let ink = 0;
    for (const { canvas, ctx } of layers) {
      const box = canvas.getBoundingClientRect();
      const dpr = box.width ? canvas.width / box.width : 1;
      const px = Math.round(((x + (state.scrollX ?? 0)) * zoom + (state.offsetLeft ?? 0)) * dpr);
      const py = Math.round(((y + (state.scrollY ?? 0)) * zoom + (state.offsetTop ?? 0)) * dpr);
      for (let dx = -2; dx <= 2; dx += 1) {
        for (let dy = -2; dy <= 2; dy += 1) {
          const [r, g, b, a] = ctx.getImageData(px + dx, py + dy, 1, 1).data;
          ink = Math.max(ink, Math.round((a * (255 - (0.299 * r + 0.587 * g + 0.114 * b))) / 255));
        }
      }
    }
    return { x, y, ink };
  });
})()`;

/**
 * Where the tip should land for a shape, plus the pointer that asks for it:
 * `at` is the outline point, `normal` the way out, `pin` the anchor (if any).
 */
function magnetCases(type, shape) {
  const { x, y, width: w, height: h } = shape;
  if (type === "rectangle") {
    return {
      edge: { at: { x: x + w, y: y + h * 0.375 }, normal: { x: 1, y: 0 } },
      corner: { at: { x: x + w, y }, normal: { x: Math.SQRT1_2, y: -Math.SQRT1_2 }, pin: { u: 1, v: 0 } },
    };
  }
  if (type === "diamond") {
    return {
      edge: { at: { x: x + w * 0.75, y: y + h * 0.75 }, normal: { x: 0.555, y: 0.833 } },
      corner: { at: { x: x + w / 2, y }, normal: { x: 0, y: -1 }, pin: { u: 0.5, v: 0 } },
    };
  }
  return {
    edge: { at: { x: x + w, y: y + h / 2 }, normal: { x: 1, y: 0 } },
    corner: { at: { x: x + w, y: y + h / 2 }, normal: { x: 1, y: 0 }, pin: { u: 1, v: 0.5 } },
  };
}

/**
 * The live magnet: a dragged arrow end has to sit on the outline (dot shown)
 * before it is released, and the release has to pin it there. Every landing
 * point is computed with the same pin helpers the app uses, and every gesture
 * is a real mouse drag.
 */
async function runMagnet({ cdp, base }) {
  const failures = [];
  const notes = [];
  const boards = [];
  const sleepMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  const newBoard = async (name) => {
    await fetch(`${base}/api/boards`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name }),
    });
    boards.push(name);
    return `${base}/b/${name}`;
  };

  const setZoom = async (zoom) => {
    await cdp.eval(
      `window.__boardsApi.updateScene({ appState: { scrollX: 0, scrollY: 0, zoom: { value: ${zoom} } }, captureUpdate: "NEVER" })`,
    );
    await sleepMs(250);
  };

  /** Drop the arrows of the previous case; the shape stays. */
  const clearArrows = async () => {
    await cdp.eval(`(() => {
      const api = window.__boardsApi;
      api.updateScene({
        elements: api.getSceneElements().filter((el) => el.type !== "arrow"),
        appState: { selectedElementIds: {}, selectedGroupIds: {}, editingLinearElement: null, newElement: null },
        captureUpdate: "NEVER",
      });
    })()`);
    await sleepMs(220);
  };

  /** A real mouse drag that stops `holdMs` before the release. */
  const dragAndHold = async (from, to, holdMs = 220, steps = 8) => {
    await cdp.mouse("mouseMoved", from.x, from.y, {
      button: "none",
      buttons: 0,
      ...(dragAndHold.modifiers ? { modifiers: dragAndHold.modifiers } : {}),
    });
    /* Excalidraw duplicates on drag when Alt is down at the press, so it has to be sent here too. */
    await cdp.mouse("mousePressed", from.x, from.y, {
      button: "left",
      buttons: 1,
      clickCount: 1,
      ...(dragAndHold.modifiers ? { modifiers: dragAndHold.modifiers } : {}),
    });
    for (let i = 1; i <= steps; i += 1) {
      await cdp.mouse("mouseMoved", from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps, {
        button: "left",
        buttons: 1,
        ...(dragAndHold.modifiers ? { modifiers: dragAndHold.modifiers } : {}),
      });
      await sleepMs(25);
    }
    await sleepMs(holdMs);
  };

  const focus = async () => {
    await cdp.mouse("mouseMoved", 700, 150, { button: "none", buttons: 0 });
    await cdp.mouse("mousePressed", 700, 150, { button: "left", buttons: 1, clickCount: 1 });
    await cdp.mouse("mouseReleased", 700, 150, { button: "left", buttons: 0, clickCount: 1 });
    await sleepMs(150);
  };

  try {
    for (const type of Object.keys(SHAPES)) {
      for (const zoom of [1, 2]) {
        const spec = SHAPES[type];
        const tag = `${type}@${zoom}x`;
        const board = `magnet-${type}-${zoom}x-${Date.now()}`;
        await openBoard(cdp, await newBoard(board));
        const rect = await canvasRect(cdp);
        await focus();
        await cdp.key(spec.key, spec.code, spec.vk);
        await cdp.drag(rect.left + 300, rect.top + 260, rect.left + 520, rect.top + 420, 10);
        await sleepMs(300);
        const shape = await cdp.eval(`(() => {
          const el = window.__boardsApi.getSceneElements().find((el) => el.type === ${JSON.stringify(spec.type)} && !el.isDeleted);
          return el && { id: el.id, type: el.type, x: el.x, y: el.y, width: el.width, height: el.height, angle: el.angle, roundness: el.roundness };
        })()`);
        if (!shape) {
          failures.push(`${tag}: the shape was not created`);
          continue;
        }
        await setZoom(zoom);
        const cases = magnetCases(type, shape);
        const start = { x: rect.left + 250 * zoom, y: rect.top + 180 * zoom };
        const toClient = (point) => ({ x: rect.left + point.x * zoom, y: rect.top + point.y * zoom });

        for (const kind of ["edge", "corner"]) {
          const target = cases[kind];
          const distance = kind === "edge" ? 20 : 8;
          const raw = {
            x: target.at.x + (target.normal.x * distance) / zoom,
            y: target.at.y + (target.normal.y * distance) / zoom,
          };
          const pin = target.pin ?? pinFromPoint(shape, target.at.x, target.at.y);
          const landing = pointFromPin(shape, pin);
          const expected = { x: landing[0], y: landing[1] };
          const rawClient = toClient(raw);

          await clearArrows();
          await cdp.key("a", "KeyA", 65);
          await sleepMs(150);
          await dragAndHold(start, rawClient, 340);
          const mid = await cdp.eval(magnetScene);
          const label = `${tag} ${kind}`;
          expectPoint(`${label}: tip while dragging`, mid?.draftTip, expected, failures);
          if (!mid?.shown) failures.push(`${label}: no snap mark while dragging`);
          if (mid?.roots !== 1) failures.push(`${label}: expected one magnet overlay, found ${mid?.roots}`);
          const dotExpected = {
            x: expected.x * zoom + mid.offsetLeft - rect.left,
            y: expected.y * zoom + mid.offsetTop - rect.top,
          };
          expectPoint(`${label}: dot position`, mid?.dot && { x: mid.dot.left, y: mid.dot.top }, dotExpected, failures);
          const ring = Boolean(mid?.ring?.shown);
          if (kind === "corner" && !ring) failures.push(`${label}: anchor ring missing on the corner`);
          if (kind === "edge" && ring) failures.push(`${label}: anchor ring shown on a plain edge`);
          await cdp.shot(`${MAGNET_SHOTS}/${type}-${zoom}x-${kind}-dragging.png`);

          await cdp.mouse("mouseReleased", rawClient.x, rawClient.y, { button: "left", buttons: 0, clickCount: 1 });
          await sleepMs(500);
          const after = await cdp.eval(magnetScene);
          expectPoint(`${label}: tip after release`, after?.tip, expected, failures);
          if (after?.binding?.elementId !== shape.id) failures.push(`${label}: release did not bind to the shape`);
          if (!after?.pin) failures.push(`${label}: release stored no pin`);
          if (after?.shown) failures.push(`${label}: snap mark still showing after release`);
          await cdp.shot(`${MAGNET_SHOTS}/${type}-${zoom}x-${kind}-released.png`);
          notes.push(`${label} ok at (${expected.x.toFixed(1)}, ${expected.y.toFixed(1)})`);
        }
      }
    }

    /* The remaining rules, all on one fresh rectangle. */
    const board = `magnet-rules-${Date.now()}`;
    await openBoard(cdp, await newBoard(board));
    const rect = await canvasRect(cdp);
    await focus();
    await cdp.key("r", "KeyR", 82);
    await cdp.drag(rect.left + 300, rect.top + 260, rect.left + 520, rect.top + 420, 10);
    await sleepMs(300);
    const shape = await cdp.eval(`(() => {
      const el = window.__boardsApi.getSceneElements().find((el) => el.type === "rectangle" && !el.isDeleted);
      return el && { id: el.id, x: el.x, y: el.y, width: el.width, height: el.height, angle: el.angle, roundness: el.roundness };
    })()`);
    const start = { x: rect.left + 250, y: rect.top + 180 };
    const edgeX = shape.x + shape.width;
    const onEdge = { x: edgeX, y: 320 };
    const offEdge = (out) => ({ x: rect.left + edgeX + out, y: rect.top + 320 });
    const approach = { x: rect.left + 720, y: rect.top + 320 };

    // Approach in 20 px steps from 200 screen px out: only the last step enters
    // the capture, so the pull animation starts where the probe can sample it.
    await clearArrows();
    await cdp.key("a", "KeyA", 65);
    await sleepMs(150);
    const caughtPoint = offEdge(40);
    await dragAndHold(approach, caughtPoint, 0, 8);
    const started = Date.now();
    const samples = [];
    for (let i = 0; i < 10; i += 1) {
      await sleepMs(12);
      const frame = await cdp.eval(magnetScene);
      samples.push({ at: Date.now() - started, x: frame?.draftTip?.x, shown: frame?.shown });
    }
    const caught = await cdp.eval(magnetScene);
    if (!caught?.shown) failures.push("40 px away: no snap mark while dragging");
    const dotExpected = { x: edgeX + (caught?.offsetLeft || 0) - rect.left, y: 320 + (caught?.offsetTop || 0) - rect.top };
    expectPoint("40 px away: dot on the outline", caught?.dot && { x: caught.dot.left, y: caught.dot.top }, dotExpected, failures);
    const rawX = edgeX + 40;
    const nearest = samples.reduce((best, sample) => (Math.abs(sample.at - 40) < Math.abs(best.at - 40) ? sample : best), samples[0]);
    if (!(nearest && nearest.x > edgeX + TIP_TOLERANCE && nearest.x < rawX - TIP_TOLERANCE)) {
      failures.push(`pull animation: the ~40 ms frame is not between the pointer and the outline (${nearest ? `${nearest.x?.toFixed(1)} at ${nearest.at} ms` : "no sample"})`);
    }
    notes.push(`pull animation: ${samples.map((sample) => `${sample.at}ms ${Number.isFinite(sample.x) ? (sample.x - edgeX).toFixed(1) : "?"}`).join(" / ")}`);
    await sleepMs(Math.max(0, 170 - (Date.now() - started)));
    const landed = await cdp.eval(magnetScene);
    expectPoint("pull animation: on the outline after 150 ms", landed?.draftTip, onEdge, failures);
    /* 15 px past the outline is empty unless the drawn shaft reaches the magnet:
       the pointer is 40 px out, so ink there can only be the pulled arrow. */
    const landedInk = await cdp.eval(canvasInk([[edgeX + 15, 320]]));
    if (!(landedInk?.[0]?.ink > 40)) {
      failures.push(`pull animation: the canvas draws no shaft 15 px past the outline (${JSON.stringify(landedInk?.[0])})`);
    }
    notes.push(`canvas ink 15 px past the outline while held: ${landedInk?.[0]?.ink ?? "?"}`);

    // Hysteresis: 60 screen px out still holds, 80 px out lets go.
    await cdp.mouse("mouseMoved", offEdge(60).x, offEdge(60).y, { button: "left", buttons: 1 });
    await sleepMs(90);
    const held = await cdp.eval(magnetScene);
    expectPoint("hysteresis: still snapped 60 px out", held?.draftTip, onEdge, failures);
    if (!held?.shown) failures.push("hysteresis: no snap mark 60 px out");
    await cdp.mouse("mouseMoved", offEdge(80).x, offEdge(80).y, { button: "left", buttons: 1 });
    await sleepMs(90);
    const letGo = await cdp.eval(magnetScene);
    expectPoint("hysteresis: released at 80 px", letGo?.draftTip, { x: edgeX + 80, y: 320 }, failures);
    if (letGo?.shown) failures.push("hysteresis: snap mark still shown 80 px out");
    const letGoInk = await cdp.eval(canvasInk([[edgeX + 15, 320]]));
    if (letGoInk?.[0]?.ink > 40) {
      failures.push(`hysteresis: the canvas still draws the shaft 15 px past the outline 80 px out (${JSON.stringify(letGoInk?.[0])})`);
    }
    await cdp.mouse("mouseReleased", offEdge(80).x, offEdge(80).y, { button: "left", buttons: 0, clickCount: 1 });
    await sleepMs(500);
    const letGoAfter = await cdp.eval(magnetScene);
    if (letGoAfter?.binding) failures.push("hysteresis: the release at 80 px still bound the arrow end");
    if (letGoAfter?.pin) failures.push("hysteresis: the release at 80 px still stored a pin");

    // The three frames of one pull: catch, mid-flight, landed.
    await clearArrows();
    await cdp.key("a", "KeyA", 65);
    await sleepMs(150);
    await dragAndHold(approach, caughtPoint, 0, 8);
    await cdp.shot(`${MAGNET_SHOTS}/engage-1.png`);
    await sleepMs(35);
    await cdp.shot(`${MAGNET_SHOTS}/engage-2.png`);
    await sleepMs(130);
    await cdp.shot(`${MAGNET_SHOTS}/engage-3.png`);
    await cdp.mouse("mouseReleased", caughtPoint.x, caughtPoint.y, { button: "left", buttons: 0, clickCount: 1 });
    await sleepMs(400);

    // Releasing 35 ms into the pull still pins the exact outline point.
    await clearArrows();
    await cdp.key("a", "KeyA", 65);
    await sleepMs(150);
    await dragAndHold(approach, caughtPoint, 0, 8);
    await sleepMs(35);
    await cdp.mouse("mouseReleased", caughtPoint.x, caughtPoint.y, { button: "left", buttons: 0, clickCount: 1 });
    await sleepMs(600);
    const cut = await cdp.eval(magnetScene);
    expectPoint("release mid-pull: tip on the outline", cut?.tip, onEdge, failures);
    if (cut?.binding?.elementId !== shape.id) failures.push("release mid-pull: the release did not bind to the shape");
    if (!cut?.pin) failures.push("release mid-pull: the release stored no pin");
    if (cut?.shown) failures.push("release mid-pull: snap mark still showing after release");

    // The pointer crosses the outline into the shape: the tip stays on the edge.
    await clearArrows();
    await cdp.key("a", "KeyA", 65);
    await sleepMs(150);
    const insideFrom = { x: rect.left + edgeX + 120, y: rect.top + 300 };
    const insideTo = { x: rect.left + edgeX - 30, y: rect.top + 340 };
    await dragAndHold(insideFrom, insideTo, 160, 6);
    const insideEdge = { x: edgeX, y: 340 };
    const inside = await cdp.eval(magnetScene);
    expectPoint("30 px inside: tip on the outline", inside?.draftTip, insideEdge, failures);
    if (!inside?.shown) failures.push("30 px inside: no snap mark while dragging");
    await cdp.shot(`${MAGNET_SHOTS}/inside-30px-dragging.png`);
    await cdp.mouse("mouseReleased", insideTo.x, insideTo.y, { button: "left", buttons: 0, clickCount: 1 });
    await sleepMs(500);
    const insideAfter = await cdp.eval(magnetScene);
    notes.push(`inside state: ${JSON.stringify(await cdp.eval(`(() => { const s = window.__boardsApi.getAppState(); return { tool: s.activeTool?.type, newElement: s.newElement?.type ?? null, dragging: s.draggingElement?.type ?? null, editingLinear: s.editingLinearElement?.elementId ?? null, selectedLinear: s.selectedLinearElement?.elementId ?? null, multi: s.multiElement?.id ?? null, arrows: window.__boardsApi.getSceneElements().filter((el) => el.type === "arrow").map((el) => ({ p0: el.points?.[0], last: el.points?.at(-1), bind: el.endBinding?.elementId ?? null, start: el.startBinding?.elementId ?? null })) }; })()`))}`);
    expectPoint("30 px inside: tip after release", insideAfter?.tip, insideEdge, failures);
    if (insideAfter?.binding?.elementId !== shape.id) failures.push("30 px inside: the release did not bind to the shape");

    // Alt held: the magnet is off even at 20 screen px.
    await clearArrows();
    await cdp.key("a", "KeyA", 65);
    await sleepMs(150);
    const near = { x: rect.left + shape.x + shape.width + 20, y: rect.top + 320 };
    dragAndHold.modifiers = 1;
    await dragAndHold(start, near);
    dragAndHold.modifiers = 0;
    const alt = await cdp.eval(magnetScene);
    expectPoint("Alt held: tip follows the pointer", alt?.draftTip, { x: shape.x + shape.width + 20, y: 320 }, failures);
    if (alt?.shown) failures.push("Alt held: snap mark shown while the magnet is off");
    await cdp.mouse("mouseReleased", near.x, near.y, { button: "left", buttons: 0, clickCount: 1 });
    await sleepMs(300);

    // Edge midpoint: 10 screen px off the middle of the right edge snaps to it.
    await clearArrows();
    await cdp.key("a", "KeyA", 65);
    await sleepMs(150);
    const mid = { x: rect.left + shape.x + shape.width + 10, y: rect.top + shape.y + shape.height / 2 };
    await dragAndHold(start, mid);
    const snapped = await cdp.eval(magnetScene);
    expectPoint("edge midpoint: tip on the midpoint", snapped && snapped.draftTip, { x: shape.x + shape.width, y: shape.y + shape.height / 2 }, failures);
    if (!snapped?.shown) failures.push("edge midpoint: no snap mark while dragging");
    if (!snapped?.ring?.shown) failures.push("edge midpoint: anchor ring missing");
    await cdp.mouse("mouseReleased", mid.x, mid.y, { button: "left", buttons: 0, clickCount: 1 });
    await sleepMs(400);

    // An existing arrow end: point editing, then a drag of that end.
    await clearArrows();
    await cdp.key("a", "KeyA", 65);
    await sleepMs(150);
    await cdp.drag(start.x, start.y, rect.left + 700, rect.top + 150, 8);
    await sleepMs(400);
    await cdp.key("Escape", "Escape", 27);
    await sleepMs(200);
    const loose = await cdp.eval(`(() => {
      const el = window.__boardsApi.getSceneElements().filter((e) => e.type === "arrow" && !e.isDeleted).at(-1);
      return el && { id: el.id, x: el.x, y: el.y, points: el.points };
    })()`);
    if (!loose) {
      failures.push("endpoint drag: the loose arrow was not created");
    } else {
      const endPoint = { x: loose.x + loose.points.at(-1)[0], y: loose.y + loose.points.at(-1)[1] };
      const middle = { x: loose.x + (loose.points[0][0] + loose.points.at(-1)[0]) / 2, y: loose.y + (loose.points[0][1] + loose.points.at(-1)[1]) / 2 };
      await cdp.mouse("mouseMoved", rect.left + middle.x, rect.top + middle.y, { button: "none", buttons: 0 });
      await cdp.mouse("mousePressed", rect.left + middle.x, rect.top + middle.y, { button: "left", buttons: 1, clickCount: 1 });
      await cdp.mouse("mouseReleased", rect.left + middle.x, rect.top + middle.y, { button: "left", buttons: 0, clickCount: 1 });
      await sleepMs(250);
      await cdp.send("Input.dispatchKeyEvent", {
        type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, modifiers: 4,
      });
      await cdp.send("Input.dispatchKeyEvent", {
        type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, modifiers: 4,
      });
      await sleepMs(400);
      const editing = await cdp.eval("window.__boardsApi.getAppState().editingLinearElement?.elementId ?? null");
      if (editing !== loose.id) {
        failures.push(`endpoint drag: could not enter point editing (got ${editing})`);
      } else {
        const grab = { x: rect.left + endPoint.x, y: rect.top + endPoint.y };
        const drop = { x: rect.left + shape.x - 20, y: rect.top + 300 };
        await dragAndHold(grab, drop, 260, 10);
        const held = await cdp.eval(magnetScene);
        expectPoint("endpoint drag: tip on the outline", held && held.tip, { x: shape.x, y: 300 }, failures);
        if (!held?.shown) failures.push("endpoint drag: no snap mark while dragging an existing end");
        await cdp.shot(`${MAGNET_SHOTS}/endpoint-drag.png`);
        await cdp.mouse("mouseReleased", drop.x, drop.y, { button: "left", buttons: 0, clickCount: 1 });
        await sleepMs(500);
        const dropped = await cdp.eval(magnetScene);
        notes.push(`endpoint arrows: ${JSON.stringify(await cdp.eval(`window.__boardsApi.getSceneElements().filter((el) => el.type === "arrow").map((el) => ({ x: Math.round(el.x), y: Math.round(el.y), p0: el.points?.[0], last: el.points?.at(-1), bind: el.endBinding?.elementId ?? null }))`))}`);
        expectPoint("endpoint drag: tip after release", dropped && dropped.tip, { x: shape.x, y: 300 }, failures);
        if (dropped?.binding?.elementId !== shape.id) failures.push("endpoint drag: release did not bind to the shape");
        // point editing keeps the app busy, so the pin pass settles once it ends
        await cdp.key("Escape", "Escape", 27);
        await sleepMs(600);
        const settled = await cdp.eval(magnetScene);
        expectPoint("endpoint drag: tip after settling", settled && settled.tip, { x: shape.x, y: 300 }, failures);
        if (!settled?.pin) failures.push("endpoint drag: no pin stored after the drag settled");
        else if (settled.pin.elementId !== shape.id) failures.push("endpoint drag: the pin points at another shape");
      }
    }

    /* A plain grab of an existing tip handle — the arrow merely selected, not
       opened for point editing. The engine keeps that drag in
       `selectedLinearElement`, so this is the path that used to hold the tip
       under the pointer until the release. */
    await clearArrows();
    await cdp.key("a", "KeyA", 65);
    await sleepMs(150);
    await cdp.drag(rect.left + 700, rect.top + 320, rect.left + 800, rect.top + 320, 8);
    await sleepMs(400);
    await cdp.key("Escape", "Escape", 27);
    await sleepMs(250);
    const plain = await cdp.eval(`(() => {
      const el = window.__boardsApi.getSceneElements().filter((e) => e.type === "arrow" && !e.isDeleted).at(-1);
      return el && { id: el.id, x: el.x, y: el.y, points: el.points };
    })()`);
    if (!plain) {
      failures.push("plain end drag: the loose arrow was not created");
    } else {
      const plainStart = plain.points[0];
      const plainEnd = plain.points.at(-1);
      const body = {
        x: rect.left + plain.x + (plainStart[0] + plainEnd[0]) / 2,
        y: rect.top + plain.y + (plainStart[1] + plainEnd[1]) / 2,
      };
      const handle = { x: rect.left + plain.x + plainEnd[0], y: rect.top + plain.y + plainEnd[1] };
      await cdp.mouse("mouseMoved", body.x, body.y, { button: "none", buttons: 0 });
      await cdp.mouse("mousePressed", body.x, body.y, { button: "left", buttons: 1, clickCount: 1 });
      await cdp.mouse("mouseReleased", body.x, body.y, { button: "left", buttons: 0, clickCount: 1 });
      await sleepMs(250);
      const picked = await cdp.eval(`window.__boardsApi.getAppState().selectedElementIds`);
      if (!picked?.[plain.id]) failures.push(`plain end drag: the arrow was not selected (${JSON.stringify(picked)})`);

      let sent = 0;
      const countPlain = () => {
        sent += 1;
      };
      await cdp.send("Network.enable");
      cdp.on("Network.webSocketFrameSent", countPlain);
      const plainEdge = { x: shape.x + shape.width, y: 320 };
      const plainTarget = { x: rect.left + plainEdge.x + 20, y: rect.top + 320 };
      await cdp.mouse("mouseMoved", handle.x, handle.y, { button: "none", buttons: 0 });
      await cdp.mouse("mousePressed", handle.x, handle.y, { button: "left", buttons: 1, clickCount: 1 });
      for (let i = 1; i <= 10; i += 1) {
        await cdp.mouse("mouseMoved", handle.x + ((plainTarget.x - handle.x) * i) / 10, handle.y + ((plainTarget.y - handle.y) * i) / 10, {
          button: "left",
          buttons: 1,
        });
        await sleepMs(70);
      }
      // Long enough for the pull to settle, short enough that the board's own
      // 300 ms live-save debounce has not fired yet.
      await sleepMs(170);
      const heldPlain = await cdp.eval(magnetScene);
      expectPoint("plain end drag: tip on the outline while held", heldPlain?.tip, plainEdge, failures);
      if (!heldPlain?.shown) failures.push("plain end drag: no snap mark while holding the tip handle");
      const plainInk = await cdp.eval(canvasInk([[plainEdge.x + 15, plainEdge.y]]));
      if (!(plainInk?.[0]?.ink > 40)) {
        failures.push(`plain end drag: the canvas draws no shaft 15 px past the outline (${JSON.stringify(plainInk?.[0])})`);
      }
      const duringPlain = sent;
      await cdp.shot(`${MAGNET_SHOTS}/plain-end-drag.png`);
      await cdp.mouse("mouseReleased", plainTarget.x, plainTarget.y, { button: "left", buttons: 0, clickCount: 1 });
      await sleepMs(900);
      const releasedPlain = sent - duringPlain;
      cdp.events.get("Network.webSocketFrameSent")?.delete(countPlain);
      if (duringPlain !== 0) failures.push(`plain end drag: a held drag sent ${duringPlain} WebSocket frames (expected 0)`);
      if (releasedPlain < 1) failures.push("plain end drag: the release sent no save");
      const droppedPlain = await cdp.eval(magnetScene);
      expectPoint("plain end drag: tip after release", droppedPlain?.tip, plainEdge, failures);
      if (droppedPlain?.binding?.elementId !== shape.id) failures.push("plain end drag: the release did not bind to the shape");
      if (!droppedPlain?.pin) failures.push("plain end drag: the release stored no pin");
      else if (droppedPlain.pin.elementId !== shape.id) failures.push("plain end drag: the pin points at another shape");
      notes.push(
        `plain end drag: held at (${heldPlain?.tip?.x?.toFixed(1)}, ${heldPlain?.tip?.y?.toFixed(1)}), ink ${plainInk?.[0]?.ink}, ${duringPlain} frames while held, ${releasedPlain} on release`,
      );
    }

    // Touch: the finger is a pointer too, and the same magnet has to hold.
    await clearArrows();
    const afterClear = await cdp.eval(`(() => {
      const state = window.__boardsApi.getAppState();
      return {
        arrows: window.__boardsApi.getSceneElements().filter((el) => el.type === "arrow" && !el.isDeleted).length,
        tool: state.activeTool?.type ?? null,
        editing: state.editingLinearElement?.elementId ?? null,
        selectedLinear: state.selectedLinearElement?.elementId ?? null,
      };
    })()`);
    notes.push(`after clearArrows: ${JSON.stringify(afterClear)}`);
    await cdp.key("a", "KeyA", 65);
    await sleepMs(150);
    const touchTo = { x: rect.left + shape.x + shape.width + 20, y: rect.top + 300 };
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: start.x, y: start.y }] });
    for (let i = 1; i <= 8; i += 1) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: start.x + ((touchTo.x - start.x) * i) / 8, y: start.y + ((touchTo.y - start.y) * i) / 8 }],
      });
      await sleepMs(35);
    }
    await sleepMs(250);
    const finger = await cdp.eval(magnetScene);
    expectPoint("touch: tip on the outline", finger && finger.draftTip, { x: shape.x + shape.width, y: 300 }, failures);
    if (!finger?.shown) failures.push("touch: no snap mark while dragging");
    await cdp.shot(`${MAGNET_SHOTS}/touch-dragging.png`);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await sleepMs(500);
    const touchState = await cdp.eval(`(() => {
      const state = window.__boardsApi.getAppState();
      return {
        arrows: window.__boardsApi.getSceneElements().filter((el) => el.type === "arrow" && !el.isDeleted).map((el) => ({
          tip: [Math.round(el.x + el.points.at(-1)[0]), Math.round(el.y + el.points.at(-1)[1])],
          bind: el.endBinding?.elementId ?? null,
        })),
        draft: Boolean(state.newElement),
        tool: state.activeTool?.type ?? null,
        editing: state.editingLinearElement?.elementId ?? null,
      };
    })()`);
    notes.push(`after touch release: ${JSON.stringify(touchState)}`);
    const lifted = await cdp.eval(magnetScene);
    expectPoint("touch: tip after release", lifted && lifted.tip, { x: shape.x + shape.width, y: 300 }, failures);
    if (lifted?.binding?.elementId !== shape.id) failures.push("touch: release did not bind to the shape");

    // Traffic: nothing goes out while the end is dragged, one save on release.
    await clearArrows();
    await cdp.key("a", "KeyA", 65);
    await sleepMs(150);
    let sent = 0;
    const count = () => {
      sent += 1;
    };
    await cdp.send("Network.enable");
    cdp.on("Network.webSocketFrameSent", count);
    await cdp.mouse("mouseMoved", start.x, start.y, { button: "none", buttons: 0 });
    await cdp.mouse("mousePressed", start.x, start.y, { button: "left", buttons: 1, clickCount: 1 });
    const to = { x: rect.left + shape.x + shape.width + 20, y: rect.top + 330 };
    for (let i = 1; i <= 24; i += 1) {
      await cdp.mouse("mouseMoved", start.x + ((to.x - start.x) * i) / 24, start.y + ((to.y - start.y) * i) / 24, {
        button: "left",
        buttons: 1,
      });
      await sleepMs(80);
    }
    const during = sent;
    await cdp.mouse("mouseReleased", to.x, to.y, { button: "left", buttons: 0, clickCount: 1 });
    await sleepMs(900);
    const afterRelease = sent - during;
    cdp.events.get("Network.webSocketFrameSent")?.delete(count);
    if (during !== 0) failures.push(`a 2 s drag sent ${during} WebSocket frames (expected 0)`);
    if (afterRelease < 1) failures.push("the release sent no save");
    notes.push(`drag traffic: ${during} frames while dragging, ${afterRelease} on release`);

    // Idle: a second tab on the same board, then nothing for 15 s.
    const tab = await (
      await fetch(`http://127.0.0.1:${cdp.__chromePort}/json/new?${encodeURIComponent(`${base}/b/${board}`)}`, { method: "PUT" })
    ).json();
    const other = await connect(tab.webSocketDebuggerUrl);
    await other.send("Network.enable");
    await openBoard(other, `${base}/b/${board}`);
    /* a fresh tab saves its own first load; let that land before counting */
    await sleepMs(3000);
    let idle = 0;
    const countIdle = () => {
      idle += 1;
    };
    cdp.on("Network.webSocketFrameSent", countIdle);
    other.on("Network.webSocketFrameSent", countIdle);
    await sleepMs(MAGNET_IDLE_MS);
    cdp.events.get("Network.webSocketFrameSent")?.delete(countIdle);
    other.events.get("Network.webSocketFrameSent")?.delete(countIdle);
    await fetch(`http://127.0.0.1:${cdp.__chromePort}/json/close/${tab.id}`);
    other.ws.close();
    if (idle !== 0) failures.push(`${idle} WebSocket frames sent while idle in two tabs`);
    notes.push(`idle traffic: ${idle} frames in ${MAGNET_IDLE_MS / 1000} s across two tabs`);

    await cdp.shot(`${MAGNET_SHOTS}/controls.png`);
  } catch (error) {
    failures.push(`magnet section threw: ${error.message}`);
  } finally {
    for (const board of boards) {
      await fetch(`${base}/api/boards/${encodeURIComponent(board)}`, { method: "DELETE" });
    }
  }
    // A table collapses to its outer frame: an inner cell line must not pull.
    const tableBoard = `magnet-table-${Date.now()}`;
    await openBoard(cdp, await newBoard(tableBoard));
    const table = await insertTable(cdp, sleepMs);
    if (!table) {
      notes.push("skipped the table case: the tools menu had no table row");
    } else {
      await cdp.eval(`window.__boardsApi.setActiveTool({ type: "selection" })`);
      const close = await cdp.eval(`(() => {
        const button = document.querySelector(".panel-head .icon-btn");
        if (!button) return null;
        const r = button.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()`);
      if (close) {
        await cdp.mouse("mouseMoved", close.x, close.y, { button: "none", buttons: 0 });
        await cdp.mouse("mousePressed", close.x, close.y, { button: "left", buttons: 1, clickCount: 1 });
        await cdp.mouse("mouseReleased", close.x, close.y, { button: "left", buttons: 0, clickCount: 1 });
        await sleepMs(400);
      }
      await focus();
      await clearArrows();
      await setZoom(1); // inserting a table recentres the camera
      const area = await canvasRect(cdp);
      await cdp.key("a", "KeyA", 65);
      await sleepMs(150);
      const aimed = { x: area.left + table.box.x + 18, y: area.top + table.dividerY - 4 };
      await dragAndHold({ x: area.left + 250, y: area.top + 700 }, aimed);
      const cell = await cdp.eval(magnetScene);
      expectPoint(
        "table: tip on the frame, not a cell",
        cell && cell.draftTip,
        { x: table.box.x, y: table.dividerY - 4 },
        failures,
      );
      if (!cell?.shown) failures.push("table: no snap mark while dragging past a cell");
      await cdp.shot(`${MAGNET_SHOTS}/table-frame.png`);
      await cdp.mouse("mouseReleased", aimed.x, aimed.y, { button: "left", buttons: 0, clickCount: 1 });
      await sleepMs(500);
      const bound = await cdp.eval(magnetScene);
      notes.push(`table: release bound ${bound?.binding?.elementId ?? "nothing"} (framed ${table.framed})`);
    }


  return { failures, notes };
}

/* ------------------------------------------------------ the reverse magnet */

const REVERSE_SHOTS = "/tmp/fix-magnet3/reverse";

/** What the page shows while shapes are dragged: shapes, tip, mark, bindings. */
const reverseScene = `(() => {
  const api = window.__boardsApi;
  const state = api.getAppState();
  const elements = api.getSceneElements().filter((el) => !el.isDeleted);
  const shapes = elements
    .filter((el) => ["rectangle", "diamond", "ellipse"].includes(el.type) && el.customData?.frame !== true)
    .map((el) => ({
      id: el.id,
      type: el.type,
      x: el.x,
      y: el.y,
      width: el.width,
      height: el.height,
      angle: el.angle,
      selected: Boolean(state.selectedElementIds?.[el.id]),
    }));
  const world = (el, point) => {
    const xs = el.points.map((p) => p[0]);
    const ys = el.points.map((p) => p[1]);
    const cx = el.x + (Math.min(...xs) + Math.max(...xs)) / 2;
    const cy = el.y + (Math.min(...ys) + Math.max(...ys)) / 2;
    const a = el.angle || 0;
    const lx = el.x + point[0] - cx;
    const ly = el.y + point[1] - cy;
    return { x: cx + lx * Math.cos(a) - ly * Math.sin(a), y: cy + lx * Math.sin(a) + ly * Math.cos(a) };
  };
  const arrow = elements.filter((el) => el.type === "arrow").at(-1);
  const root = document.querySelector(".arrow-magnet");
  const place = (node) => node && { left: parseFloat(node.style.left), top: parseFloat(node.style.top), shown: node.style.display !== "none" };
  return {
    zoom: state.zoom?.value ?? 1,
    offsetLeft: state.offsetLeft ?? 0,
    offsetTop: state.offsetTop ?? 0,
    shapes,
    arrow: arrow && {
      id: arrow.id,
      start: world(arrow, arrow.points[0]),
      end: world(arrow, arrow.points.at(-1)),
      startBinding: arrow.startBinding ?? null,
      endBinding: arrow.endBinding ?? null,
      pin: arrow.customData?.arrowPin ?? null,
    },
    shown: root ? getComputedStyle(root).display !== "none" : false,
    dot: place(root?.querySelector(".arrow-magnet-dot")),
    ring: place(root?.querySelector(".arrow-magnet-ring")),
  };
})()`;

/**
 * The reverse magnet: a dragged shape is pulled until its outline touches a free
 * arrow end, and the release binds and pins that end without moving the arrow.
 * Every gesture here is a real mouse drag; the scene is only read back.
 */
async function runReverseMagnet({ cdp, base }) {
  const failures = [];
  const notes = [];
  const boards = [];
  const sleepMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  const newBoard = async (name) => {
    await fetch(`${base}/api/boards`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name }),
    });
    boards.push(name);
    return `${base}/b/${name}`;
  };

  const reset = async () => {
    await cdp.eval(`(() => {
      const api = window.__boardsApi;
      api.updateScene({
        elements: [],
        appState: {
          scrollX: 0,
          scrollY: 0,
          zoom: { value: 1 },
          selectedElementIds: {},
          selectedGroupIds: {},
          editingLinearElement: null,
          newElement: null,
        },
        captureUpdate: "NEVER",
      });
    })()`);
    await sleepMs(220);
  };

  /* Excalidraw only reads tool shortcuts while the canvas owns the focus. */
  const focus = async () => {
    await cdp.mouse("mouseMoved", 700, 150, { button: "none", buttons: 0 });
    await cdp.mouse("mousePressed", 700, 150, { button: "left", buttons: 1, clickCount: 1 });
    await cdp.mouse("mouseReleased", 700, 150, { button: "left", buttons: 0, clickCount: 1 });
    await sleepMs(150);
  };

  const drawShape = async (type, box) => {
    const spec = SHAPES[type];
    const rect = await canvasRect(cdp);
    await focus();
    await cdp.key(spec.key, spec.code, spec.vk);
    await cdp.drag(rect.left + box.x, rect.top + box.y, rect.left + box.x + box.width, rect.top + box.y + box.height, 10);
    await sleepMs(320);
    const scene = await cdp.eval(reverseScene);
    return scene.shapes.find((el) => el.type === spec.type) ?? null;
  };

  const drawArrow = async (from, to) => {
    const rect = await canvasRect(cdp);
    await focus();
    await cdp.key("a", "KeyA", 65);
    await sleepMs(140);
    await cdp.drag(rect.left + from.x, rect.top + from.y, rect.left + to.x, rect.top + to.y, 10);
    await sleepMs(320);
    await cdp.key("Escape", "Escape", 27);
    await sleepMs(160);
    return cdp.eval(reverseScene);
  };

  /** A real mouse drag that stops `holdMs` before the release. */
  const dragAndHold = async (from, to, holdMs = 260, steps = 10) => {
    await cdp.mouse("mouseMoved", from.x, from.y, {
      button: "none",
      buttons: 0,
      ...(dragAndHold.modifiers ? { modifiers: dragAndHold.modifiers } : {}),
    });
    /* Excalidraw duplicates on drag when Alt is down at the press, so it has to be sent here too. */
    await cdp.mouse("mousePressed", from.x, from.y, {
      button: "left",
      buttons: 1,
      clickCount: 1,
      ...(dragAndHold.modifiers ? { modifiers: dragAndHold.modifiers } : {}),
    });
    for (let i = 1; i <= steps; i += 1) {
      await cdp.mouse("mouseMoved", from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps, {
        button: "left",
        buttons: 1,
        ...(dragAndHold.modifiers ? { modifiers: dragAndHold.modifiers } : {}),
      });
      await sleepMs(25);
    }
    await sleepMs(holdMs);
  };

  const release = async (at) => {
    await cdp.mouse("mouseReleased", at.x, at.y, { button: "left", buttons: 0, clickCount: 1 });
    await sleepMs(700);
  };

  const box = { x: 300, y: 260, width: 220, height: 160 };
  const centreOf = (rect, shape, dx = 0, dy = 0) => ({
    x: rect.left + shape.x + shape.width / 2 + dx,
    y: rect.top + shape.y + shape.height / 2 + dy,
  });

  try {
    const board = `reverse-${Date.now()}`;
    await openBoard(cdp, await newBoard(board));
    const rect = await canvasRect(cdp);

    /* 1. Edge: the rectangle stops 15 screen px short of a free tip. */
    await reset();
    const edgeShape = await drawShape("rectangle", box);
    const edgeArrow = await drawArrow({ x: 1000, y: 760 }, { x: 820, y: 300 });
    if (!edgeShape || !edgeArrow?.arrow) {
      const raw = await cdp.eval("window.__boardsApi.getSceneElements().map((el) => [el.type, el.x, el.y, el.width, el.height, el.isDeleted])");
      throw new Error(`could not set up the edge case: shape=${JSON.stringify(edgeShape)} arrow=${JSON.stringify(edgeArrow?.arrow ?? null)} scene=${JSON.stringify(raw)}`);
    }
    const tip = edgeArrow.arrow.end;
    await selectOnly(cdp, edgeShape.id);
    await sleepMs(200);
    const shortBy15 = tip.x - 15 - (edgeShape.x + edgeShape.width);
    const grab = centreOf(rect, edgeShape);
    const drop = { x: grab.x + shortBy15, y: grab.y };
    await dragAndHold(grab, drop);
    const edgeMid = await cdp.eval(reverseScene);
    const edgeDrag = edgeMid.shapes.find((el) => el.id === edgeShape.id);
    if (!edgeDrag) {
      failures.push("edge: the rectangle vanished while dragging");
    } else {
      if (!isPointOnOutline(edgeDrag, tip.x, tip.y, TIP_TOLERANCE)) {
        failures.push(`edge: outline missed the tip while dragging (edge at ${(edgeDrag.x + edgeDrag.width).toFixed(2)}, tip ${tip.x.toFixed(2)})`);
      }
      if (Math.abs(edgeDrag.x + edgeDrag.width - tip.x) > TIP_TOLERANCE) {
        failures.push(`edge: right edge is not the side on the tip (edge ${(edgeDrag.x + edgeDrag.width).toFixed(2)}, tip ${tip.x.toFixed(2)})`);
      }
      if (!edgeMid.shown) failures.push("edge: no snap mark while dragging");
      const dotExpected = {
        x: tip.x * edgeMid.zoom + edgeMid.offsetLeft - rect.left,
        y: tip.y * edgeMid.zoom + edgeMid.offsetTop - rect.top,
      };
      expectPoint("edge: dot on the tip", edgeMid.dot && { x: edgeMid.dot.left, y: edgeMid.dot.top }, dotExpected, failures);
      if (edgeMid.ring?.shown) failures.push("edge: anchor ring shown on a plain edge");
      await cdp.shot(`${REVERSE_SHOTS}/rectangle-edge-dragging.png`);
    }
    await release(drop);
    const edgeAfter = await cdp.eval(reverseScene);
    const edgeReleased = edgeAfter.shapes.find((el) => el.id === edgeShape.id);
    if (!edgeAfter.arrow) {
      failures.push("edge: the arrow disappeared");
    } else {
      expectPoint("edge: tip after release", edgeAfter.arrow.end, tip, failures);
      expectPoint("edge: arrow start did not move", edgeAfter.arrow.start, edgeArrow.arrow.start, failures);
      if (edgeAfter.arrow.endBinding?.elementId !== edgeShape.id) failures.push("edge: release did not bind the arrow end");
      const pin = edgeAfter.arrow.pin?.end;
      if (!pin) failures.push("edge: release stored no pin");
      else {
        if (pin.elementId !== edgeShape.id) failures.push("edge: the pin points at another shape");
        const landing = pointFromPin(edgeReleased ?? edgeShape, pin);
        expectPoint("edge: pin lands on the tip", { x: landing[0], y: landing[1] }, tip, failures);
        if (edgeAfter.arrow.endBinding?.gap !== 0) failures.push("edge: the binding gap is not 0");
      }
      if (!edgeMid.shown) failures.push("edge: no mark after the drag started");
      if (edgeAfter.shown) failures.push("edge: snap mark still showing after release");
    }
    await cdp.shot(`${REVERSE_SHOTS}/rectangle-edge-released.png`);

    /* 2. The shape moved again: the pinned tip follows it. */
    if (edgeReleased) {
      const again = { x: grab.x + shortBy15 + 120, y: grab.y };
      await dragAndHold({ x: grab.x + shortBy15, y: grab.y }, again);
      await release(again);
      const followed = await cdp.eval(reverseScene);
      const movedShape = followed.shapes.find((el) => el.id === edgeShape.id);
      if (!movedShape || !followed.arrow) {
        failures.push("follow: the scene lost the shape or the arrow");
      } else {
        expectPoint(
          "follow: tip rode along with the shape",
          followed.arrow.end,
          { x: movedShape.x + movedShape.width, y: tip.y },
          failures,
        );
        if (followed.arrow.endBinding?.elementId !== edgeShape.id) failures.push("follow: the binding was lost");
        const pin = followed.arrow.pin?.end;
        if (!pin) failures.push("follow: the pin was lost");
        else expectPoint("follow: pin still on the outline", { x: pin.u, y: pin.v }, { x: 1, y: 0.25 }, failures, 0.02);
      }
      await cdp.shot(`${REVERSE_SHOTS}/rectangle-edge-followed.png`);

      /* A reload must bring back the binding and the pin, tip still on the outline. */
      await openBoard(cdp, `${base}/b/${board}`);
      const reloaded = await cdp.eval(reverseScene);
      const reloadedShape = reloaded.shapes.find((el) => el.id === edgeShape.id);
      if (!reloaded.arrow || !reloadedShape) {
        failures.push("reload: the scene lost the shape or the arrow");
      } else {
        const expected = { x: reloadedShape.x + reloadedShape.width, y: tip.y };
        expectPoint("reload: tip still on the outline", reloaded.arrow.end, expected, failures);
        if (reloaded.arrow.endBinding?.elementId !== edgeShape.id) failures.push("reload: the binding was lost");
        if (!reloaded.arrow.pin?.end) failures.push("reload: the pin was lost");
      }
    }

    /* 3. Corner: a diamond dragged with its corner 8 px short of a tip. */
    await reset();
    const cornerShape = await drawShape("diamond", box);
    const cornerArrow = await drawArrow({ x: 1000, y: 760 }, { x: 820, y: 340 });
    if (!cornerShape || !cornerArrow?.arrow) throw new Error("could not set up the corner case");
    const cornerTip = cornerArrow.arrow.end;
    await selectOnly(cdp, cornerShape.id);
    await sleepMs(200);
    const shortBy8 = cornerTip.x - 8 - (cornerShape.x + cornerShape.width);
    const cornerGrab = centreOf(rect, cornerShape);
    const cornerDrop = { x: cornerGrab.x + shortBy8, y: cornerGrab.y };
    await dragAndHold(cornerGrab, cornerDrop);
    const cornerMid = await cdp.eval(reverseScene);
    const cornerDrag = cornerMid.shapes.find((el) => el.id === cornerShape.id);
    if (!cornerDrag) {
      failures.push("corner: the diamond vanished while dragging");
    } else {
      expectPoint(
        "corner: diamond corner on the tip",
        { x: cornerDrag.x + cornerDrag.width, y: cornerDrag.y + cornerDrag.height / 2 },
        cornerTip,
        failures,
      );
      if (!cornerMid.shown) failures.push("corner: no snap mark while dragging");
      if (!cornerMid.ring?.shown) failures.push("corner: anchor ring missing on the corner");
      await cdp.shot(`${REVERSE_SHOTS}/diamond-corner-dragging.png`);
    }
    await release(cornerDrop);
    const cornerAfter = await cdp.eval(reverseScene);
    if (!cornerAfter.arrow) {
      failures.push("corner: the arrow disappeared");
    } else {
      expectPoint("corner: tip after release", cornerAfter.arrow.end, cornerTip, failures);
      if (cornerAfter.arrow.endBinding?.elementId !== cornerShape.id) failures.push("corner: release did not bind the arrow end");
      if (!cornerAfter.arrow.pin?.end) failures.push("corner: release stored no pin");
    }
    await cdp.shot(`${REVERSE_SHOTS}/diamond-corner-released.png`);

    /* 4. 60 px away: nothing may snap, bind or pin. */
    await reset();
    const farShape = await drawShape("rectangle", box);
    const farArrow = await drawArrow({ x: 1000, y: 760 }, { x: 860, y: 300 });
    if (!farShape || !farArrow?.arrow) throw new Error("could not set up the far case");
    const farTip = farArrow.arrow.end;
    await selectOnly(cdp, farShape.id);
    await sleepMs(200);
    const shortBy60 = farTip.x - 60 - (farShape.x + farShape.width);
    const farGrab = centreOf(rect, farShape);
    const farDrop = { x: farGrab.x + shortBy60, y: farGrab.y };
    await dragAndHold(farGrab, farDrop);
    const farMid = await cdp.eval(reverseScene);
    const farDrag = farMid.shapes.find((el) => el.id === farShape.id);
    if (!farDrag) failures.push("60 px away: the rectangle vanished while dragging");
    else if (Math.abs(farDrag.x + farDrag.width - (farTip.x - 60)) > TIP_TOLERANCE) {
      failures.push(`60 px away: the shape was moved by the magnet (edge ${(farDrag.x + farDrag.width).toFixed(2)})`);
    }
    if (farMid.shown) failures.push("60 px away: snap mark shown without a snap");
    await cdp.shot(`${REVERSE_SHOTS}/rectangle-60px-dragging.png`);
    await release(farDrop);
    const farAfter = await cdp.eval(reverseScene);
    if (farAfter.arrow?.endBinding) failures.push("60 px away: the release bound the arrow end");
    if (farAfter.arrow?.pin?.end) failures.push("60 px away: the release stored a pin");

    /* 5. Alt held: the magnet is off and nothing binds. */
    await reset();
    const altShape = await drawShape("rectangle", box);
    const altArrow = await drawArrow({ x: 1000, y: 760 }, { x: 820, y: 300 });
    if (!altShape || !altArrow?.arrow) throw new Error("could not set up the Alt case");
    const altTip = altArrow.arrow.end;
    await selectOnly(cdp, altShape.id);
    await sleepMs(200);
    const altShort = altTip.x - 15 - (altShape.x + altShape.width);
    const altGrab = centreOf(rect, altShape);
    const altDrop = { x: altGrab.x + altShort, y: altGrab.y };
    dragAndHold.modifiers = 1;
    await dragAndHold(altGrab, altDrop);
    dragAndHold.modifiers = 0;
    const altMid = await cdp.eval(reverseScene);
    if (altMid.shown) failures.push("Alt held: snap mark shown while the magnet is off");
    /* Excalidraw keeps the id on the dragged copy and appends a duplicate at the start position. */
    const altCopy = altMid.shapes.find((el) => el.id !== altShape.id);
    const altDragged = altMid.shapes.find((el) => el.selected);
    if (!altCopy) {
      failures.push("Alt held: Excalidraw did not duplicate the shape, so the Modifier key did not reach the page");
    } else if (Math.abs(altCopy.x - altShape.x) > TIP_TOLERANCE) {
      failures.push(`Alt held: the duplicate did not stay at the start (x ${altCopy.x.toFixed(2)})`);
    }
    if (altDragged && Math.abs(altDragged.x + altDragged.width - (altTip.x - 15)) > TIP_TOLERANCE) {
      failures.push(`Alt held: the dragged copy was nudged (edge ${(altDragged.x + altDragged.width).toFixed(2)})`);
    }
    await cdp.shot(`${REVERSE_SHOTS}/rectangle-alt-dragging.png`);
    await release(altDrop);
    const altAfter = await cdp.eval(reverseScene);
    if (altAfter.arrow?.endBinding) failures.push("Alt held: the release bound the arrow end");
    if (altAfter.arrow?.pin?.end) failures.push("Alt held: the release stored a pin");

    /* 6. Multi-select: the shape nearest the tip is the one that snaps. */
    await reset();
    const multiRect = await drawShape("rectangle", box);
    const multiDiamond = await drawShape("diamond", { x: 600, y: 300, width: 160, height: 140 });
    const multiArrow = await drawArrow({ x: 1000, y: 760 }, { x: 820, y: 300 });
    if (!multiRect || !multiDiamond || !multiArrow?.arrow) throw new Error("could not set up the multi-select case");
    const multiTip = multiArrow.arrow.end;
    await cdp.eval(`(() => {
      window.__boardsApi.updateScene({
        appState: { selectedElementIds: { [${JSON.stringify(multiRect.id)}]: true, [${JSON.stringify(multiDiamond.id)}]: true } },
        captureUpdate: "NEVER",
      });
    })()`);
    await sleepMs(200);
    /* The diamond's right vertex stops 8 px short of the tip; the rectangle stays far away. */
    const multiShift = { x: multiTip.x - 8 - (multiDiamond.x + multiDiamond.width), y: multiTip.y - (multiDiamond.y + multiDiamond.height / 2) };
    const multiGrab = centreOf(rect, multiRect);
    const multiDrop = { x: multiGrab.x + multiShift.x, y: multiGrab.y + multiShift.y };
    await dragAndHold(multiGrab, multiDrop);
    const multiMid = await cdp.eval(reverseScene);
    const multiDragged = multiMid.shapes.find((el) => el.id === multiDiamond.id);
    if (!multiDragged) {
      failures.push("multi-select: the diamond vanished while dragging");
    } else {
      const vertex = { x: multiDragged.x + multiDragged.width, y: multiDragged.y + multiDragged.height / 2 };
      expectPoint("multi-select: the corner lands on the tip", vertex, multiTip, failures);
      if (!multiMid.shown) failures.push("multi-select: no snap mark while dragging");
      if (!multiMid.ring?.shown) failures.push("multi-select: corner ring missing");
      await cdp.shot(`${REVERSE_SHOTS}/multiselect-corner-dragging.png`);
    }
    await release(multiDrop);
    const multiAfter = await cdp.eval(reverseScene);
    if (multiAfter.arrow?.endBinding?.elementId !== multiDiamond.id) {
      failures.push(`multi-select: the release bound ${multiAfter.arrow?.endBinding?.elementId ?? "nothing"}, not the shape nearest the tip`);
    }
    expectPoint("multi-select: tip after release", multiAfter.arrow?.end, multiTip, failures);
    notes.push("multi-select drag snapped the diamond and bound it");

    /* 7. A plain press on an unselected shape picks it up and snaps the same way. */
    await reset();
    const plainShape = await drawShape("rectangle", box);
    const plainArrow = await drawArrow({ x: 1000, y: 760 }, { x: 820, y: 300 });
    if (!plainShape || !plainArrow?.arrow) throw new Error("could not set up the plain-drag case");
    const plainTip = plainArrow.arrow.end;
    const plainShort = plainTip.x - 15 - (plainShape.x + plainShape.width);
    /* Nothing is selected yet, and a transparent shape only answers a press on
       its stroke, so grab the top edge instead of the middle. */
    const plainGrab = { x: rect.left + plainShape.x + plainShape.width / 2, y: rect.top + plainShape.y };
    const plainDrop = { x: plainGrab.x + plainShort, y: plainGrab.y };
    await dragAndHold(plainGrab, plainDrop);
    const plainMid = await cdp.eval(reverseScene);
    const plainDrag = plainMid.shapes.find((el) => el.id === plainShape.id);
    if (!plainDrag || !isPointOnOutline(plainDrag, plainTip.x, plainTip.y, TIP_TOLERANCE)) {
      failures.push(`plain drag: the press-selected shape was not snapped ${JSON.stringify({ shape: plainDrag, tip: plainTip, mid: plainMid.shown, sel: plainMid.shapes.filter((el) => el.selected).map((el) => el.id) })}`);
    }
    if (!plainMid.shown) failures.push("plain drag: no snap mark while dragging");
    await cdp.shot(`${REVERSE_SHOTS}/plain-drag-dragging.png`);
    await release(plainDrop);
    const plainAfter = await cdp.eval(reverseScene);
    if (plainAfter.arrow?.endBinding?.elementId !== plainShape.id) failures.push("plain drag: the release did not bind the arrow end");
    expectPoint("plain drag: tip after release", plainAfter.arrow?.end, plainTip, failures);
    notes.push("a plain press on an unselected shape snaps and binds");

    /* 8. Traffic: a snapped 2 s drag stays silent, the release saves once. */
    await reset();
    const quietShape = await drawShape("rectangle", box);
    const quietArrow = await drawArrow({ x: 1000, y: 760 }, { x: 820, y: 300 });
    if (!quietShape || !quietArrow?.arrow) throw new Error("could not set up the traffic case");
    const quietTip = quietArrow.arrow.end;
    await selectOnly(cdp, quietShape.id);
    await sleepMs(200);
    const quietShort = quietTip.x - 15 - (quietShape.x + quietShape.width);
    const quietGrab = centreOf(rect, quietShape);
    const quietDrop = { x: quietGrab.x + quietShort + 6, y: quietGrab.y };
    let sent = 0;
    const count = () => {
      sent += 1;
    };
    await cdp.send("Network.enable");
    cdp.on("Network.webSocketFrameSent", count);
    await cdp.mouse("mouseMoved", quietGrab.x, quietGrab.y, { button: "none", buttons: 0 });
    await cdp.mouse("mousePressed", quietGrab.x, quietGrab.y, { button: "left", buttons: 1, clickCount: 1 });
    for (let i = 1; i <= 24; i += 1) {
      await cdp.mouse("mouseMoved", quietGrab.x + ((quietDrop.x - quietGrab.x) * i) / 24, quietGrab.y, {
        button: "left",
        buttons: 1,
      });
      await sleepMs(80);
    }
    const during = sent;
    const quietMid = await cdp.eval(reverseScene);
    const quietDrag = quietMid.shapes.find((el) => el.id === quietShape.id);
    if (!quietDrag || !isPointOnOutline(quietDrag, quietTip.x, quietTip.y, TIP_TOLERANCE)) {
      failures.push("traffic: the drag was not snapped while it was counted");
    }
    await release({ x: quietDrop.x, y: quietDrop.y });
    const afterRelease = sent - during;
    cdp.events.get("Network.webSocketFrameSent")?.delete(count);
    if (during !== 0) failures.push(`a 2 s shape drag sent ${during} WebSocket frames (expected 0)`);
    if (afterRelease < 1) failures.push("the shape release sent no save");
    const quietAfter = await cdp.eval(reverseScene);
    if (quietAfter.arrow?.endBinding?.elementId !== quietShape.id) failures.push("traffic: the release did not bind the arrow end");
    notes.push(`shape drag traffic: ${during} frames while dragging, ${afterRelease} on release`);

    /* 9. Idle: a second tab on the same board, then nothing for 15 s. */
    const tab = await (
      await fetch(`http://127.0.0.1:${cdp.__chromePort}/json/new?${encodeURIComponent(`${base}/b/${board}`)}`, { method: "PUT" })
    ).json();
    const other = await connect(tab.webSocketDebuggerUrl);
    await other.send("Network.enable");
    await openBoard(other, `${base}/b/${board}`);
    await sleepMs(3000);
    let idle = 0;
    const countIdle = () => {
      idle += 1;
    };
    cdp.on("Network.webSocketFrameSent", countIdle);
    other.on("Network.webSocketFrameSent", countIdle);
    await sleepMs(MAGNET_IDLE_MS);
    cdp.events.get("Network.webSocketFrameSent")?.delete(countIdle);
    other.events.get("Network.webSocketFrameSent")?.delete(countIdle);
    await fetch(`http://127.0.0.1:${cdp.__chromePort}/json/close/${tab.id}`);
    other.ws.close();
    if (idle !== 0) failures.push(`${idle} WebSocket frames sent while idle in two tabs`);
    notes.push(`reverse idle traffic: ${idle} frames in ${MAGNET_IDLE_MS / 1000} s across two tabs`);
  } catch (error) {
    failures.push(`reverse magnet section threw: ${error.message}`);
  } finally {
    for (const board of boards) {
      await fetch(`${base}/api/boards/${encodeURIComponent(board)}`, { method: "DELETE" });
    }
  }

  return { failures, notes };
}

async function main() {
  const only = process.argv[2];
  if (only && only !== "magnet" && only !== "reverse" && !SHAPES[only]) {
    throw new Error(`unknown section ${only}`);
  }
  const types = !only ? Object.keys(SHAPES) : SHAPES[only] ? [only] : [];
  const wantsMagnet = !only || only === "magnet";
  const wantsReverse = !only || only === "reverse";
  await mkdir(SHOTS, { recursive: true });
  await mkdir(MAGNET_SHOTS, { recursive: true });
  await mkdir(REVERSE_SHOTS, { recursive: true });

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
    if (wantsMagnet && cdp) {
      console.log("== magnet");
      let result;
      try {
        result = await runMagnet({ cdp, base });
      } catch (error) {
        result = { board: "magnet", failures: [`threw: ${error.message}`] };
      }
      results.push({ type: "magnet", ...result });
      for (const failure of result.failures) console.log(`  FAIL ${failure}`);
      for (const note of result.notes || []) console.log(`  ${note}`);
      if (!result.failures.length) console.log("  ok");
    }
    if (wantsReverse && cdp) {
      console.log("== reverse magnet");
      let reverse;
      try {
        reverse = await runReverseMagnet({ cdp, base });
      } catch (error) {
        reverse = { failures: [`threw: ${error.message}`] };
      }
      results.push({ type: "reverse", ...reverse });
      for (const failure of reverse.failures) console.log(`  FAIL ${failure}`);
      for (const note of reverse.notes || []) console.log(`  ${note}`);
      if (!reverse.failures.length) console.log("  ok");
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

  if (PAGE_ERRORS.length) {
    console.log("== page errors");
    for (const error of [...new Set(PAGE_ERRORS)].slice(0, 20)) console.log(`  ${error}`);
  }
  const failed = results.filter((result) => result.failures.length);
  console.log(
    failed.length
      ? `FAILED: ${failed.map((result) => result.type).join(", ")}`
      : `PASS: ${results.map((result) => result.type).join(", ")}`,
  );
  console.log(`screenshots: ${SHOTS}, ${MAGNET_SHOTS}, ${REVERSE_SHOTS}`);
  process.exitCode = failed.length ? 1 : 0;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
