import { test, expect } from "../helpers/fixtures.mjs";
import { openCatalog } from "../helpers/ui.mjs";

test("application health and catalog render", async ({ alicePage: page, api, runtime }) => {
  await openCatalog(page);
  await expect(page.getByTestId("room-title")).toBeVisible();
  await expect(page.getByTestId("board-count")).toContainText("กระดาน");
  const boards = (await api.call("/api/boards")).data.boards.filter((board) => board.roomId === runtime.room.id);
  expect(boards.length).toBeGreaterThanOrEqual(3);
  await expect(page.getByTestId("board-card")).toHaveCount(boards.length);
  await expect(page.getByTestId("board-count")).toContainText(`${boards.length} กระดาน`);
  const health = await page.request.get("/api/health");
  expect(health.ok()).toBeTruthy();
  const body = await health.json();
  expect(body.ok).toBe(true);
  expect(body.commit).toMatch(/^[\w.-]+$/);
  await expect(page.locator("body")).not.toContainText("เกิดข้อผิดพลาด");
  expect(runtime.room.name).toBe("E2E Team");
});
