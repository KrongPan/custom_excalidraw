import { test, expect } from "../helpers/fixtures.mjs";
import { boardCard, openBoardMenu, openCatalog, openMenuForCard } from "../helpers/ui.mjs";

const unique = (prefix) => `${prefix} ${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

function roomRow(page, name) {
  return page.locator('a.room-row').filter({ hasText: name }).first();
}

async function gotoRoom(page, name, id) {
  await roomRow(page, name).click();
  await expect(page).toHaveURL(new RegExp(`room=${id}`));
}

test.describe("catalogue and rooms", () => {
  test("shows the room, its boards, a hydrated count and real thumbnails", async ({ alicePage: page, runtime }) => {
    await openCatalog(page, { room: runtime.room.id });
    await expect(page.getByTestId("room-title")).toHaveText(runtime.room.name);
    await expect(page.getByTestId("board-count")).toContainText("3");
    for (const title of ["Sprint 42", "Architecture map", "Release notes"]) {
      await expect(boardCard(page, title)).toBeVisible();
    }
    const image = boardCard(page, "Sprint 42").locator(".shot img");
    await expect(image).toBeVisible();
    await expect.poll(() => image.evaluate((img) => img.naturalWidth)).toBeGreaterThan(0);
  });

  test("search filters cards, shows an honest empty state and restores", async ({ alicePage: page, runtime }) => {
    await openCatalog(page, { room: runtime.room.id });
    const search = page.locator('input#q[type="search"]');
    await search.fill("Sprint");
    await expect(boardCard(page, "Sprint 42")).toBeVisible();
    await expect(boardCard(page, "Architecture map")).toBeHidden();
    await search.fill("ไม่มีกระดานแบบนี้แน่นอน");
    await expect(page.locator("#empty")).toBeVisible();
    await expect(page.locator("article.card:not([hidden])")).toHaveCount(0);
    await search.fill("");
    await expect(page.locator("article.card:not([hidden])")).toHaveCount(3);
  });

  test("switches card/list/bento views, keeps them across reload, and never scrolls sideways", async ({ alicePage: page, runtime }) => {
    await openCatalog(page, { room: runtime.room.id });
    for (const view of ["list", "bento", "card"]) {
      const button = page.locator(`.view-btn[data-view="${view}"]`);
      await button.click();
      await expect(button).toHaveAttribute("aria-checked", "true");
      await expect(page.locator("body")).toHaveAttribute("data-view", view);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    }
    await page.locator('.view-btn[data-view="list"]').click();
    await page.reload();
    await expect(page.locator("#boards")).toBeVisible();
    await expect(page.locator("body")).toHaveAttribute("data-view", "list");
    await expect(page.locator('.view-btn[data-view="list"]')).toHaveAttribute("aria-checked", "true");
  });

  test("bento view shows a real preview without hovering", async ({ alicePage: page, runtime }) => {
    await openCatalog(page, { room: runtime.room.id });
    await page.locator('.view-btn[data-view="bento"]').click();
    const image = boardCard(page, "Sprint 42").locator(".shot img");
    await expect(image).toBeVisible();
    await expect.poll(() => image.evaluate((img) => img.naturalWidth)).toBeGreaterThan(0);
  });

  test("navigates rooms via the sidebar and ?room= without leaking boards", async ({ alicePage: page, runtime }) => {
    await openCatalog(page, { room: runtime.room.id });
    await gotoRoom(page, runtime.studio.name, runtime.studio.id);
    await expect(page).toHaveURL(new RegExp(`room=${runtime.studio.id}`));
    await expect(boardCard(page, "Studio board")).toBeVisible();
    await expect(boardCard(page, "Sprint 42")).toHaveCount(0);
    await gotoRoom(page, runtime.room.name, runtime.room.id);
    await expect(boardCard(page, "Sprint 42")).toBeVisible();
    await expect(boardCard(page, "Studio board")).toHaveCount(0);
  });

  test("collapses the desktop room rail to an initial-only strip and remembers it", async ({ alicePage: page, runtime }) => {
    await openCatalog(page, { room: runtime.room.id });
    await expect(page.locator(".side")).toHaveCSS("width", "240px");
    await page.locator("#side-collapse").click();
    await expect(page.locator("html")).toHaveAttribute("data-side", "collapsed");
    await expect(page.locator(".side")).toHaveCSS("width", "56px");
    await expect(page.locator(".room-row-name").first()).toBeHidden();
    await expect(page.locator(".room-initial").first()).toBeVisible();
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-side", "collapsed");
    await expect(page.locator(".side")).toHaveCSS("width", "56px");
    await page.locator("#side-collapse").click();
    await expect(page.locator("html")).not.toHaveAttribute("data-side", "collapsed");
    await expect(page.locator(".side")).toHaveCSS("width", "240px");
  });

  test("switches rooms from the collapsed rail and renders when storage is unavailable", async ({ alicePage: page, runtime }) => {
    await openCatalog(page, { room: runtime.room.id });
    await page.locator("#side-collapse").click();
    await expect(page.locator("html")).toHaveAttribute("data-side", "collapsed");
    await page.locator(`a.room-row[data-room="${runtime.studio.id}"]`).click();
    await expect(page).toHaveURL(new RegExp(`room=${runtime.studio.id}`));
    await expect(page.getByTestId("room-title")).toHaveText(runtime.studio.name);
    await expect(page.locator("html")).toHaveAttribute("data-side", "collapsed");
    await expect(page.locator(".side")).toHaveCSS("width", "56px");

    await page.addInitScript(() => {
      Object.defineProperty(Storage.prototype, "getItem", {
        configurable: true,
        value() { throw new DOMException("storage unavailable", "SecurityError"); },
      });
      Object.defineProperty(Storage.prototype, "setItem", {
        configurable: true,
        value() { throw new DOMException("storage unavailable", "SecurityError"); },
      });
    });
    await page.reload();
    await expect(page.getByTestId("room-title")).toHaveText(runtime.studio.name);
    await expect(page.locator("html")).not.toHaveAttribute("data-side", "collapsed");
    await expect(page.locator(".side")).toHaveCSS("width", "240px");
    await expect(page.locator("#side-collapse")).toBeVisible();
    await expect(page.locator("#boards")).toBeVisible();
  });

  test("remembers the last room on a plain reload and applies per-board themes", async ({ alicePage: page, runtime }) => {
    await openCatalog(page, { room: runtime.studio.id });
    await expect(page.getByTestId("room-title")).toHaveText(runtime.studio.name);
    await page.goto("/");
    await expect(page.getByTestId("room-title")).toHaveText(runtime.studio.name);
    await expect(boardCard(page, "Studio board")).toBeVisible();

    await page.locator("#theme-toggle").click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.locator("#theme-toggle").click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  });

  test("creates a board, renames it, downloads it and deletes it with confirmation", async ({ alicePage: page, api, runtime }) => {
    const title = unique("E2E board");
    await openCatalog(page, { room: runtime.room.id });
    const before = await page.locator("article.card").count();
    await page.locator("#new-board").click();
    await expect(page.locator("#type-modal")).toBeVisible();
    await page.locator('#type-modal .type-choice[data-type="excalidraw"]').click();
    await expect(page.locator(".excalidraw")).toBeVisible({ timeout: 20_000 });
    await expect(page).toHaveURL(/\/b\/[A-Za-z0-9_-]+$/);
    const id = new URL(page.url()).pathname.split("/").pop();
    await page.locator("[data-testid=back-to-catalog]").click();
    await expect(page.locator("#boards")).toBeVisible();

    const fresh = boardCard(page, "Untitled");
    const targetCard = (await fresh.count()) ? fresh : page.locator(`article.card[data-slug="${id}"]`);
    const menu = await openMenuForCard(targetCard);
    await menu.locator('[data-action="rename"]').click();
    await expect(page.locator("#rename-modal")).toBeVisible();
    await page.locator("#rename-input").fill(title);
    await page.locator("#rename-save").click();
    await expect(page.locator("#rename-modal")).toBeHidden();
    await expect(boardCard(page, title)).toBeVisible();
    await expect(page.locator("article.card")).toHaveCount(before + 1);

    const download = boardCard(page, title).locator('.actions a[download]');
    expect(await download.getAttribute("href")).toMatch(/\.excalidraw$/);
    expect((await api.call(`/api/boards/${id}`)).status).toBe(200);
    expect((await api.call(`/api/boards/${id}/meta`)).data.roomId).toBe(runtime.room.id);

    const deleteMenu = await openBoardMenu(page, title);
    await deleteMenu.locator('[data-action="delete"]').click();
    await expect(page.locator("#del-modal")).toBeVisible();
    const hold = page.locator("#del-hold");
    const box = await hold.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(1400);
    await page.mouse.up();
    await expect(page.locator("#del-modal")).toBeHidden({ timeout: 8000 });
    await expect(page.locator(`article.card[data-slug="${id}"]`)).toHaveCount(0);
    expect((await api.call(`/api/boards/${id}`)).status).toBe(404);
  });

  test("moves a board to another room through the card popover", async ({ alicePage: page, api, runtime }) => {
    const room = await api.createRoom({ name: unique("Move target"), color: "teal" });
    const board = await api.createBoard({ name: unique("Move me"), roomId: runtime.room.id });
    await api.renameBoard(board.id, "Move me");
    await openCatalog(page, { room: runtime.room.id });
    const menu = await openBoardMenu(page, "Move me");
    await menu.locator('[data-action="open-room"]').click();
    await menu.locator(`[data-action="move-room"][data-value="${room.id}"]`).click();
    await expect(page.locator("#move-modal")).toBeVisible();
    await page.locator("#move-confirm").click();
    await expect(page.locator("#move-modal")).toBeHidden();
    await expect(boardCard(page, "Move me")).toHaveCount(0);
    expect((await api.call(`/api/boards/${board.id}/meta`)).data.roomId).toBe(room.id);
  });

  test("creates, renames, recolours and deletes an empty room", async ({ alicePage: page, runtime }) => {
    const name = unique("QA Lab");
    const renamed = `${name} renamed`;
    await openCatalog(page, { room: runtime.room.id });
    await page.locator("#room-new").click();
    await expect(page.locator("#room-modal")).toBeVisible();
    await page.locator("#room-name").fill(name);
    await page.locator('#room-modal input[name="room-color"][value="teal"]').check({ force: true });
    await page.locator("#room-save").click();
    await expect(page.locator("#room-modal")).toBeHidden();
    await expect(roomRow(page, name)).toBeVisible();

    await roomRow(page, name).click();
    await page.locator("#room-edit").click();
    await page.locator("#room-name").fill(renamed);
    await page.locator('#room-modal input[name="room-color"][value="amber"]').check({ force: true });
    await page.locator("#room-save").click();
    await expect(roomRow(page, renamed)).toBeVisible();

    await roomRow(page, renamed).click();
    await page.locator("#room-edit").click();
    await page.locator("#room-delete").click();
    await expect(page.locator("#room-delete")).toHaveAttribute("data-armed", "1");
    await page.locator("#room-delete").click();
    await expect(page.locator("#room-modal")).toBeHidden();
    await expect(roomRow(page, renamed)).toHaveCount(0);
  });

  test("adds, changes and removes a room member", async ({ alicePage: page, api, runtime }) => {
    const room = await api.createRoom({ name: unique("Members"), color: "violet" });
    await openCatalog(page, { room: room.id });
    await page.locator("#room-edit").click();
    await page.locator("#room-add-id").fill("bob");
    const bobResult = page.locator("#room-add-results .person-option").filter({ hasText: "Bob Viewer" });
    await expect(bobResult).toBeVisible();
    await bobResult.click();
    await expect(page.locator("#room-add-btn")).toBeEnabled();
    await page.locator("#room-add-btn").click();
    const bobRow = page.locator("#room-member-list li").filter({ hasText: "Bob Viewer" });
    await expect(bobRow).toBeVisible();
    await bobRow.locator("select").selectOption("editor");
    await expect.poll(async () => (await api.call(`/api/rooms/${room.id}/members`)).data.members.some((one) => one.userId === "bob")).toBe(true);
    await bobRow.locator("button.mb-remove").click();
    await expect.poll(async () => (await api.call(`/api/rooms/${room.id}/members`)).data.members.some((one) => one.userId === "bob")).toBe(false);
  });

  test("admin gets destructive controls while members and outsiders do not", async ({ alicePage: page, bobPage, carolPage, runtime }) => {
    await openCatalog(page, { room: runtime.room.id });
    await expect(page.locator("#room-edit")).toBeVisible();
    await expect(page.locator("#room-delete")).toBeHidden(); // hidden until the edit dialog opens
    const aliceMenu = await openBoardMenu(page, "Release notes");
    await expect(aliceMenu.locator('[data-action="delete"]')).toBeVisible();
    await page.keyboard.press("Escape");

    await openCatalog(bobPage, { room: runtime.room.id });
    await expect(bobPage.getByTestId("room-title")).toHaveText(runtime.room.name);
    const bobMenu = await openBoardMenu(bobPage, "Release notes");
    await expect(bobMenu.locator('[data-action="delete"]')).toHaveCount(0);
    await bobPage.keyboard.press("Escape");
    await bobPage.locator("#room-edit").click();
    await expect(bobPage.locator("#room-name")).toHaveAttribute("readonly", "");
    await expect(bobPage.locator("#room-delete")).toBeHidden();

    await carolPage.goto("/");
    await expect(carolPage.locator("body")).toContainText(/ยังไม่มีห้อง|ไม่มีห้อง/);
    await expect(carolPage.locator('a.room-row')).toHaveCount(0);
  });

  test("switching rooms refreshes the room heading and board count", async ({ alicePage: page, api, runtime }) => {
    const boards = (await api.call("/api/boards")).data.boards.filter((board) => board.roomId === runtime.studio.id);
    await openCatalog(page, { room: runtime.room.id });
    await roomRow(page, runtime.studio.name).click();
    await expect(page).toHaveURL(new RegExp(`room=${runtime.studio.id}`));
    await expect(page.getByTestId("room-title")).toHaveText(runtime.studio.name);
    await expect(page.getByTestId("board-count")).toHaveText(`${boards.length} กระดาน`);
  });
});
