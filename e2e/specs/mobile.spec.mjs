import { test, expect } from "../helpers/fixtures.mjs";
import { boardCard, openBoard, openCatalog } from "../helpers/ui.mjs";

async function expectNoHorizontalOverflow(page) {
  const metrics = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
    body: document.body.scrollWidth,
  }));
  expect(metrics.scroll).toBeLessThanOrEqual(metrics.client + 1);
  expect(metrics.body).toBeLessThanOrEqual(metrics.client + 1);
}

test.describe("mobile catalogue and editor @mobile", () => {
  test("opens the room drawer, closes it with the scrim and never scrolls sideways @mobile", async ({ alicePage: page, runtime }) => {
    await openCatalog(page, { room: runtime.room.id });
    await expectNoHorizontalOverflow(page);
    await page.locator("#side-toggle").click();
    await expect.poll(() => page.evaluate(() => document.body.dataset.drawer || "")).toBe("open");
    await expect(page.locator("#sidebar")).toBeVisible();
    await page.locator("#side-scrim").click({ position: { x: 340, y: 400 } });
    await expect.poll(() => page.evaluate(() => document.body.dataset.drawer || "")).not.toBe("open");
    await expectNoHorizontalOverflow(page);
  });

  test("keeps the board cards and the new-board link reachable at 375px @mobile", async ({ alicePage: page, runtime }) => {
    await openCatalog(page, { room: runtime.room.id });
    await expect(boardCard(page, "Sprint 42")).toBeVisible();
    await expect(page.locator("#new-board")).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });

  test("loads a board in the narrow viewport with a usable canvas and toolbar @mobile", async ({ alicePage: page, runtime }) => {
    const board = runtime.boards.find((entry) => entry.roomId === runtime.room.id);
    await openBoard(page, board.id);
    const canvas = page.locator(".excalidraw__canvas.interactive");
    await expect(canvas).toBeVisible();
    const box = await canvas.boundingBox();
    expect(box.width).toBeGreaterThan(200);
    expect(box.height).toBeGreaterThan(300);
    await expectNoHorizontalOverflow(page);
  });

  test("creates a board from the mobile catalogue and opens it @mobile", async ({ alicePage: page, api, runtime }) => {
    await openCatalog(page, { room: runtime.room.id });
    await page.locator("#new-board").click();
    await expect(page.locator("#type-modal")).toBeVisible();
    await page.locator('#type-modal .type-choice[data-type="excalidraw"]').click();
    await expect(page).toHaveURL(/\/b\/[A-Za-z0-9_-]+$/);
    await expect(page.locator(".excalidraw")).toBeVisible({ timeout: 20_000 });
    const id = new URL(page.url()).pathname.split("/").pop();
    const meta = await api.json(`/api/boards/${encodeURIComponent(id)}/meta`);
    expect(meta.roomId).toBe(runtime.room.id);
  });
});
