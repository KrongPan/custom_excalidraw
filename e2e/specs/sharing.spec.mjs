import { test, expect } from "../helpers/fixtures.mjs";
import { boardCard, drawShape, openBoard, openBoardMenu, openCatalog, scene, waitSaved } from "../helpers/ui.mjs";

const unique = (label) => `${label} ${Date.now()} ${Math.random().toString(36).slice(2, 6)}`;

/* The stack's own fixture room already holds Bob as an editor, and every
   suite shares that stack. A room these tests make themselves holds only
   Alice, so each case can be certain of the role it starts from. */
async function ownRoom(api, label, color = "teal") {
  return api.createRoom({ name: unique(label), color });
}

async function addMember(api, roomId, userId, role) {
  const response = await api.call(`/api/rooms/${roomId}/members`, { method: "POST", body: { userId, role } });
  expect(response.status).toBe(201);
  return response.data.member;
}

async function setRole(api, roomId, userId, role) {
  const response = await api.call(`/api/rooms/${roomId}/members/${encodeURIComponent(userId)}`, {
    method: "PATCH",
    body: { role },
  });
  expect(response.status).toBe(200);
  return response.data.member;
}

test.describe("room sharing", () => {
  test("an owner searches the directory and adds a viewer", async ({ alicePage: page, api, runtime }) => {
    // The directory is built from sign-ins, so Bob must have signed in once.
    await api.call("/api/me", {
      headers: { "x-user-id": "bob", "x-user-name": "Bob Viewer", "x-user-email": "bob@example.test" },
    });
    const room = await api.createRoom({ name: unique("Sharing"), color: "teal" });
    const board = await api.createBoard({ name: unique("viewer-board"), roomId: room.id });
    await api.renameBoard(board.id, "Shared board");
    await openCatalog(page, { room: room.id });
    await expect(boardCard(page, "Shared board")).toBeVisible();

    await page.locator("#room-edit").click();
    await expect(page.locator("#room-modal")).toBeVisible();
    const search = page.locator("#room-add-id");
    await search.fill("bo");
    const result = page.locator("#room-add-results .person-option").filter({ hasText: "Bob Viewer" });
    await expect(result).toBeVisible();
    await expect(result).toContainText("bob@example.test");
    // keyboard navigation: ArrowDown + Enter picks the first result
    await search.press("ArrowDown");
    await search.press("Enter");
    await expect(search).toHaveValue("Bob Viewer");
    await expect(page.locator("#room-add-btn")).toBeEnabled();
    await page.locator("#room-add-role").selectOption("viewer");
    await page.locator("#room-add-btn").click();

    const row = page.locator("#room-member-list li").filter({ hasText: "Bob Viewer" });
    await expect(row).toBeVisible();
    await expect(row).toContainText("bob@example.test");
    await expect(row.locator("select")).toHaveValue("viewer");
    const members = (await api.call(`/api/rooms/${room.id}/members`)).data.members;
    expect(members.find((member) => member.userId === "bob")?.role).toBe("viewer");

    // Someone already in the room is not a candidate for adding again. The
    // empty hint proves the request finished, so the count assertion cannot
    // pass just because the debounced search has not started yet.
    await search.fill("bo");
    await expect(page.locator("#room-add-results .person-empty")).toHaveText("ไม่พบชื่อหรืออีเมลที่ตรงกัน");
    await expect(page.locator("#room-add-results .person-option").filter({ hasText: "Bob Viewer" })).toHaveCount(0);
    await expect(page.locator("#room-add-btn")).toBeDisabled();
  });

  test("a viewer opens the board read-only and cannot save", async ({ bobPage: page, api }) => {
    const room = await api.createRoom({ name: unique("Read only"), color: "blue" });
    const board = await api.createBoard({ name: unique("readonly-board"), roomId: room.id });
    await api.renameBoard(board.id, "Read only board");
    await addMember(api, room.id, "bob", "viewer");

    await page.goto(`/b/${board.id}`);
    await expect(page.locator(".excalidraw")).toBeVisible({ timeout: 20_000 });
    await page.waitForFunction(() => Boolean(window.__boardsApi?.getSceneElements));
    await expect(page.getByTestId("view-only")).toBeVisible();
    await expect(page.getByTestId("save-status")).toHaveCount(0);
    expect(await page.evaluate(() => window.__boardsApi.getAppState().viewModeEnabled)).toBe(true);

    const before = await scene(page);
    await drawShape(page, "r", { x: 420, y: 300, width: 160, height: 90 });
    await page.waitForTimeout(600);
    expect(await scene(page)).toHaveLength(before.length);
    const saved = await api.call(`/api/boards/${board.id}`);
    expect(saved.data.elements).toHaveLength(0);

    // the server is the gate, not the hidden toolbar
    const denied = await api.call(`/api/boards/${board.id}`, {
      method: "PUT",
      body: { type: "excalidraw", version: 2, elements: [], appState: {}, files: {} },
      headers: { "x-user-id": "bob", "x-user-name": "Bob Viewer", "x-user-email": "bob@example.test" },
    });
    expect(denied.status).toBe(403);

    await openCatalog(page, { room: room.id });
    const card = boardCard(page, "Read only board");
    await expect(card).toBeVisible();
    await expect(card).toHaveAttribute("draggable", "false");
    await expect(page.locator("#group-new")).toBeHidden();
    await expect(page.locator("#tag-manage")).toBeHidden();

    const menu = await openBoardMenu(page, "Read only board");
    await expect(menu.locator(".card-menu-note")).toContainText("ดูอย่างเดียว");
    for (const action of ["open-group", "open-room", "open-kanban", "rename", "delete", "kanban-move"]) {
      await expect(menu.locator(`[data-action="${action}"]`)).toHaveCount(0);
    }
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();

    // Kanban is a second way to move a board, so the viewer is read-only there too.
    await page.locator('.view-btn[data-view="kanban"]').click();
    await expect(page.locator('body[data-view="kanban"]')).toBeVisible();
    const kanbanCard = boardCard(page, "Read only board");
    await expect(kanbanCard).toHaveAttribute("draggable", "false");
    const kanbanMenu = await openBoardMenu(page, "Read only board");
    await expect(kanbanMenu.locator('[data-action="open-kanban"]')).toHaveCount(0);
    await expect(kanbanMenu.locator('[data-action="kanban-move"]')).toHaveCount(0);
    await expect(kanbanMenu.locator(".card-menu-note")).toContainText("ดูอย่างเดียว");
  });

  test("promoting the viewer to editor lets them draw and save", async ({ bobPage: page, api }) => {
    const room = await api.createRoom({ name: unique("Promote"), color: "amber" });
    const board = await api.createBoard({ name: unique("promote-board"), roomId: room.id });
    await api.renameBoard(board.id, "Promote board");
    await addMember(api, room.id, "bob", "viewer");
    await openCatalog(page, { room: room.id });
    await expect(page.locator("#room-edit")).toBeVisible();

    await setRole(api, room.id, "bob", "editor");
    await openBoard(page, board.id);
    await expect(page.getByTestId("view-only")).toHaveCount(0);
    await drawShape(page, "r");
    await waitSaved(page);
    const elements = await scene(page);
    expect(elements.some((element) => element.type === "rectangle")).toBe(true);
  });

  test("AUTH_MODE=none keeps the shared room and shows no people search", async ({ page, runtime }) => {
    await page.goto(`${runtime.noneUrl}/`);
    await expect(page.locator("#boards")).toBeVisible();
    await expect(page.locator(".room-note")).toContainText("ยังไม่ได้เชื่อมระบบผู้ใช้");
    await page.locator("#room-edit").click();
    await expect(page.locator("#room-modal")).toBeVisible();
    await expect(page.locator("#room-add")).toBeHidden();
    await expect(page.locator("#room-members")).toBeHidden();
    await expect(page.locator("#room-add-id")).toBeHidden();
    await page.locator("#room-name").fill("ห้องโหมดเปิด");
    await page.locator("#room-save").click();
    await expect(page.locator("#room-modal")).toBeHidden();
  });
});

