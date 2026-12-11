import { test, expect } from "../helpers/fixtures.mjs";
import { boardCard, drawShape, openBoard, openBoardMenu, openCatalog, scene, waitSaved } from "../helpers/ui.mjs";

const unique = (label) => `${label} ${Date.now()} ${Math.random().toString(36).slice(2, 6)}`;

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
