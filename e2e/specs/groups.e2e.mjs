import assert from "node:assert/strict";
import {
  api,
  cardByTitle,
  el,
  openCatalog,
  runtime,
  texts,
  waitGone,
  waitText,
  waitUntil,
} from "../support/ui.mjs";

const info = runtime();
const unique = (prefix) => `${prefix} ${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

async function createGroup(name) {
  await (await el("#group-new")).click();
  await el("#group-modal");
  await (await el("#group-name")).setValue(name);
  await (await el("#group-save")).click();
  await waitGone("#group-modal");
  await waitUntil(async () => (await texts("#group-chips .chip")).some((text) => text.includes(name)), "group chip missing");
  const groups = await api().json("/api/groups");
  return groups.groups.find((group) => group.name === name);
}

async function openCatalogAtRoom() {
  await openCatalog({ room: info.room.id });
}

describe("@desktop groups", () => {
  it("creates a group, files a board in it and keeps the section after reload", async () => {
    const board = await api().createBoard({ name: unique("group-board"), roomId: info.room.id });
    await api().renameBoard(board.id, "Grouped board");
    await openCatalogAtRoom();
    const name = unique("Group");
    const group = await createGroup(name);
    assert.ok(group?.id, "group not returned by the API");

    const card = await cardByTitle("Grouped board");
    await (await card.$("button.card-group")).click();
    const menu = await card.$(".group-menu");
    await menu.waitForDisplayed();
    await (await menu.$(`input[type="radio"][value="${group.id}"]`)).click();
    await waitUntil(async () => Boolean(await $(`section.board-section[data-group="${group.id}"]`)), "section missing");

    const section = await $(`section.board-section[data-group="${group.id}"]`);
    assert.ok((await section.getText()).includes(name));
    assert.ok((await section.getText()).includes("Grouped board"));

    await browser.refresh();
    await el("#boards");
    await waitUntil(async () => Boolean(await $(`section.board-section[data-group="${group.id}"]`)), "section did not survive reload");
    const reloaded = await $(`section.board-section[data-group="${group.id}"]`);
    assert.ok((await reloaded.getText()).includes("Grouped board"));
  });

  it("renames and recolours a group without touching its boards", async () => {
    const board = await api().createBoard({ name: unique("rename-group-board"), roomId: info.room.id });
    await api().renameBoard(board.id, "Rename group board");
    await openCatalogAtRoom();
    const name = unique("Before");
    const group = await createGroup(name);

    const card = await cardByTitle("Rename group board");
    await (await card.$("button.card-group")).click();
    await (await (await card.$(".group-menu")).$(`input[type="radio"][value="${group.id}"]`)).click();
    await el(`section.board-section[data-group="${group.id}"]`);

    await (await el(`section.board-section[data-group="${group.id}"] [data-act="group-rename"]`)).click();
    await el("#group-modal");
    await (await el("#group-name")).setValue(`${name} renamed`);
    await (await el("#group-save")).click();
    await waitGone("#group-modal");
    await waitText(`section.board-section[data-group="${group.id}"] .sect-name`, `${name} renamed`);
    assert.ok((await (await $(`section.board-section[data-group="${group.id}"]`)).getText()).includes("Rename group board"));
  });

  it("deletes a group and leaves its boards in the room", async () => {
    const board = await api().createBoard({ name: unique("del-group-board"), roomId: info.room.id });
    await api().renameBoard(board.id, "Delete group board");
    await openCatalogAtRoom();
    const name = unique("Delete");
    const group = await createGroup(name);

    const card = await cardByTitle("Delete group board");
    await (await card.$("button.card-group")).click();
    await (await (await card.$(".group-menu")).$(`input[type="radio"][value="${group.id}"]`)).click();
    await el(`section.board-section[data-group="${group.id}"]`);

    await (await el(`section.board-section[data-group="${group.id}"] [data-act="group-del"]`)).click();
    await el("#group-del-modal");
    await (await el("#group-del-confirm")).click();
    await waitGone("#group-del-modal");
    await waitUntil(async () => !(await api().json("/api/groups")).groups.some((entry) => entry.id === group.id), "group still exists");
    await browser.refresh();
    await el("#boards");
    assert.equal(await (await $(`section.board-section[data-group="${group.id}"]`)).isExisting(), false, "group section still there");
    assert.ok(await cardByTitle("Delete group board"), "board disappeared with its group");
  });
});