/* ------------------------------------------------------------------------- *
 * Sharing, checked through the catalogue and two real browsers at once.
 *
 * The tests above prove the edges: search, add, read-only, promotion, the
 * wire. The ones below prove the room a viewer actually lands in — tags,
 * groups and Kanban — and what happens to somebody who is already working
 * when their role changes under them. Both browsers talk to the same server,
 * so the demoted one is not simulated: the owner changes the role through the
 * API and the viewer's open page has to notice.
 * ------------------------------------------------------------------------- */

/** Owner-side fixture: a room with tags (three of them Kanban columns), a
 *  group, and one board in the group carrying a tag. */
async function sharedRoom(api, label) {
  const room = await api.createRoom({ name: unique(label), color: "rose" });
  const tag = await api.createTag(room.id, { name: unique("ด่วน"), color: "amber" });
  const kToDo = await api.createTag(room.id, { name: "ToDo", color: "slate" });
  const kDoing = await api.createTag(room.id, { name: "InProgress", color: "blue" });
  const kDone = await api.createTag(room.id, { name: "Done", color: "teal" });
  for (const one of [kToDo, kDoing, kDone]) await api.updateTag(room.id, one.id, { kanban: true });
  const group = (await api.createGroup({ name: unique("ทีม"), roomId: room.id, color: "teal" })).group;
  const board = await api.createBoard({ name: unique("board"), roomId: room.id });
  await api.renameBoard(board.id, "กระดานในห้อง");
  await api.setGroup(board.id, group.id);
  await api.addBoardTag(board.id, tag.id);
  return { room, tag, group, board, kanban: [kToDo, kDoing, kDone] };
}

