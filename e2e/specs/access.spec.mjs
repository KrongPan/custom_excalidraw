import { test, expect } from "../helpers/fixtures.mjs";
import { boardCard, openBoardMenu, openCatalog } from "../helpers/ui.mjs";

test.describe("access and security", () => {
  test("does not offer delete controls to a plain member", async ({ bobPage: page, bobApi, runtime }) => {
    await openCatalog(page, { room: runtime.room.id });
    const card = boardCard(page, "Sprint 42");
    await expect(card).toBeVisible();
    const menu = await openBoardMenu(page, "Sprint 42");
    await expect(menu.locator('[data-action="delete"]')).toHaveCount(0);
    await expect(menu.locator('[data-action="rename"]')).toBeVisible();
    // Bob sees one room here, so there is nowhere to move the board to.
    await expect(menu.locator('[data-action="open-room"]')).toHaveCount(0);
    await expect(menu.locator(".card-menu-note")).toHaveCount(0);
    await expect(card).toHaveAttribute("draggable", "true");
    const response = await bobApi.call(`/api/boards/${runtime.boards[0].id}`, { method: "DELETE" });
    expect(response.status).toBe(404);
  });

  test("refuses a board in a room the caller is not a member of", async ({ bobPage: page, bobApi, runtime }) => {
    const studioBoard = runtime.boards.find((board) => board.roomId === runtime.studio.id);
    expect(studioBoard).toBeTruthy();
    await page.goto(`/b/${studioBoard.id}`);
    await expect(page.locator(".fatal")).toBeVisible();
    await expect(page.locator(".fatal")).not.toBeEmpty();
    const response = await bobApi.call(`/api/boards/${studioBoard.id}`);
    expect(response.status).toBe(404);
  });

  test("shows a clear error for a missing or malformed board", async ({ alicePage: page, api }) => {
    await page.goto("/b/board-does-not-exist-e2e");
    await expect(page.locator(".fatal")).toBeVisible();
    await expect(page.locator(".fatal")).not.toBeEmpty();
    expect((await api.call("/api/boards/board-does-not-exist-e2e")).status).toBe(404);
    expect((await api.call("/api/boards/..%2Fserver.mjs")).status).toBe(404);
  });

  test("reports health and the running commit", async ({ api }) => {
    const response = await api.call("/api/health");
    expect(response.status).toBe(200);
    expect(response.data.ok).toBe(true);
    expect(typeof response.data.commit).toBe("string");
    expect(response.data.commit.length).toBeGreaterThan(0);
  });

  test("lets the owner delete a board but not a member", async ({ api, bobApi, runtime }) => {
    const board = await api.createBoard({ name: `delete-permission ${Date.now()}`, roomId: runtime.room.id });
    const denied = await bobApi.call(`/api/boards/${board.id}`, { method: "DELETE" });
    expect(denied.status).toBe(403);
    expect((await api.call(`/api/boards/${board.id}`, { method: "DELETE" })).status).toBe(200);
    expect((await api.call(`/api/boards/${board.id}`)).status).toBe(404);
  });
});
