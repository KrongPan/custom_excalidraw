import { expect } from "@playwright/test";

export async function openCatalog(page, { room } = {}) {
  await page.goto(room ? `/?room=${encodeURIComponent(room)}` : "/");
  await expect(page.locator("#boards")).toBeVisible();
}

export async function openBoard(page, id) {
  await page.goto(`/b/${encodeURIComponent(id)}`);
  await expect(page.locator(".excalidraw")).toBeVisible({ timeout: 20_000 });
  await page.waitForFunction(() => Boolean(window.__boardsApi?.getSceneElements));
  await expect(page.getByTestId("save-status")).toBeVisible();
}

export async function scene(page) {
  return page.evaluate(() => window.__boardsApi.getSceneElements());
}

export async function allElements(page) {
  return page.evaluate(() => window.__boardsApi.getSceneElementsIncludingDeleted());
}

export async function appState(page) {
  return page.evaluate(() => {
    const state = window.__boardsApi.getAppState();
    return { scrollX: state.scrollX || 0, scrollY: state.scrollY || 0, zoom: state.zoom?.value || 1, theme: state.theme };
  });
}

export async function waitScene(page, predicate, description = "scene condition", timeout = 15_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const elements = await scene(page);
    if (predicate(elements)) return elements;
    await page.waitForTimeout(120);
  }
  const elements = await scene(page).catch(() => []);
  throw new Error(
    `${description}\nscene: ${JSON.stringify(elements.map((el) => ({ id: el.id, type: el.type, text: el.text })).slice(0, 20))}`,
  );
}

export async function waitSaved(page, timeout = 20_000) {
  await expect(page.getByTestId("save-status")).toHaveAttribute("data-state", "saved", { timeout });
}

export async function settle(page) {
  await waitSaved(page);
  await page.waitForTimeout(300);
}

export async function drawShape(page, key, { x = 520, y = 340, width = 190, height = 120, steps = 10 } = {}) {
  await page.locator(".excalidraw__canvas.interactive").click({ position: { x: 700, y: 500 } });
  await page.keyboard.press("Escape");
  await page.keyboard.press(key);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + width, y + height, { steps });
  await page.mouse.up();
  await page.keyboard.press("Escape");
}

export async function clickAt(page, x, y) {
  await page.mouse.click(x, y);
}

export async function typeText(page, x, y, text) {
  const canvas = page.locator(".excalidraw__canvas.interactive");
  await canvas.waitFor({ state: "visible" });
  await canvas.click({ position: { x: 700, y: 500 } });
  await page.keyboard.press("Escape");
  await page.keyboard.press("t");
  await page.mouse.click(x, y);
  const editor = page.locator("textarea").last();
  await editor.waitFor({ state: "visible", timeout: 10_000 });
  await editor.fill(text);
  await page.keyboard.press("Escape");
}

export async function toolButton(page, testId) {
  return page.locator(`[data-testid="${testId}"]`);
}

export async function openToolsMenu(page) {
  const trigger = page.locator(".tools-more");
  await trigger.click();
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  return page.locator(".tools-more-menu");
}

export async function toolItem(page, name) {
  return page.locator(".tools-more-row").filter({ hasText: name }).first();
}

export async function openTableBuilder(page) {
  await openToolsMenu(page);
  await (await toolItem(page, "สร้างตาราง")).click();
  await expect(page.getByTestId("table-panel")).toBeVisible();
  return page.getByTestId("table-panel");
}

export async function openHistory(page) {
  await openToolsMenu(page);
  await (await toolItem(page, "ประวัติ")).click();
  await expect(page.locator(".history-body")).toBeVisible();
  return page.locator(".history-body");
}

export async function tableGeometry(page, grid) {
  const elements = await scene(page);
  const cells = elements.filter((element) => !element.isDeleted && element.customData?.grid === grid);
  if (!cells.length) return null;
  const rects = cells.filter((element) => element.type === "rectangle");
  const xs = rects.map((element) => element.x);
  const ys = rects.map((element) => element.y);
  return {
    left: Math.min(...xs),
    top: Math.min(...ys),
    right: Math.max(...rects.map((element) => element.x + element.width)),
    bottom: Math.max(...rects.map((element) => element.y + element.height)),
    cells: cells.length,
    rects: rects.length,
  };
}

export async function sceneToClient(page, x, y) {
  const state = await appState(page);
  return { x: x * state.zoom + state.scrollX * state.zoom, y: y * state.zoom + state.scrollY * state.zoom };
}

export async function hoverGridEdge(page, side, geometry, at = null) {
  const state = await appState(page);
  const points = {
    right: { x: geometry.right + 2 / state.zoom, y: at ?? (geometry.top + geometry.bottom) / 2 },
    bottom: { x: at ?? (geometry.left + geometry.right) / 2, y: geometry.bottom + 2 / state.zoom },
    left: { x: geometry.left - 2 / state.zoom, y: at ?? (geometry.top + geometry.bottom) / 2 },
    top: { x: at ?? (geometry.left + geometry.right) / 2, y: geometry.top - 2 / state.zoom },
  };
  const point = await sceneToClient(page, points[side].x, points[side].y);
  await page.mouse.move(point.x, point.y);
  await page.waitForTimeout(250);
  return point;
}

export async function hoverGridLine(page, axis, at, geometry) {
  const state = await appState(page);
  const point =
    axis === "row"
      ? { x: geometry.left + 40 / state.zoom, y: at }
      : { x: at, y: geometry.top + 40 / state.zoom };
  const client = await sceneToClient(page, point.x, point.y);
  await page.mouse.move(client.x, client.y);
  await page.waitForTimeout(250);
  return client;
}

export function boardCard(page, title) {
  return page.locator(".card").filter({ has: page.locator(".title-link", { hasText: title }) }).first();
}

export async function openMenuForCard(card) {
  await card.locator("button.card-menu-btn").click();
  const menu = card.page().locator("#card-menu");
  await expect(menu).toBeVisible();
  return menu;
}

export async function openBoardMenu(page, title) {
  return openMenuForCard(boardCard(page, title));
}

/** Watch for board status writes so a static view can prove it sent none. */
export function trackStatusWrites(page) {
  const writes = [];
  const listener = (request) => {
    const url = new URL(request.url());
    if (request.method() === "PUT" && /^\/api\/boards\/[^/]+\/status$/.test(url.pathname)) {
      writes.push(url.pathname);
    }
  };
  page.on("request", listener);
  return {
    writes,
    stop() {
      page.off("request", listener);
    },
  };
}
