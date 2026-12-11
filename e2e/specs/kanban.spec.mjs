import { test, expect } from "../helpers/fixtures.mjs";
import { boardCard, openCatalog } from "../helpers/ui.mjs";

const unique = (prefix) => `${prefix} ${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

async function freshRoom(api) {
  return api.createRoom({ name: unique("Kanban room"), color: "violet" });
}

async function newBoard(api, roomId, title) {
  const board = await api.createBoard({ name: unique("kanban-board"), roomId });
  await api.renameBoard(board.id, title);
  return board;
}

async function createGroup(page, name, color = "violet") {
  await page.locator("#group-new").click();
  await expect(page.locator("#group-modal")).toBeVisible();
  await page.locator("#group-name").fill(name);
  await page.locator(`#group-colors input[name="group-color"][value="${color}"]`).check({ force: true });
  await page.locator("#group-save").click();
  await expect(page.locator("#group-modal")).toBeHidden();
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

const tagColumn = (page, id) =>
  page.locator(`section.board-section[data-section-kind="tag"][data-tag="${id}"]`);
const groupColumn = (page, id) =>
  page.locator(`section.board-section[data-section-kind="group"][data-group="${id}"]`);
const noTagColumn = (page) => page.locator('section.board-section[data-group="__notag__"]');
const noGroupColumn = (page) => page.locator('section.board-section[data-group="__none__"]');

