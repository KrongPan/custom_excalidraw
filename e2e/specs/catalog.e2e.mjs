import assert from "node:assert/strict";
import { api, cardByTitle, clickHidden, count, el, findByText, goto, openCatalog, runtime, texts, visibleCount, waitGone, waitText, waitUntil } from "../support/ui.mjs";

const info = runtime();
const unique = (prefix) => `${prefix} ${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

async function openRoomRow(name) {
  const rows = await $$("a.room-row");
  for (const row of rows) {
    if ((await row.getText()).includes(name)) {
      await row.click();
      return;
    }
  }
  throw new Error(`room row "${name}" not found`);
}

describe("@desktop catalogue and rooms", () => {
  it("shows the room, its boards and a hydrated count with real thumbnails", async () => {
    await openCatalog({ room: info.room.id });
    await waitText("#room-title", info.room.name);
    const expected = info.boards.filter((board) => board.roomId === info.room.id).length;
    await waitUntil(async () => (await (await $("#count")).getText()).includes(String(expected)), "count not hydrated");
    for (const board of info.boards.filter((board) => board.roomId === info.room.id)) {
      assert.ok(await cardByTitle(board.title), `missing card ${board.title}`);
    }
    const card = await cardByTitle("Sprint 42");
    const image = await card.$(".shot img");
    await image.waitForDisplayed();
    const width = await browser.execute((img) => img.naturalWidth, image);
    assert.ok(width > 0, "thumbnail did not decode");
  });

  it("search filters cards, collapses to an honest empty state and restores", async () => {
    await openCatalog({ room: info.room.id });
    const expected = info.boards.filter((board) => board.roomId === info.room.id).length;
    const search = await el('input#q[type="search"]');
    await search.setValue("Sprint");
    await waitUntil(async () => Boolean(await cardByTitle("Sprint 42")), "Sprint card not shown");
    await waitUntil(async () => !(await cardByTitle("Architecture map")), "hidden card stayed visible");

    await search.setValue("ไม่มีกระดานแบบนี้แน่นอน");
    await (await el("#empty")).waitForDisplayed();
    assert.equal(await count("article.card:not([hidden])"), 0);

    await search.setValue("");
    await waitUntil(async () => (await count("article.card:not([hidden])")) === expected, "cards did not return");
  });

  it("switches card/list/bento views and remembers the choice", async () => {
    await openCatalog({ room: info.room.id });
    for (const view of ["list", "bento", "card"]) {
      const button = await el(`.view-btn[data-view="${view}"]`);
      await button.click();
      assert.equal(await button.getAttribute("aria-checked"), "true");
      assert.equal(await browser.execute(() => document.body.dataset.view), view);
      assert.equal(await browser.execute(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true);
    }
    await (await el('.view-btn[data-view="list"]')).click();
    await browser.refresh();
    await el('#boards');
    await waitUntil(async () => (await browser.execute(() => document.body.dataset.view)) === "list", "view not remembered");
    assert.equal(await (await el('.view-btn[data-view="list"]')).getAttribute("aria-checked"), "true");
  });

  it("navigates rooms via the sidebar and ?room= without leaking boards", async () => {
    await openCatalog({ room: info.room.id });
    await openRoomRow(info.studio.name);
    await waitUntil(async () => (await browser.getUrl()).includes(`room=${info.studio.id}`), "room query missing");
    await waitText("#room-title", info.studio.name);
    assert.ok(await (await cardByTitle("Studio board")).isDisplayed());
    assert.equal(await cardByTitle("Sprint 42"), null);

    await openRoomRow(info.room.name);
    await waitUntil(async () => Boolean(await cardByTitle("Sprint 42")), "original room did not return");
  });

  it("remembers the last room on a plain reload", async () => {
    await openCatalog({ room: info.studio.id });
    await waitText("#room-title", info.studio.name);
    await goto("alice", "/");
    await waitText("#room-title", info.studio.name);
    assert.ok(await (await cardByTitle("Studio board")).isDisplayed());
  });

  it("creates a board, renames it, downloads it and deletes it with confirmation", async () => {
    const title = unique("E2E board");
    await openCatalog({ room: info.room.id });
    const before = await count("article.card");
    await (await el("#new-board")).click();
    await waitUntil(async () => /\/b\/[A-Za-z0-9_-]+$/.test(await browser.getUrl()), "new board did not open");
    const id = new URL(await browser.getUrl()).pathname.split("/").pop();
    await el(".excalidraw");
    await goto("alice", `/?room=${info.room.id}`);

    const fresh = await cardByTitle("Untitled");
    assert.ok(fresh || (await $(`article.card[data-slug="${id}"]`)).isExisting(), "new card missing");
    const target = fresh || (await $(`article.card[data-slug="${id}"]`));
    await (await target.$("button.rename")).click();
    await (await el("#rename-modal")).waitForDisplayed();
    await (await el("#rename-input")).setValue(title);
    await (await el("#rename-save")).click();
    await waitGone("#rename-modal");
    await waitUntil(async () => Boolean(await cardByTitle(title)), "renamed card missing");
    assert.equal(await count("article.card"), before + 1);

    const card = await cardByTitle(title);
    const download = await card.$('.actions a[download]');
    assert.ok((await download.getAttribute("href")).endsWith(".excalidraw"));
    const response = await api("alice").request(`/api/boards/${id}`);
    assert.equal(response.status, 200);
    const createdMeta = await (await api("alice").request(`/api/boards/${id}/meta`)).json();
    assert.equal(createdMeta.roomId, info.room.id, `new board filed in ${createdMeta.roomId}`);

    await (await card.$("button.danger.del")).click();
    await (await el("#del-modal")).waitForDisplayed();
    const hold = await el("#del-hold");
    const location = await hold.getLocation();
    const size = await hold.getSize();
    await browser.action("pointer", { parameters: { pointerType: "mouse" } })
      .move({ x: Math.round(location.x + size.width / 2), y: Math.round(location.y + size.height / 2), origin: "viewport" })
      .down()
      .pause(1400)
      .up()
      .perform();
    await waitGone("#del-modal", 8000);
    await waitGone(`article.card[data-slug="${id}"]`, 8000);
    assert.equal((await api("alice").request(`/api/boards/${id}`)).status, 404);
  });

  it("moves a board to another room through the card popover", async () => {
    const room = await api("alice").createRoom({ name: unique("Move target"), color: "teal" });
    const board = await api("alice").createBoard({ name: unique("Move me"), roomId: info.room.id });
    await api("alice").renameBoard(board.id, "Move me");
    await openCatalog({ room: info.room.id });
    const card = await cardByTitle("Move me");
    assert.ok(card, "board to move missing");
    await (await card.$("button.card-room")).click();
    const menu = await card.$(".room-pick-menu");
    const row = await menu.$(`button[data-room="${room.id}"]`);
    await row.click();
    await (await el("#move-modal")).waitForDisplayed();
    await (await el("#move-confirm")).click();
    await waitGone("#move-modal");
    await waitUntil(async () => !(await cardByTitle("Move me")), "board stayed in the old room");
    const moved = await (await api("alice").request(`/api/boards/${board.id}/meta`)).json();
    assert.equal(moved.roomId, room.id);
  });

  it("creates, renames, recolours and deletes an empty room", async () => {
    const name = unique("QA Lab");
    const renamed = `${name} renamed`;
    await openCatalog({ room: info.room.id });
    await (await el("#room-new")).click();
    await (await el("#room-modal")).waitForDisplayed();
    await (await el("#room-name")).setValue(name);
    await clickHidden('#room-modal input[name="room-color"][value="teal"]');
    await (await el("#room-save")).click();
    await waitGone("#room-modal");
    await waitUntil(async () => (await texts("a.room-row")).some((text) => text.includes(name)), "new room missing");

    await openRoomRow(name);
    await (await el("#room-edit")).click();
    await (await el("#room-modal")).waitForDisplayed();
    await (await el("#room-name")).setValue(renamed);
    await clickHidden('#room-modal input[name="room-color"][value="amber"]');
    await (await el("#room-save")).click();
    await waitGone("#room-modal");
    await waitUntil(async () => (await texts("a.room-row")).some((text) => text.includes(renamed)), "renamed room missing");

    await openRoomRow(renamed);
    await (await el("#room-edit")).click();
    await (await el("#room-delete")).click();
    assert.equal(await (await el("#room-delete")).getAttribute("data-armed"), "1");
    await (await el("#room-delete")).click();
    await waitGone("#room-modal");
    await waitUntil(async () => !(await texts("a.room-row")).some((text) => text.includes(renamed)), "room not deleted");
  });

  it("adds, changes and removes a room member", async () => {
    const room = await api("alice").createRoom({ name: unique("Members"), color: "violet" });
    await openCatalog({ room: room.id });
    await (await el("#room-edit")).click();
    await (await el("#room-modal")).waitForDisplayed();
    await (await el("#room-add-id")).setValue("bob");
    await (await el("#room-add-btn")).click();
    await waitUntil(async () => (await (await el("#room-member-list")).getText()).includes("bob"), "bob not added");
    const bobRow = await findByText("#room-member-list li", "bob");
    const role = await bobRow.$("select");
    await role.selectByAttribute("value", "member");
    await waitUntil(async () => (await api("alice").json(`/api/rooms/${room.id}/members`)).members.some((one) => one.userId === "bob"), "bob membership missing");
    const freshBob = await findByText("#room-member-list li", "bob");
    await (await freshBob.$("button.mb-remove")).click();
    await waitUntil(async () => !(await api("alice").json(`/api/rooms/${room.id}/members`)).members.some((one) => one.userId === "bob"), "bob not removed");
  });

  it("uses an admin role and keeps destructive room controls owner-only", async () => {
    await openCatalog({ who: "alice", room: info.room.id });
    assert.equal(await (await el("#room-edit")).isDisplayed(), true);
    assert.ok(await api("alice").me().then((me) => me.roles.includes("boards-admin")));

    await openCatalog({ who: "bob", room: info.room.id });
    const board = await cardByTitle("Sprint 42");
    assert.ok(board);
    assert.equal(await (await board.$("button.danger.del")).isExisting(), false);
    await (await el("#room-edit")).click();
    await (await el("#room-modal")).waitForDisplayed();
    await waitUntil(async () => (await (await el("#room-name")).getAttribute("readonly")) !== null, "room name editable by member");
    assert.equal(await (await $("#room-delete")).isDisplayed(), false);
    await (await el("#room-cancel")).click();
  });

  it("never shows rooms or boards to a user with no membership", async () => {
    await goto("carol", "/");
    await el("body");
    const body = await (await $("body")).getText();
    assert.equal(body.includes("Sprint 42"), false);
    assert.equal(body.includes("Studio board"), false);
    const stray = await browser.execute(() => [...document.querySelectorAll("article.card[data-slug]")].filter((n) => n.offsetParent !== null).map((n) => ({ slug: n.dataset.slug, title: n.querySelector(".title-link")?.textContent.trim() })));
    assert.deepEqual(stray, [], `outsider sees ${JSON.stringify(stray)}`);
    assert.equal(await (await $("#room-delete")).isDisplayed(), false);
    assert.equal((await api("carol").request(`/api/rooms/${info.room.id}`, { method: "PATCH", body: { name: "hijack" } })).status, 404);
    assert.equal((await api("carol").request(`/api/boards/${info.boards[0].id}`)).status, 404);
  });

  it("persists the theme toggle across a reload", async () => {
    await openCatalog({ room: info.room.id });
    const start = await browser.execute(() => document.documentElement.dataset.theme || "light");
    const toggle = await el("#theme-toggle");
    await toggle.click();
    const next = start === "dark" ? "light" : "dark";
    await browser.waitUntil(async () => (await browser.execute(() => document.documentElement.dataset.theme)) === next, {
      timeout: 5000,
      timeoutMsg: "theme did not change",
    });
    await browser.refresh();
    await el("#boards");
    assert.equal(await browser.execute(() => document.documentElement.dataset.theme), next);
  });


});
