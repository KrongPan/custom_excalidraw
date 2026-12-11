import { test, expect } from "../helpers/fixtures.mjs";
import {
  allElements,
  drawShape,
  openBoard,
  openHistory,
  openToolsMenu,
  scene,
  settle,
  typeText,
  waitSaved,
  waitScene,
} from "../helpers/ui.mjs";

const unique = (prefix) => `${prefix} ${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

async function freshBoard(api, runtime, title = unique("Editor board")) {
  const board = await api.createBoard({ name: unique("editor"), roomId: runtime.room.id });
  await api.saveScene(board.id, {
    type: "excalidraw",
    version: 2,
    source: "boards-e2e",
    elements: [],
    appState: { viewBackgroundColor: "#ffffff" },
    files: {},
  });
  await api.renameBoard(board.id, title);
  return board;
}

test.describe("editor", () => {
  test("draws rectangle, ellipse, arrow and text, then persists across reload", async ({ alicePage: page, api, runtime }) => {
    const board = await freshBoard(api, runtime);
    await openBoard(page, board.id);

    await drawShape(page, "r", { x: 460, y: 250, width: 180, height: 110 });
    await drawShape(page, "o", { x: 720, y: 250, width: 130, height: 110 });
    await drawShape(page, "a", { x: 470, y: 460, width: 180, height: 0 });
    await typeText(page, 760, 480, "Hello E2E");
    await settle(page);

    const elements = await scene(page);
    expect(elements.map((element) => element.type)).toEqual(expect.arrayContaining(["rectangle", "ellipse", "arrow", "text"]));
    const text = elements.find((element) => element.type === "text");
    expect(text.text).toBe("Hello E2E");

    await page.reload();
    await expect(page.locator(".excalidraw")).toBeVisible();
    await waitScene(page, (items) => items.length === 4, "4 elements after reload");
    const reloaded = await scene(page);
    expect(reloaded.find((element) => element.type === "text").text).toBe("Hello E2E");
  });

  test("wraps long Thai text instead of running off the board", async ({ alicePage: page, api, runtime }) => {
    const board = await freshBoard(api, runtime);
    await openBoard(page, board.id);
    const thai = "การทดสอบข้อความภาษาไทยที่ยาวมากโดยไม่มีการเว้นวรรคเพื่อตรวจสอบการตัดบรรทัดอัตโนมัติของกระดาน";
    await typeText(page, 500, 300, thai);
    await settle(page);
    const text = (await scene(page)).find((element) => element.type === "text");
    expect(text.text.replace(/\s+/g, "")).toBe(thai);
    expect(text.text).toContain("\n");
    expect(text.width).toBeLessThanOrEqual(1000);
    expect(text.height).toBeGreaterThan(40);
    const box = await page.locator(".excalidraw__canvas.interactive").boundingBox();
    expect(text.x + text.width).toBeLessThan(3000);
    expect(box.width).toBe(1440);
  });

  test("shows saving and saved states while the request is in flight", async ({ alicePage: page, api, runtime }) => {
    const board = await freshBoard(api, runtime);
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    await page.route(`**/api/boards/${board.id}`, async (route) => {
      if (route.request().method() === "PUT") await gate;
      await route.continue();
    });
    await openBoard(page, board.id);
    await drawShape(page, "r", { x: 480, y: 260, width: 160, height: 100 });
    await expect(page.getByTestId("save-status")).toHaveAttribute("data-state", "saving");
    release();
    await waitSaved(page);
    await expect(page.getByTestId("save-status")).toContainText("บันทึกแล้ว");
  });

  test("has one tools menu, extra tools, and the canvas minimap", async ({ alicePage: page, api, runtime }) => {
    const board = await freshBoard(api, runtime);
    await openBoard(page, board.id);
    await expect(page.locator(".tools-more")).toHaveCount(1);
    const menu = await openToolsMenu(page);
    await expect(menu).toBeVisible();
    await expect.poll(() => menu.locator(".tools-more-row").count()).toBeGreaterThan(1);
    await expect(menu).toContainText("สร้างตาราง");
    await page.keyboard.press("Escape");
    await expect(page.locator(".minimap")).toBeVisible();
  });

  test("keeps one dark/light theme for every board", async ({ alicePage: page, bobPage, api, runtime }) => {
    /* The theme is one browser preference, not scene data. Board B is toggled
       dark then light, as a reader would leave it; under the old per-board
       model that wrote light into B. Then A goes dark, and B must open dark. */
    const theme = (target) => target.evaluate(() => window.__boardsApi.getAppState().theme);
    const painted = (target) => target.evaluate(() => document.documentElement.dataset.theme);
    const legacy = await freshBoard(api, runtime, "Theme board light");
    const picked = await freshBoard(api, runtime, "Theme board dark");

    await openBoard(page, legacy.id);
    await expect.poll(() => theme(page), { timeout: 3000 }).toBe("light");
    await page.locator(".theme-toggle").click();
    await settle(page);
    expect(await theme(page)).toBe("dark");
    await page.locator(".theme-toggle").click();
    await settle(page);
    expect(await theme(page)).toBe("light");

    // Toggling no longer writes the theme into the board's scene.
    expect((await api.board(legacy.id)).appState?.theme).toBeUndefined();

    // A board saved under the old per-board model still cannot override this.
    await api.saveScene(legacy.id, {
      type: "excalidraw",
      version: 2,
      source: "boards-e2e",
      elements: [],
      appState: { viewBackgroundColor: "#ffffff", theme: "light" },
      files: {},
    });

    await openBoard(page, picked.id);
    await expect.poll(() => theme(page), { timeout: 3000 }).toBe("light");
    await page.locator(".theme-toggle").click();
    await settle(page);
    expect(await theme(page)).toBe("dark");

    await openBoard(page, legacy.id);
    await expect.poll(() => theme(page), { timeout: 3000 }).toBe("dark");
    expect(await painted(page)).toBe("dark");

    await page.locator(".theme-toggle").click();
    await settle(page);
    await openBoard(page, picked.id);
    await expect.poll(() => theme(page), { timeout: 3000 }).toBe("light");
    await page.reload();
    await expect(page.locator(".excalidraw")).toBeVisible();
    expect(await theme(page)).toBe("light");
    expect((await api.board(picked.id)).appState?.theme).toBeUndefined();

    // A second browser context has its own setting. A peer's save and the
    // incoming element sync must not repaint it.
    await bobPage.addInitScript(() => {
      try {
        localStorage.setItem("boards-theme", "light");
      } catch {
        /* private mode: the light default still applies */
      }
    });
    await openBoard(bobPage, picked.id);
    await expect.poll(() => theme(bobPage), { timeout: 3000 }).toBe("light");

    await openBoard(page, picked.id);
    await page.locator(".theme-toggle").click();
    await settle(page);
    await drawShape(page, "r", { x: 460, y: 250, width: 180, height: 110 });
    await settle(page);

    await waitScene(
      bobPage,
      (elements) => elements.some((element) => element.type === "rectangle"),
      "the second browser did not receive the peer's element",
    );
    expect(await theme(bobPage)).toBe("light");
    expect(await painted(bobPage)).toBe("light");

    await bobPage.reload();
    await expect(bobPage.locator(".excalidraw")).toBeVisible();
    expect(await theme(bobPage)).toBe("light");
  });

  test("goes back to the board's room", async ({ alicePage: page, api, runtime }) => {
    const board = await freshBoard(api, runtime);
    await openBoard(page, board.id);
    await page.getByTestId("back-to-catalog").click();
    await expect(page.locator("#boards")).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`room=${runtime.room.id}`));
  });

  test("lists and restores a previous save from history", async ({ alicePage: page, api, runtime }) => {
    const board = await freshBoard(api, runtime);
    await openBoard(page, board.id);
    await drawShape(page, "r", { x: 440, y: 240, width: 140, height: 90 });
    await settle(page);
    const one = await scene(page);
    expect(one).toHaveLength(1);
    await drawShape(page, "o", { x: 700, y: 240, width: 120, height: 90 });
    await settle(page);
    expect(await scene(page)).toHaveLength(2);

    await openHistory(page);
    const rows = page.locator(".history-row");
    await expect.poll(() => rows.count()).toBeGreaterThan(0);
    await rows.first().click();
    await expect(page.locator(".history-preview-stage")).toBeVisible();
    await page.locator('.history-actions button[data-action="restore"]').click();
    await page.locator('.history-actions button[data-action="restore-confirm"]').click();
    await waitScene(page, (items) => items.length === 1, "restored scene has one element", 20_000);
    await page.locator('[aria-label="ปิดประวัติ"]').click();
    await expect(page.locator(".history-body")).toBeHidden();
  });

  test("sticky note tool is absent, so it is not silently skipped [not tested]", async () => {
    test.skip(true, "No sticky-note tool exists in app/src; brief says report absent feature rather than invent coverage");
  });

  test("arrow magnet is absent, so it is not silently skipped [not tested]", async () => {
    test.skip(true, "No arrow-magnet implementation exists in app/src; brief says report absent feature rather than invent coverage");
  });
});
