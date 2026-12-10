import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { readRuntime } from "./runtime.mjs";
import { Session } from "./session.mjs";
import { USERS } from "./runtime.mjs";

export const runtime = () => readRuntime();

/** The API client for one test user, bypassing the browser. */
export function api(who = "alice") {
  return new Session(runtime().appUrl, USERS[who]);
}

export const seededBoard = (title) => runtime().boards.find((board) => board.title === title);

/** Navigate the browser through the proxy that signs requests as `who`. */
export async function goto(who, path = "/") {
  const info = runtime();
  const origin = info.users[who]?.origin;
  if (!origin) throw new Error(`no e2e proxy for user "${who}"`);
  await browser.url(`${origin}${path}`);
}

export async function el(selector, { timeout = 10_000, visible = true } = {}) {
  const node = await $(selector);
  if (visible) await node.waitForDisplayed({ timeout });
  else await node.waitForExist({ timeout });
  return node;
}

export async function waitUntil(check, message, timeout = 15_000) {
  await browser.waitUntil(check, { timeout, interval: 100, timeoutMsg: message });
}

export async function waitText(selector, text, timeout = 10_000) {
  await browser.waitUntil(
    async () => {
      const node = await $(selector);
      return (await node.isExisting()) && (await node.getText()).includes(text);
    },
    { timeout, timeoutMsg: `${selector} never contained "${text}"` },
  );
}

export async function waitGone(selector, timeout = 10_000) {
  await browser.waitUntil(
    async () => {
      const node = await $(selector);
      return !(await node.isExisting()) || !(await node.isDisplayed());
    },
    { timeout, timeoutMsg: `${selector} stayed visible` },
  );
}

/** Click an input that CSS hides visually (radio/checkbox colour swatches). */
export async function clickHidden(selector) {
  const node = await $(selector);
  await node.waitForExist();
  await browser.execute((element) => element.click(), node);
}

export async function count(selector) {
  return browser.execute((s) => document.querySelectorAll(s).length, selector);
}

export async function visibleCount(selector) {
  return browser.execute(
    (s) => [...document.querySelectorAll(s)].filter((node) => node.offsetParent !== null && !node.hidden).length,
    selector,
  );
}

export async function texts(selector) {
  return browser.execute(
    (s) => [...document.querySelectorAll(s)].map((node) => node.textContent.trim()),
    selector,
  );
}

export async function findByText(selector, text) {
  for (const node of await $$(selector)) {
    if ((await node.getText()).includes(text)) return node;
  }
  return null;
}

export async function cardByTitle(title) {
  const cards = await $$("article.card");
  for (const card of cards) {
    if (!(await card.isDisplayed())) continue;
    const link = await card.$(".title-link");
    if ((await link.isExisting()) && (await link.isDisplayed()) && (await link.getText()).trim() === title) {
      return card;
    }
  }
  return null;
}

export async function canvas() {
  return el(".excalidraw__canvas.interactive");
}

export async function openBoard(id, who = "alice") {
  await goto(who, `/b/${encodeURIComponent(id)}`);
  await el(".excalidraw");
  await waitUntil(() => browser.execute(() => Boolean(window.__boardsApi?.getSceneElements)), "boards API missing");
  await el(".save-pill");
}

export async function openCatalog({ who = "alice", room } = {}) {
  await goto(who, room ? `/?room=${encodeURIComponent(room)}` : "/");
  await el("#boards");
}

export async function scene() {
  return browser.execute(() => window.__boardsApi.getSceneElements());
}

export async function appState() {
  return browser.execute(() => {
    const state = window.__boardsApi.getAppState();
    return { scrollX: state.scrollX || 0, scrollY: state.scrollY || 0, zoom: state.zoom?.value || 1 };
  });
}

export async function apiScene(id) {
  return api().board(id);
}

function pointer() {
  return browser.action("pointer", { parameters: { pointerType: "mouse" } });
}

export async function mouseDrag(start, end, { steps = 8, hold = 60 } = {}) {
  const chain = pointer().move({ x: start.x, y: start.y, origin: "viewport" }).down().pause(hold);
  for (let step = 1; step <= steps; step += 1) {
    const x = start.x + ((end.x - start.x) * step) / steps;
    const y = start.y + ((end.y - start.y) * step) / steps;
    chain.move({ x, y, origin: "viewport" }).pause(12);
  }
  await chain.up().perform();
}

