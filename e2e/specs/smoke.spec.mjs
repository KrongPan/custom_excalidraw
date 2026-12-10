import { test, expect } from "../helpers/fixtures.mjs";
import { openCatalog } from "../helpers/ui.mjs";

test("application health and catalog render", async ({ alicePage: page, runtime }) => {
  await openCatalog(page);
  await expect(page.getByTestId("room-title")).toBeVisible();
  await expect(page.getByTestId("board-count")).toContainText("กระดาน");
  await expect(page.getByTestId("board-card")).toHaveCount(3);
  const health = await page.request.get("/api/health");
  expect(health.ok()).toBeTruthy();
  const body = await health.json();
  expect(body.ok).toBe(true);
  expect(body.commit).toMatch(/^[\w.-]+$/);
  await expect(page.locator("body")).not.toContainText("เกิดข้อผิดพลาด");
  expect(runtime.room.name).toBe("E2E Team");
});