async function addMemberApi(api, roomId, userId, role) {
  const response = await api.call(`/api/rooms/${roomId}/members`, { method: "POST", body: { userId, role } });
  expect(response.status).toBe(201);
}

const groupSection = (page, id) =>
  page.locator(`section.board-section[data-section-kind="group"][data-group="${id}"]`);

test.describe("a viewer inside a living room", () => {
  test("the catalogue offers the viewer no tag, group or board writes", async ({ bobPage: page, api, bobApi }) => {
    const { room, group, board, kanban: [kToDo] } = await sharedRoom(api, "Viewer room");
    await addMemberApi(api, room.id, "bob", "viewer");
    await openCatalog(page, { room: room.id });

    const card = boardCard(page, "กระดานในห้อง");
    await expect(card).toBeVisible();
    await expect(card).toHaveAttribute("draggable", "false");
    // read from Bob: Alice is a member of every room this fixture invents
    const member = await bobApi.call(`/api/rooms/${room.id}/members`);
    expect(member.data.members.find((one) => one.userId === "bob")?.role).toBe("viewer");
    // nothing that opens a tag picker: neither on a group header nor on a card
    await expect(page.locator(".sect-tag-btn")).toHaveCount(0);
    await expect(card.locator("button.card-tags")).toBeHidden();
    // no per-card group/room pickers and no rename shortcut: the boxes stay as
    // the card's frame but hold nothing a viewer could press, and no control
    // that would start a board
    // (the picker button that fills this box is hidden rather than absent)
    await expect(card.locator(".picks button:visible")).toHaveCount(0);
    await expect(card.locator("button.rename")).toHaveCount(0);
    await expect(page.locator("#new-board")).toHaveCount(0);
    await expect(page.locator("#group-new")).toBeHidden();
    await expect(page.locator("#tag-manage")).toBeHidden();
    // the group's own header still names it; only its actions are gone
    await expect(groupSection(page, group.id)).toContainText(group.name);

    // Kanban: the board still shows, but no card can be dragged into a column
    await page.locator('.view-btn[data-view="kanban"]').click();
    await expect(page.locator("body")).toHaveAttribute("data-view", "kanban");
    // the bar hides the "see by tag" switch from a viewer, so here the columns
    // are simply absent and the boards stay in the flat no-group column
    await expect(page.locator(`section.board-section[data-section-kind="tag"][data-tag="${kToDo.id}"]`)).toHaveCount(0);
    await expect(page.locator("section.board-section").first()).toBeVisible();
    expect(await page.locator('.board-section .card[draggable="true"]').count()).toBe(0);

    // a real drag attempt over another column leaves the board where it is
    const source = page.locator(`.card[data-slug="${board.id}"]`).first();
    await expect(source).toBeVisible();
    const before = (await api.call(`/api/boards`)).data.boards.find((one) => one.id === board.id);
    const columns = page.locator("section.board-section");
    const count = await columns.count();
    for (let index = 0; index < count; index += 1) {
      const column = columns.nth(index);
      if (await column.locator(`.card[data-slug="${board.id}"]`).count()) continue;
      await source.dragTo(column.locator(".sect-head"));
      break;
    }
    await page.waitForTimeout(500);
    const after = (await api.call(`/api/boards`)).data.boards.find((one) => one.id === board.id);
    expect(after.groupId).toBe(before.groupId);
    expect(after.title).toBe(before.title);
    expect(await page.locator(`.card[data-slug="${board.id}"]`).count()).toBe(1);

    // and no menu path to a move either
    const menu = await openBoardMenu(page, "กระดานในห้อง");
    for (const action of ["open-kanban", "kanban-move", "rename", "delete"]) {
      await expect(menu.locator(`[data-action="${action}"]`)).toHaveCount(0);
    }
    await page.keyboard.press("Escape");

    // a viewer without write rights has no way to start a board at all, even
    // by following the link the hidden button would have pointed at
    await expect(page.locator("#new-board")).toHaveCount(0);
    await page.goto(`/?room=${encodeURIComponent(room.id)}#new`);
    await expect(page.locator("#type-modal")).toBeHidden();
  });

  test("a viewer demoted from editor stops saving at once", async ({ alicePage: owner, bobPage: viewer, api }) => {
    const room = await ownRoom(api, "Demote", "amber");
    const board = await api.createBoard({ name: unique("demote-board"), roomId: room.id });
    await api.renameBoard(board.id, "Demote board");
    await addMemberApi(api, room.id, "bob", "editor");

    await openBoard(owner, board.id);
    await openBoard(viewer, board.id);
    await expect(viewer.getByTestId("view-only")).toHaveCount(0);
    await drawShape(viewer, "r", { x: 380, y: 260, width: 140, height: 80 });
    await waitSaved(viewer);
    const first = await scene(viewer);
    expect(first.some((element) => element.type === "rectangle")).toBe(true);

    // the role changes under the open editor
    const demoted = await api.call(`/api/rooms/${room.id}/members/bob`, { method: "PATCH", body: { role: "viewer" } });
    expect(demoted.status).toBe(200);
    await expect(viewer.getByTestId("view-only")).toBeVisible({ timeout: 10_000 });
    expect(await viewer.evaluate(() => window.__boardsApi.getAppState().viewModeEnabled)).toBe(true);
    await expect(viewer.getByTestId("save-status")).toHaveCount(0);

    // a shape drawn after the demotion never reaches the server
    const before = (await api.call(`/api/boards/${board.id}`)).data.elements.length;
    await drawShape(viewer, "r", { x: 700, y: 420, width: 150, height: 90 });
    await viewer.waitForTimeout(900);
    const after = (await api.call(`/api/boards/${board.id}`)).data.elements;
    expect(after).toHaveLength(before);
    // the owner's page is unaffected
    await drawShape(owner, "e", { x: 320, y: 520, width: 120, height: 70 });
    await waitSaved(owner);
  });

  test("an owner demoted live in the catalogue loses the write controls", async ({ alicePage: page, api, carolApi }) => {
    // a second tenant of the same room, who owns it; Alice is the viewer here
    const room = await ownRoom(api, "Live role", "teal");
    await addMemberApi(api, room.id, "carol", "owner");
    await setRole(api, room.id, "alice", "editor");
    await openCatalog(page, { room: room.id });
    await expect(page.locator("#group-new")).toBeVisible();
    // this room holds no group, so the visible write control is "new group";
    // a group header would carry a .sect-tag-btn instead
    await expect(page.locator("#new-board")).toBeVisible();

    // Carol owns the room now, so only she may demote Alice
    const demoted = await carolApi.call(`/api/rooms/${room.id}/members/alice`, { method: "PATCH", body: { role: "viewer" } });
    expect(demoted.status).toBe(200);

    // the next page load tells the truth; nothing on it writes
    await openCatalog(page, { room: room.id });
    await expect(page.locator("#group-new")).toBeHidden();
    await expect(page.locator(".sect-tag-btn")).toHaveCount(0);
    await expect(page.locator("#tag-manage")).toBeHidden();
  });
});

