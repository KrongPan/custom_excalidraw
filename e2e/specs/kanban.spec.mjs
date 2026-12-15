import { test, expect } from "../helpers/fixtures.mjs";
import { boardCard, openCatalog, trackStatusWrites } from "../helpers/ui.mjs";

const unique = (prefix) => `${prefix} ${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

async function freshRoom(api) {
  const room = await api.createRoom({ name: unique("Kanban room"), color: "violet" });
  const statuses = await api.statuses(room.id);
  return { room, statuses: statuses.statuses, byName: Object.fromEntries(statuses.statuses.map((one) => [one.name, one])) };
}

async function newBoard(api, roomId, title) {
  const board = await api.createBoard({ name: unique("kanban-board"), roomId });
  await api.renameBoard(board.id, title);
  return board;
}

async function openKanban(page) {
  await page.locator('.view-btn[data-view="kanban"]').click();
  await expect(page.locator("body")).toHaveAttribute("data-view", "kanban");
  await expect(page.locator(".board-section").first()).toBeVisible();
}

async function openKanbanByTag(page) {
  await openKanban(page);
  await page.locator('#groupby [data-groupby="tag"]').click();
  await expect(page.locator('#groupby [data-groupby="tag"]')).toHaveAttribute("aria-checked", "true");
}

const statusColumn = (page, id) =>
  page.locator(`section.board-section[data-section-kind="status"][data-status="${id}"]`);
const tagColumn = (page, id) =>
  page.locator(`section.board-section[data-section-kind="tag"][data-tag="${id}"]`);

test.describe("kanban", () => {
  test("is a fourth layout whose default columns are the room statuses", async ({ alicePage: page, api }) => {
    const seeded = await freshRoom(api);
    await openCatalog(page, { room: seeded.room.id });
    await expect(page.locator(".view-btn")).toHaveCount(4);
    await openKanban(page);

    await expect(page.locator("#groupby [data-groupby]")).toHaveCount(2);
    await expect(page.locator('#groupby [data-groupby="status"]')).toHaveAttribute("aria-checked", "true");
    for (const name of ["ToDo", "InProgress", "Done"]) {
      await expect(page.locator(".board-section .sect-name").filter({ hasText: new RegExp(`^${name}$`) })).toBeVisible();
    }
    await expect(page.locator(".board-section")).toHaveCount(3);

    // the choice survives a reload like grid, list and bento do
    await page.reload();
    await expect(page.locator("body")).toHaveAttribute("data-view", "kanban");
    await expect(page.locator('[data-groupby="status"]')).toHaveAttribute("aria-checked", "true");
    await expect(page.locator(".board-section").first()).toBeVisible();
  });

  test("a drag between status columns moves the card and the menu does the same for touch", async ({ alicePage: page, api }) => {
    const seeded = await freshRoom(api);
    await page.setViewportSize({ width: 1440, height: 1400 });
    await newBoard(api, seeded.room.id, "Kanban source");
    await openCatalog(page, { room: seeded.room.id });
    await openKanban(page);
    const board = (await api.call("/api/boards")).data.boards.find((one) => one.title === "Kanban source");
    const todo = seeded.byName.ToDo;
    const doing = seeded.byName.InProgress;
    expect((await api.call(`/api/boards/${board.id}/meta`)).data.statusId).toBe(doing.id);

    const card = statusColumn(page, doing.id).locator(`.card[data-slug="${board.id}"]`);
    await expect(card).toBeVisible();
    await card.dragTo(statusColumn(page, todo.id).locator(".sect-head"));
    await expect(statusColumn(page, todo.id).locator(`.card[data-slug="${board.id}"]`)).toBeVisible();
    await expect.poll(async () => (await api.call(`/api/boards/${board.id}/meta`)).data.statusId).toBe(todo.id);

    await statusColumn(page, todo.id).locator(`.card[data-slug="${board.id}"] button.card-menu-btn`).click();
    const menu = page.locator("#card-menu");
    await expect(menu).toBeVisible();
    await menu.locator('[data-action="open-status"]').click();
    await menu.locator(`[data-action="commit-status"][data-value="${seeded.byName.Done.id}"]`).click();
    await expect(statusColumn(page, seeded.byName.Done.id).locator(`.card[data-slug="${board.id}"]`)).toBeVisible();
    await expect.poll(async () => (await api.call(`/api/boards/${board.id}/meta`)).data.statusId).toBe(seeded.byName.Done.id);
  });

  test("status columns show the filtered count and keep the same column set", async ({ alicePage: page, api }) => {
    const seeded = await freshRoom(api);
    const board = await newBoard(api, seeded.room.id, "Menu kanban board");
    await openCatalog(page, { room: seeded.room.id });
    await openKanban(page);
    await expect(statusColumn(page, seeded.byName.InProgress.id).locator(`.card[data-slug="${board.id}"]`)).toBeVisible();
    await page.locator("#q").fill("Menu kanban board");
    await expect(boardCard(page, "Menu kanban board")).toBeVisible();
    await expect(page.locator(".board-section")).toHaveCount(3);
    await expect(statusColumn(page, seeded.byName.ToDo.id).locator(".card:not([hidden])")).toHaveCount(0);
  });

  test("the Tag view in Kanban is static", async ({ alicePage: page, api }) => {
    const seeded = await freshRoom(api);
    const board = await newBoard(api, seeded.room.id, "Tag kanban board");
    const tag = await api.createTag(seeded.room.id, { name: unique("KTag"), color: "blue" });
    await api.updateTag(seeded.room.id, tag.id, { kanban: true });
    await api.addBoardTag(board.id, tag.id);
    await openCatalog(page, { room: seeded.room.id });
    await openKanbanByTag(page);
    const card = tagColumn(page, tag.id).locator(`.card[data-slug="${board.id}"]`);
    await expect(card).toBeVisible();
    await expect(card).toHaveAttribute("draggable", "false");
    const before = (await api.call(`/api/boards/${board.id}/meta`)).data.statusId;
    const writes = trackStatusWrites(page);
    await card.dragTo(tagColumn(page, tag.id).locator(".sect-head"), { timeout: 5_000 }).catch(() => {});
    expect(writes.writes).toHaveLength(0);
    writes.stop();
    expect((await api.call(`/api/boards/${board.id}/meta`)).data.statusId).toBe(before);
  });
  test("at 390px the columns are 85vw and scroll horizontally", async ({ alicePage: page, api }) => {
    const seeded = await freshRoom(api);
    await page.setViewportSize({ width: 390, height: 844 });
    await openCatalog(page, { room: seeded.room.id });
    await openKanban(page);
    const box = await page.locator(".board-section").first().boundingBox();
    expect(Math.round(box.width)).toBeGreaterThanOrEqual(325);
    expect(Math.round(box.width)).toBeLessThanOrEqual(338);
    const strip = await page.locator("#sections").evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
      snap: getComputedStyle(el).scrollSnapType,
    }));
    expect(strip.scrollWidth).toBeGreaterThan(strip.clientWidth);
    expect(strip.snap).toContain("x");
  });
});
