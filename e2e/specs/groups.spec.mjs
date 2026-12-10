import { test, expect } from "../helpers/fixtures.mjs";
import { boardCard, openCatalog } from "../helpers/ui.mjs";

const unique = (prefix) => `${prefix} ${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

async function createGroup(page, name, color = "violet") {
  await page.locator("#group-new").click();
  await expect(page.locator("#group-modal")).toBeVisible();
  await page.locator("#group-name").fill(name);
  await page.locator(`#group-colors input[name="group-color"][value="${color}"]`).check({ force: true });
  await page.locator("#group-save").click();
  await expect(page.locator("#group-modal")).toBeHidden();
  await expect(page.locator("#group-chips .chip").filter({ hasText: name })).toBeVisible();
}

async function assignBoard(page, title, groupId) {
  const card = boardCard(page, title);
  await card.hover();
  await card.locator("button.card-group").click();
  await card.locator(`.group-menu input[type="radio"][value="${groupId}"]`).check({ force: true });
  const section = page.locator(`section.board-section[data-group="${groupId}"]`);
  await expect(section).toBeVisible();
  return section;
}

async function newBoard(api, roomId, title) {
  const board = await api.createBoard({ name: unique("group-board"), roomId });
  await api.renameBoard(board.id, title);
  return board;
}

test.describe("groups", () => {
  test("creates a group, files a board in it and keeps the section after reload", async ({ alicePage: page, api, runtime }) => {
    await newBoard(api, runtime.room.id, "Grouped board");
    await openCatalog(page, { room: runtime.room.id });
    const name = unique("Group");
    await createGroup(page, name);
    const groups = await api.call("/api/groups");
    const group = groups.data.groups.find((one) => one.name === name);
    expect(group?.id).toBeTruthy();
    const section = await assignBoard(page, "Grouped board", group.id);
    await expect(section.locator(".sect-name")).toHaveText(name);
    await expect(section).toContainText("Grouped board");

    await page.reload();
    await expect(page.locator("#boards")).toBeVisible();
    await expect(page.locator(`section.board-section[data-group="${group.id}"]`)).toContainText("Grouped board");
  });

  test("renames and recolours a group without touching its boards", async ({ alicePage: page, api, runtime }) => {
    await newBoard(api, runtime.room.id, "Rename group board");
    await openCatalog(page, { room: runtime.room.id });
    const name = unique("Before");
    await createGroup(page, name);
    const group = (await api.call("/api/groups")).data.groups.find((one) => one.name === name);
    const section = await assignBoard(page, "Rename group board", group.id);

    await section.locator('[data-act="group-rename"]').click();
    await expect(page.locator("#group-modal")).toBeVisible();
    await page.locator("#group-name").fill(`${name} renamed`);
    await page.locator('#group-colors input[name="group-color"][value="amber"]').check({ force: true });
    await page.locator("#group-save").click();
    await expect(page.locator("#group-modal")).toBeHidden();
    await expect(section.locator(".sect-name")).toHaveText(`${name} renamed`);
    await expect(section).toContainText("Rename group board");
    await expect(page.locator(`.chip[data-group="${group.id}"] .dot`)).toHaveClass(/amber/);
  });

  test("filters by group chip and restores all boards", async ({ alicePage: page, api, runtime }) => {
    await newBoard(api, runtime.room.id, "Only in chip group");
    await openCatalog(page, { room: runtime.room.id });
    const name = unique("Chip");
    await createGroup(page, name);
    const group = (await api.call("/api/groups")).data.groups.find((one) => one.name === name);
    await assignBoard(page, "Only in chip group", group.id);

    await page.locator(`.chip[data-group="${group.id}"]`).click();
    await expect(page.locator(`.chip[data-group="${group.id}"]`)).toHaveAttribute("aria-pressed", "true");
    await expect(boardCard(page, "Only in chip group")).toBeVisible();
    await expect(boardCard(page, "Sprint 42")).toBeHidden();
    await page.locator('.chip[data-group="all"]').click();
    await expect(page.locator('.chip[data-group="all"]')).toHaveAttribute("aria-pressed", "true");
    await expect(boardCard(page, "Sprint 42")).toBeVisible();
  });

  test("folds a group and remembers it across reload", async ({ alicePage: page, api, runtime }) => {
    await newBoard(api, runtime.room.id, "Fold group board");
    await openCatalog(page, { room: runtime.room.id });
    const name = unique("Fold");
    await createGroup(page, name);
    const group = (await api.call("/api/groups")).data.groups.find((one) => one.name === name);
    const section = await assignBoard(page, "Fold group board", group.id);
    await section.locator(".sect-toggle").click();
    await expect(section).toHaveAttribute("data-collapsed", "1");
    await expect(section.locator(".grid")).toBeHidden();
    await page.reload();
    await expect(page.locator(`section.board-section[data-group="${group.id}"]`)).toHaveAttribute("data-collapsed", "1");
  });

  test("deletes a group and leaves its boards in the room", async ({ alicePage: page, api, runtime }) => {
    await newBoard(api, runtime.room.id, "Delete group board");
    await openCatalog(page, { room: runtime.room.id });
    const name = unique("Delete");
    await createGroup(page, name);
    const group = (await api.call("/api/groups")).data.groups.find((one) => one.name === name);
    const section = await assignBoard(page, "Delete group board", group.id);
    await section.locator('[data-act="group-del"]').click();
    await expect(page.locator("#group-del-modal")).toBeVisible();
    await page.locator("#group-del-confirm").click();
    await expect(page.locator("#group-del-modal")).toBeHidden();
    await expect.poll(async () => (await api.call("/api/groups")).data.groups.some((one) => one.id === group.id)).toBe(false);
    await page.reload();
    await expect(page.locator("#boards")).toBeVisible();
    await expect(page.locator(`section.board-section[data-group="${group.id}"]`)).toHaveCount(0);
    await expect(boardCard(page, "Delete group board")).toBeVisible();
  });

  test("groups are scoped to their room", async ({ alicePage: page, api, runtime }) => {
    const name = unique("Studio only");
    await openCatalog(page, { room: runtime.studio.id });
    await createGroup(page, name);
    await page.goto(`/?room=${runtime.room.id}`);
    await expect(page.locator("#group-chips .chip").filter({ hasText: name })).toHaveCount(0);
    await page.goto(`/?room=${runtime.studio.id}`);
    await expect(page.locator("#group-chips .chip").filter({ hasText: name })).toBeVisible();
  });
});
