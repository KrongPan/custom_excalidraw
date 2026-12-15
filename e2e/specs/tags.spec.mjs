import { test, expect } from "../helpers/fixtures.mjs";
import { boardCard, openCatalog, trackStatusWrites } from "../helpers/ui.mjs";

const unique = (prefix) => `${prefix} ${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

async function newBoard(api, roomId, title) {
  const board = await api.createBoard({ name: unique("tag-board"), roomId });
  await api.renameBoard(board.id, title);
  return board;
}

async function createTagViaUi(page, name, color = "violet") {
  await page.locator("#tag-manage").click();
  await expect(page.locator("#tag-modal")).toBeVisible();
  await page.locator("#tag-name-input").fill(name);
  await page.locator(`#tag-color-new input[name="tag-color"][value="${color}"]`).check({ force: true });
  await page.locator("#tag-create").click();
  const row = page.locator("#tag-list .tag-row").filter({ hasText: name }).first();
  await expect(row).toBeVisible();
  return row;
}

function tagSection(page, tagId) {
  return page.locator(`section.board-section[data-section-kind="tag"][data-tag="${tagId}"]`);
}

async function openTagView(page) {
  await page.locator('[data-groupby="tag"]').click();
  await expect(page.locator('[data-groupby="tag"]')).toHaveAttribute("aria-checked", "true");
  await expect(page.locator("#tagbar")).toBeVisible();
}

async function openCardTagPicker(page, title) {
  const card = boardCard(page, title);
  await card.locator("button.card-tags").click();
  await expect(page.locator("#tag-popover")).toBeVisible();
  return card;
}

test.describe("tags", () => {
  test("creates, renames, recolours and deletes a tag from the manager", async ({ alicePage: page, api, runtime }) => {
    await openCatalog(page, { room: runtime.room.id });
    await openTagView(page);
    const before = unique("Priority");
    const row = await createTagViaUi(page, before, "violet");
    await expect(row.locator(".tag-dot")).toHaveAttribute("data-color", "violet");
    const created = (await api.tags(runtime.room.id)).find((tag) => tag.name === before);
    expect(created?.id).toBeTruthy();

    await row.locator('[data-tag-act="edit"]').click();
    const editing = page.locator(`#tag-list .tag-row[data-tag-id="${created.id}"]`);
    await editing.locator(".tag-row-name").fill(`${before} renamed`);
    await editing.locator(".tag-row-color").selectOption("amber");
    await editing.locator('[data-tag-act="save"]').click();
    const renamed = page.locator(`#tag-list .tag-row[data-tag-id="${created.id}"]`);
    await expect(renamed.locator(".tag-row-title")).toHaveText(`${before} renamed`);
    await expect(renamed.locator(".tag-dot")).toHaveAttribute("data-color", "amber");
    await expect.poll(async () => (await api.tags(runtime.room.id)).find((tag) => tag.id === created.id)?.name).toBe(`${before} renamed`);

    await renamed.locator('[data-tag-act="del"]').click();
    await expect(page.locator("#tag-del-modal")).toBeVisible();
    await page.locator("#tag-del-confirm").click();
    await expect(renamed).toHaveCount(0);
    await expect.poll(async () => (await api.tags(runtime.room.id)).some((tag) => tag.id === created.id)).toBe(false);
    await page.locator("#tag-close").click();
    await expect(page.locator("#tag-modal")).toBeHidden();
  });

  test("tags a board through its picker and shows the tag in the Tag view", async ({ alicePage: page, api, runtime }) => {
    const board = await newBoard(api, runtime.room.id, "Tagged board");
    const tag = await api.createTag(runtime.room.id, { name: unique("Customer"), color: "teal" });
    await openCatalog(page, { room: runtime.room.id });

    const card = await openCardTagPicker(page, "Tagged board");
    await page.locator(`#tag-popover input[data-tag-id="${tag.id}"]`).check({ force: true });
    await expect(card.locator(`.tag-chip[data-tag-id="${tag.id}"]`)).toBeVisible();
    await expect.poll(async () => (await api.boardTags(board.id)).map((one) => one.id)).toContain(tag.id);
    await page.keyboard.press("Escape");

    await openTagView(page);
    await expect(tagSection(page, tag.id).locator(`.card[data-slug="${board.id}"]`)).toBeVisible();
  });

  test("filters the catalogue by a tag and restores all boards", async ({ alicePage: page, api, runtime }) => {
    const tagged = await newBoard(api, runtime.room.id, "Only tagged board");
    const tag = await api.createTag(runtime.room.id, { name: unique("Filter"), color: "rose" });
    await api.addBoardTag(tagged.id, tag.id);
    await openCatalog(page, { room: runtime.room.id });
    await openTagView(page);

    const chip = page.locator(`#tag-chips .tag-filter-chip[data-tag="${tag.id}"]`);
    await expect(chip).toBeVisible();
    await chip.click();
    await expect(chip).toHaveAttribute("aria-pressed", "true");
    await expect(boardCard(page, "Only tagged board")).toBeVisible();
    await expect(boardCard(page, "Sprint 42")).toBeHidden();

    await page.locator('#tag-chips .tag-filter-chip[data-tag="all"]').click();
    await expect(page.locator('#tag-chips .tag-filter-chip[data-tag="all"]')).toHaveAttribute("aria-pressed", "true");
    await expect(boardCard(page, "Sprint 42")).toBeVisible();
  });

  test("the Tag view frames are static and the card menu offers no status move", async ({ alicePage: page, api, runtime }) => {
    const board = await newBoard(api, runtime.room.id, "Static tag board");
    const tag = await api.createTag(runtime.room.id, { name: unique("Static"), color: "blue" });
    await api.addBoardTag(board.id, tag.id);
    await openCatalog(page, { room: runtime.room.id });
    await openTagView(page);

    const from = tagSection(page, tag.id).locator(`.card[data-slug="${board.id}"]`);
    await expect(from).toBeVisible();
    await expect(from).toHaveAttribute("draggable", "false");
    const before = (await api.call(`/api/boards/${board.id}/meta`)).data.statusId;
    const writes = trackStatusWrites(page);
    await from.dragTo(page.locator('section.board-section[data-section-kind="tag"]').last().locator(".sect-head"), { timeout: 5_000 }).catch(() => {});
    expect(writes.writes).toHaveLength(0);
    writes.stop();
    expect((await api.call(`/api/boards/${board.id}/meta`)).data.statusId).toBe(before);
    await expect(from).toBeVisible();

    await from.locator("button.card-menu-btn").click();
    await expect(page.locator('[data-action="open-status"]')).toHaveCount(0);
    await expect(page.locator('[data-action="commit-status"]')).toHaveCount(0);
    await page.keyboard.press("Escape");
  });
});