test.describe("a viewer of a drawDB board", () => {
  test("opens the diagram read-only and is refused the save", async ({ bobPage: page, bobApi, api }) => {
    const room = await ownRoom(api, "DB room", "blue");
    const created = await api.call("/api/boards", { method: "POST", body: { name: unique("schema"), roomId: room.id, type: "drawdb" } });
    expect(created.status).toBe(201);
    const boardId = created.data.id;
    await addMemberApi(api, room.id, "bob", "viewer");

    await page.goto(`/d/${encodeURIComponent(boardId)}`);
    await expect(page.locator("#readonly")).toBeVisible({ timeout: 20_000 });
    await expect(page.locator("#readonly")).toContainText("ดูอย่างเดียว");
    const frame = page.frameLocator("#frame");
    await expect(frame.locator("body")).toBeVisible({ timeout: 20_000 });

    // the server would refuse the write the editor would send
    const current = await api.call(`/api/boards/${boardId}/diagram`);
    const denied = await bobApi.call(`/api/boards/${boardId}/diagram`, {
      method: "PUT",
      body: { version: current.data.version, diagram: { tables: [], references: [] } },
    });
    expect(denied.status).toBe(403);
    const read = await bobApi.call(`/api/boards/${boardId}/diagram`);
    expect(read.status).toBe(200);
    expect(read.data.canWrite).toBe(false);
  });
});
