import { test, expect } from "../helpers/fixtures.mjs";
import { boardCard, openCatalog } from "../helpers/ui.mjs";

const unique = (prefix) => `${prefix} ${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

async function newBoard(api, roomId, title) {
  const board = await api.createBoard({ name: unique("tag-board"), roomId });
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
  await expect(page.locator("#group-chips .chip").filter({ hasText: name })).toBeVisible();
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

// Playwright scrolls a drag target into view before pressing the source; with a
// long catalogue that moves the source under the pointer. Give both frames one
// viewport so the native drag starts on the card the locator names.
async function fitWholeCatalogue(page) {
  const height = await page.evaluate(() =>
    Math.ceil(Math.max(document.documentElement.scrollHeight, document.body.scrollHeight)),
  );
  await page.setViewportSize({ width: 1440, height: Math.min(8000, Math.max(900, height)) });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(50);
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

  test("tags a board and a group through their pickers", async ({ alicePage: page, api, runtime }) => {
    const board = await newBoard(api, runtime.room.id, "Tagged board");
    const tag = await api.createTag(runtime.room.id, { name: unique("Customer"), color: "teal" });
    const groupName = unique("Tagged group");
    await openCatalog(page, { room: runtime.room.id });

    const card = await openCardTagPicker(page, "Tagged board");
    await page.locator(`#tag-popover input[data-tag-id="${tag.id}"]`).check({ force: true });
    await expect(card.locator(`.tag-chip[data-tag-id="${tag.id}"]`)).toBeVisible();
    await expect.poll(async () => (await api.boardTags(board.id)).map((one) => one.id)).toContain(tag.id);

    await createGroup(page, groupName);
    const group = (await api.call("/api/groups")).data.groups.find((one) => one.name === groupName);
    expect(group?.id).toBeTruthy();
    await api.setGroup(board.id, group.id);
    await page.reload();
    await expect(page.locator("#boards")).toBeVisible();
    const section = page.locator(`section.board-section[data-group="${group.id}"]`);
    await expect(section).toBeVisible();
    await section.locator(`.sect-tag-btn[data-group="${group.id}"]`).click();
    const groupMenu = page.locator("#tag-popover");
    await expect(groupMenu).toBeVisible();
    await groupMenu.locator(`input[data-tag-id="${tag.id}"]`).check({ force: true });
    await expect(section.locator(`.sect-tags .tag-chip[data-tag-id="${tag.id}"]`)).toBeVisible();
    await expect.poll(async () => (await api.groupTags(group.id)).map((one) => one.id)).toContain(tag.id);
  });

  test("filters the catalogue by a tag and restores all boards", async ({ alicePage: page, api, runtime }) => {
    const tagged = await newBoard(api, runtime.room.id, "Only tagged board");
    const tag = await api.createTag(runtime.room.id, { name: unique("Filter"), color: "rose" });
    await api.addBoardTag(tagged.id, tag.id);
    await openCatalog(page, { room: runtime.room.id });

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

  test("drag between group frames moves the board", async ({ alicePage: page, api, runtime }) => {
    // both frames must be on screen at once: a native HTML5 drag does not
    // auto-scroll the catalogue while the pointer is held down
    await page.setViewportSize({ width: 1440, height: 2400 });
    await newBoard(api, runtime.room.id, "Drag source");
    await openCatalog(page, { room: runtime.room.id });
    const sourceName = unique("Drag A");
    const targetName = unique("Drag B");
    await createGroup(page, sourceName);
    await createGroup(page, targetName);
    const groups = (await api.call("/api/groups")).data.groups;
    const source = groups.find((one) => one.name === sourceName);
    const target = groups.find((one) => one.name === targetName);
    expect(source?.id && target?.id).toBeTruthy();
    const anchor = await api.createBoard({ name: unique("anchor"), roomId: runtime.room.id });
    await api.renameBoard(anchor.id, "Drag target");
    await api.setGroup(anchor.id, target.id);
    const dragged = (await api.call("/api/boards")).data.boards.find((board) => board.title === "Drag source");
    expect(dragged).toBeTruthy();
    await api.setGroup(dragged.id, source.id);
    await page.reload();
    await expect(page.locator("#boards")).toBeVisible();
    await fitWholeCatalogue(page);

    const from = page.locator(`section.board-section[data-group="${source.id}"] .card[data-slug="${dragged.id}"]`);
    const to = page.locator(`section.board-section[data-group="${target.id}"] .sect-head`);
    await expect(from).toBeVisible();
    await expect(to).toBeVisible();
    await from.dragTo(to);
    await expect.poll(async () => (await api.call("/api/boards")).data.boards.find((board) => board.id === dragged.id)?.groupId).toBe(target.id);
    await expect(page.locator(`section.board-section[data-group="${target.id}"] .card[data-slug="${dragged.id}"]`)).toBeVisible();
  });

  test("drag between tag frames swaps the board's tag", async ({ alicePage: page, api, runtime }) => {
    const board = await newBoard(api, runtime.room.id, "Swap tag board");
    const anchor = await newBoard(api, runtime.room.id, "Swap anchor board");
    const fromTag = await api.createTag(runtime.room.id, { name: unique("Swap from"), color: "blue" });
    const toTag = await api.createTag(runtime.room.id, { name: unique("Swap to"), color: "amber" });
    await api.addBoardTag(board.id, fromTag.id);
    await api.addBoardTag(anchor.id, toTag.id);
    await openCatalog(page, { room: runtime.room.id });
    await openTagView(page);
    await fitWholeCatalogue(page);

    const from = tagSection(page, fromTag.id).locator(`.card[data-slug="${board.id}"]`);
    const to = tagSection(page, toTag.id);
    await expect(from).toBeVisible();
    await expect(to).toBeVisible();
    await from.dragTo(to);
    await expect.poll(async () => (await api.boardTags(board.id)).map((one) => one.id)).toEqual([toTag.id]);
    await expect(tagSection(page, toTag.id).locator(`.card[data-slug="${board.id}"]`)).toBeVisible();
  });

  test("an inherited group tag is shown but cannot be removed or dragged off", async ({ alicePage: page, api, runtime }) => {
    await page.setViewportSize({ width: 1440, height: 2400 });
    const groupName = unique("Inherit group");
    await newBoard(api, runtime.room.id, "Inherited board");
    await newBoard(api, runtime.room.id, "Inherited anchor");
    await openCatalog(page, { room: runtime.room.id });
    await createGroup(page, groupName);
    const group = (await api.call("/api/groups")).data.groups.find((one) => one.name === groupName);
    const inherited = await api.createTag(runtime.room.id, { name: unique("Inherited tag"), color: "violet" });
    const other = await api.createTag(runtime.room.id, { name: unique("Other tag"), color: "teal" });
    await api.addGroupTag(group.id, inherited.id);
    const boards = (await api.call("/api/boards")).data.boards;
    const board = boards.find((one) => one.title === "Inherited board");
    const anchor = boards.find((one) => one.title === "Inherited anchor");
    await api.setGroup(board.id, group.id);
    await api.setGroup(anchor.id, group.id);
    await api.addBoardTag(anchor.id, other.id);
    await page.reload();
    await expect(page.locator("#boards")).toBeVisible();

    const card = boardCard(page, "Inherited board");
    await expect(card.locator(`.tag-chip[data-tag-id="${inherited.id}"].inherited`)).toBeVisible();
    await openCardTagPicker(page, "Inherited board");
    const box = page.locator(`#tag-popover input[data-tag-id="${inherited.id}"]`);
    await expect(box).toBeDisabled();
    await expect(page.locator("#tag-popover .tag-note")).toContainText("มาจากกลุ่ม");
    await page.keyboard.press("Escape");

    await openTagView(page);
    await fitWholeCatalogue(page);
    const from = tagSection(page, inherited.id).locator(`.card[data-slug="${board.id}"]`);
    const to = tagSection(page, other.id).locator(".sect-head");
    await expect(from).toBeVisible();
    await expect(to).toBeVisible();
    await from.dragTo(to);
    await expect(page.locator("#toast")).toContainText("มาจากกลุ่ม");
    await expect.poll(async () => (await api.boardTags(board.id)).map((one) => one.id)).toEqual([inherited.id]);
    await expect(tagSection(page, inherited.id).locator(`.card[data-slug="${board.id}"]`)).toBeVisible();
  });
});