export async function clickAt({ x, y }) {
  await pointer().move({ x, y, origin: "viewport" }).down().pause(30).up().perform();
}

/** Drag a shape in viewport coordinates. */
export async function drawShape(key, { x, y, width, height } = {}) {
  const size = await browser.getWindowSize();
  const start = { x: x ?? size.width * 0.42, y: y ?? size.height * 0.42 };
  const box = { width: width ?? 180, height: height ?? 110 };
  await browser.keys(["Escape"]);
  await clickAt(start);
  await browser.keys([key]);
  await mouseDrag(start, { x: start.x + box.width, y: start.y + box.height });
  await browser.keys(["Escape"]);
  return { ...start, ...box };
}

export async function waitSaved(timeout = 20_000) {
  await browser.waitUntil(
    async () => {
      const pill = await $(".save-pill");
      return (await pill.isExisting()) && String(await pill.getAttribute("class")).includes("saved");
    },
    { timeout, timeoutMsg: "save pill never reached saved" },
  );
}

export async function waitScene(predicate, description = "scene condition", timeout = 15_000) {
  await browser.waitUntil(async () => predicate(await scene()), { timeout, interval: 120, timeoutMsg: description });
}

export async function settle() {
  await waitSaved();
  await browser.pause(350);
}

export async function openToolsMenu() {
  const trigger = await el(".tools-more");
  await trigger.click();
  await waitUntil(
    async () => (await trigger.getAttribute("aria-expanded")) === "true",
    "tools menu did not open",
    5_000,
  );
  return el(".tools-more-menu");
}

async function menuItem(name) {
  const rows = await $$(".tools-more-row");
  for (const row of rows) {
    if ((await row.getText()).includes(name)) return row;
  }
  throw new Error(`no tools menu item matching "${name}"`);
}

export async function openTableBuilder() {
  await openToolsMenu();
  await (await menuItem("สร้างตาราง")).click();
  return el("aside.panel.open");
}

export async function openHistory() {
  await openToolsMenu();
  await (await menuItem("ประวัติ")).click();
  return el(".history-body");
}

export async function tableGeometry(grid) {
  const elements = await scene();
  const cells = elements.filter((element) => !element.isDeleted && element.customData?.grid === grid);
  if (!cells.length) return null;
  const rects = cells.filter((element) => element.type === "rectangle");
  const xs = rects.map((element) => element.x);
  const ys = rects.map((element) => element.y);
  const rights = rects.map((element) => element.x + element.width);
  const bottoms = rects.map((element) => element.y + element.height);
  return {
    left: Math.min(...xs),
    top: Math.min(...ys),
    right: Math.max(...rights),
    bottom: Math.max(...bottoms),
    cells: cells.length,
    rects: rects.length,
  };
}

export async function sceneToClient(x, y) {
  const state = await appState();
  return { x: x * state.zoom + state.scrollX * state.zoom, y: y * state.zoom + state.scrollY * state.zoom };
}

export async function hoverGridEdge(side, geometry) {
  const state = await appState();
  const points = {
    right: { x: geometry.right + 8 / state.zoom, y: (geometry.top + geometry.bottom) / 2 },
    bottom: { x: (geometry.left + geometry.right) / 2, y: geometry.bottom + 8 / state.zoom },
    left: { x: geometry.left - 18 / state.zoom, y: (geometry.top + geometry.bottom) / 2 },
    top: { x: (geometry.left + geometry.right) / 2, y: geometry.top - 18 / state.zoom },
  };
  const point = await sceneToClient(points[side].x, points[side].y);
  await pointer().move({ x: point.x, y: point.y, origin: "viewport" }).perform();
  await browser.pause(180);
  return point;
}

export async function hoverGridLine(axis, at, geometry) {
  const state = await appState();
  const point =
    axis === "row"
      ? { x: geometry.left - 20 / state.zoom, y: at }
      : { x: at, y: geometry.top - 20 / state.zoom };
  const client = await sceneToClient(point.x, point.y);
  await pointer().move({ x: client.x, y: client.y, origin: "viewport" }).perform();
  await browser.pause(180);
  return client;
}

export async function manifest() {
  return JSON.parse(await readFile(join(runtime().galleryDir, "manifest.json"), "utf8"));
}