test.describe("kanban", () => {
  test("is a fourth layout with ToDo / InProgress / Done columns by tag", async ({ alicePage: page, api }) => {
    const room = await freshRoom(api);
    await openCatalog(page, { room: room.id });
    await expect(page.locator(".view-btn")).toHaveCount(4);
    await openKanban(page);

    await expect(page.locator("#groupby [data-groupby]")).toHaveCount(2);
    // the default ดูตาม is กลุ่ม, so the first Kanban is by group
    await expect(page.locator('#groupby [data-groupby="group"]')).toHaveAttribute("aria-checked", "true");
    await page.locator('#groupby [data-groupby="tag"]').click();
    await expect(page.locator('#groupby [data-groupby="tag"]')).toHaveAttribute("aria-checked", "true");
    await expect(page.locator('#kanban-cols')).toBeVisible();
    for (const name of ["ToDo", "InProgress", "Done", "ไม่มี tag"]) {
      await expect(page.locator(".board-section .sect-name").filter({ hasText: new RegExp(`^${name}$`) })).toBeVisible();
    }
    const columns = await page.locator(".board-section").count();
    expect(columns).toBeGreaterThanOrEqual(4);

    // the choice survives a reload like grid, list and bento do
    await page.reload();
    await expect(page.locator("body")).toHaveAttribute("data-view", "kanban");
    await expect(page.locator(".board-section").first()).toBeVisible();
  });

  test("by group draws one column per group and a drag moves the board", async ({ alicePage: page, api }) => {
    const room = await freshRoom(api);
    await page.setViewportSize({ width: 1440, height: 1400 });
    await newBoard(api, room.id, "Group source");
    await openCatalog(page, { room: room.id });
    await createGroup(page, unique("Kanban A"));
    await createGroup(page, unique("Kanban B"));
    const groups = (await api.call("/api/groups")).data.groups;
    const source = groups.find((one) => one.name.startsWith("Kanban A"));
    const target = groups.find((one) => one.name.startsWith("Kanban B"));
    expect(source?.id && target?.id).toBeTruthy();
    const board = (await api.call("/api/boards")).data.boards.find((one) => one.title === "Group source");
    await api.setGroup(board.id, source.id);
    await page.reload();
    await expect(page.locator("#boards")).toBeVisible();

    await openKanban(page);
    await page.locator('#groupby [data-groupby="group"]').click();
    await expect(page.locator('#groupby [data-groupby="group"]')).toHaveAttribute("aria-checked", "true");
    await expect(groupColumn(page, source.id)).toBeVisible();
    await expect(groupColumn(page, target.id)).toBeVisible();
    await expect(noGroupColumn(page)).toBeVisible();
    const card = groupColumn(page, source.id).locator(`.card[data-slug="${board.id}"]`);
    await expect(card).toBeVisible();
    await expect(card.locator("button.card-menu-btn")).toBeVisible();

    await card.dragTo(groupColumn(page, target.id).locator(".sect-head"));
    await expect(groupColumn(page, target.id).locator(`.card[data-slug="${board.id}"]`)).toBeVisible();
    await expect.poll(async () => (await api.call("/api/boards")).data.boards.find((one) => one.id === board.id)?.groupId).toBe(target.id);
  });

  test("by tag swaps tags on drop and handles ไม่มี tag in both directions", async ({ alicePage: page, api }) => {
    const room = await freshRoom(api);
    const board = await newBoard(api, room.id, "Tag kanban board");
    const from = await api.createTag(room.id, { name: unique("KFrom"), color: "blue" });
    const to = await api.createTag(room.id, { name: unique("KTo"), color: "amber" });
    await api.updateTag(room.id, from.id, { kanban: true });
    await api.updateTag(room.id, to.id, { kanban: true });
    // only three columns so both drag ends fit on a 1440px screen
    for (const name of ["ToDo", "InProgress", "Done"]) {
      const tag = (await api.tags(room.id)).find((one) => one.name === name);
      if (tag) await api.updateTag(room.id, tag.id, { kanban: false });
    }
    await api.addBoardTag(board.id, from.id);

    await openCatalog(page, { room: room.id });
    await openKanbanByTag(page);
    const card = tagColumn(page, from.id).locator(`.card[data-slug="${board.id}"]`);
    await expect(card).toBeVisible();
    await card.dragTo(tagColumn(page, to.id).locator(".sect-head"));
    await expect(tagColumn(page, to.id).locator(`.card[data-slug="${board.id}"]`)).toBeVisible();
    await expect.poll(async () => (await api.boardTags(board.id)).map((one) => one.id)).toEqual([to.id]);

    // to ไม่มี tag removes the source tag
    await tagColumn(page, to.id).locator(`.card[data-slug="${board.id}"]`).dragTo(noTagColumn(page).locator(".sect-head"));
    await expect(noTagColumn(page).locator(`.card[data-slug="${board.id}"]`)).toBeVisible();
    await expect.poll(async () => (await api.boardTags(board.id)).length).toBe(0);

    // and from ไม่มี tag adds the target tag
    await noTagColumn(page).locator(`.card[data-slug="${board.id}"]`).dragTo(tagColumn(page, from.id).locator(".sect-head"));
    await expect(tagColumn(page, from.id).locator(`.card[data-slug="${board.id}"]`)).toBeVisible();
    await expect.poll(async () => (await api.boardTags(board.id)).map((one) => one.id)).toEqual([from.id]);
  });

  test("the column picker turns a tag into a shared column", async ({ alicePage: page, api }) => {
    const room = await freshRoom(api);
    const tag = await api.createTag(room.id, { name: unique("KColumn"), color: "teal" });
    await openCatalog(page, { room: room.id });
    await openKanbanByTag(page);
    await expect(tagColumn(page, tag.id)).toHaveCount(0);

    await page.locator("#kanban-cols").click();
    await expect(page.locator("#tag-modal")).toBeVisible();
    const toggle = page.locator(`#tag-list .tag-row[data-tag-id="${tag.id}"] .tag-row-kanban input`);
    await expect(toggle).not.toBeChecked();
    await toggle.check({ force: true });
    await expect(tagColumn(page, tag.id)).toBeVisible();
    await expect.poll(async () => (await api.tags(room.id)).find((one) => one.id === tag.id)?.kanban).toBe(true);

    await toggle.uncheck({ force: true });
    await expect(tagColumn(page, tag.id)).toHaveCount(0);
    await expect.poll(async () => (await api.tags(room.id)).find((one) => one.id === tag.id)?.kanban).toBe(false);
    await page.locator("#tag-close").click();
  });

  test("ย้ายไป… moves a card without drag and filters keep the columns", async ({ alicePage: page, api }) => {
    const room = await freshRoom(api);
    const board = await newBoard(api, room.id, "Menu kanban board");
    const todo = (await api.tags(room.id)).find((one) => one.name === "ToDo");
    const doing = (await api.tags(room.id)).find((one) => one.name === "InProgress");
    await api.addBoardTag(board.id, todo.id);

    await openCatalog(page, { room: room.id });
    await openKanbanByTag(page);
    const card = tagColumn(page, todo.id).locator(`.card[data-slug="${board.id}"]`);
    await card.locator("button.card-menu-btn").click();
    const menu = page.locator("#card-menu");
    await expect(menu).toBeVisible();
    await menu.locator('[data-action="open-kanban"]').click();
    await menu.locator(`[data-action="kanban-move"][data-value="${doing.id}"]`).click();
    await expect(tagColumn(page, doing.id).locator(`.card[data-slug="${board.id}"]`)).toBeVisible();
    await expect.poll(async () => (await api.boardTags(board.id)).map((one) => one.id)).toEqual([doing.id]);

    await page.locator("#q").fill("Menu kanban board");
    await expect(boardCard(page, "Menu kanban board")).toBeVisible();
    await expect(page.locator(".board-section").first()).toBeVisible();
    await expect(tagColumn(page, todo.id)).toBeVisible();
    await expect(tagColumn(page, todo.id).locator(".card:not([hidden])")).toHaveCount(0);
  });

  test("at 390px the columns are 85vw and scroll horizontally", async ({ alicePage: page, api }) => {
    const room = await freshRoom(api);
    await page.setViewportSize({ width: 390, height: 844 });
    await openCatalog(page, { room: room.id });
    await openKanbanByTag(page);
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
